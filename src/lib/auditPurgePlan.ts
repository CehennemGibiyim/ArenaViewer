/**
 * g-audit-export — saklama politikasının **fiziksel silme** tarafı: plan, DDL değil.
 *
 * Neden plan üretir, silmez:
 *  - `audit_logs` tablosu değiştirilemezlik tetikleyicisiyle `UPDATE`/`DELETE`'e
 *    kapalıdır. Uygulama `DELETE` çalıştırsa veritabanı reddeder; bunu "sildim" diye
 *    raporlamak yalan olurdu.
 *  - Partisyon DDL'i (`CREATE TABLE ... PARTITION OF`, `ALTER TABLE ... DETACH`,
 *    `DROP`) **geri alınamaz** ve kurumun bakım penceresinde, DBA gözetiminde
 *    çalışmalıdır. Docker imajındaki uygulama rolü tablo sahibi değildir ve
 *    olmamalıdır (`schemaDdl.ts` sahiplik denetimi bunu zaten arar).
 *
 * Bu yüzden burada yalnız **karar** üretilir: hangi ay, arşivi doğrulanmış mı,
 * hangi betik çalıştırılabilir, hangi ay bilinçli olarak **kilitli** (çünkü
 * arşivde kanıtı yok). Çıktı kurumun DBA'sına verilir; imzasız tek `DROP` üretilmez.
 *
 * Tasarım kararları:
 *  1. **Fail-closed:** politika kapalı (`days = 0`) ise hiçbir ay `drop` değildir.
 *  2. **Kanıt şartı:** bir ayı silmek için o ayın **tamamının** arşivde olması ve
 *     arşivin doğrulanmış (`signatureOk && chainOk`) olması gerekir. Arşivde parça
 *     varsa ay `kismi` → **kilitli**, DROP üretilmez (sessiz delil kaybı olmaz).
 *  3. **Sınır güvenliği:** eşik gününden **sonraki** aylar asla silinmez; eşiğin
 *     içinde kalan ay (`partialMonth`) da kilitlidir — o ayın bir kısmı hâlâ canlı
 *     pencerede.
 *  4. **Güvenli kimlik:** tablo/şema adı ortamdan gelir ve `^[a-z_][a-z0-9_]*$`
 *     ile sınırlanır; tırnaklama tek yerde yapılır (SQL enjeksiyonu yok).
 *  5. **Kurutma (dry-run) varsayılan:** `DROP` yerine `DETACH` önerilir; `DROP`
 *     yalnız açıkça istendiğinde ve imzalı manifestoya bağlıyken üretilir.
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

/** Arşivde doğrulanmış bir parça (manifesto özeti). */
export interface ArchivedMonthPart {
  /** Arşiv dosyası adı (manifesto `name`). */
  name: string;
  /** Arşivlenen ilk/son kayıt kimliği. */
  firstId: number | null;
  lastId: number | null;
  /** Arşivlenen satır sayısı. */
  rows: number;
  /** İmza + zincir doğrulaması geçti mi? (`verifyArchiveDir` sonucu) */
  verified: boolean;
}

export interface PurgeConfig {
  /** 0 = kapalı. */
  days: number;
  /** `audit_logs` tablosunun şeması (`public`). */
  schema: string;
  /** Partisyonlu tablo adı. */
  table: string;
  /** Ayrılacak partisyonların yazıldığı arşiv şeması. */
  detachSchema: string;
}

const IDENT = /^[a-z_][a-z0-9_]*$/;

export function purgeConfig(env: Record<string, string | undefined> = process.env): PurgeConfig {
  const raw = (env.AUDIT_RETENTION_DAYS ?? "").trim();
  const n = Number(raw);
  const days = raw === "" || !Number.isFinite(n) || n <= 0 ? 0 : Math.floor(n);
  const ident = (v: string | undefined, fallback: string) => {
    const s = (v ?? "").trim().toLowerCase();
    return IDENT.test(s) ? s : fallback;
  };
  return {
    days,
    schema: ident(env.AUDIT_PARTITION_SCHEMA, "public"),
    table: ident(env.AUDIT_PARTITION_TABLE, "audit_logs"),
    detachSchema: ident(env.AUDIT_PARTITION_DETACH_SCHEMA, "audit_cold"),
  };
}

/** `YYYY-MM` (UTC) — partisyon adı ve eşik karşılaştırması aynı biçimi kullanır. */
export function monthOf(ts: string | Date): string {
  const d = ts instanceof Date ? ts : new Date(ts);
  if (!Number.isFinite(d.getTime())) return "";
  return d.toISOString().slice(0, 7);
}

/** Bir sonraki ay (`2026-12` → `2027-01`). */
export function nextMonth(month: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(month);
  if (!m) return "";
  const y = Number(m[1]);
  const mo = Number(m[2]);
  if (mo < 1 || mo > 12) return "";
  return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, "0")}`;
}

/** Ayın ilk anı (UTC). */
export function monthStart(month: string): Date | null {
  const m = /^(\d{4})-(\d{2})$/.exec(month);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  if (mo < 1 || mo > 12) return null;
  return new Date(Date.UTC(y, mo - 1, 1));
}

export type MonthState =
  /** Sınırın tamamen dışında, arşivde doğrulanmış tam kanıt var → ayrılabilir. */
  | "silinebilir"
  /** Ay canlı pencerede kısmen kalıyor (eşik ayın ortasında) → kilitli. */
  | "kismi-ay"
  /** Ay tamamen canlı pencerede → silinecek kayıt yok. */
  | "pencere-ici"
  /** Ayın satırları arşivde, canlı tabloda satır kalmamış → yapılacak iş yok. */
  | "ayrilmis"
  /** Arşivdeki satır sayısı canlı tablodakiyle tutmuyor → kilitli (delil eksiği). */
  | "kismi-arsiv"
  /** Arşivde o aya ait doğrulanmış kayıt yok → kilitli. */
  | "arsiv-yok"
  /** Arşiv var ama doğrulanamadı → kilitli. */
  | "arsiv-gecersiz"
  /** Politika kapalı. */
  | "kapali";

export interface MonthPlan {
  month: string;
  /** `public.audit_logs_2026_03` biçimli partisyon adı. */
  partition: string;
  state: MonthState;
  /** O ayı kapsayan doğrulanmış arşiv satır sayısı. */
  archivedRows: number;
  /** Silinebilir ay için üretilen hazırlık betiği (yalnız `silinebilir`). */
  sql: string | null;
  /** İnsan diliyle gerekçe — panelde ve betik başlığında görünür. */
  reason: string;
}

export interface PurgePlan {
  enabled: boolean;
  days: number;
  /** Bu andan önceki kayıtlar politika dışıdır. */
  cutoff: string | null;
  /** Eşiğin düştüğü ay (`2026-03` gibi) — o ay kilitlidir. */
  cutoffMonth: string | null;
  months: MonthPlan[];
  /** Planın bütünü: yalnız her ayın durumu `silinebilir` ise `uygulanabilir`. */
  status: "kapali" | "uygulanabilir" | "kilitli";
  /** Betik metni (kurumun DBA'sına verilir; uygulama ÇALIŞTIRMAZ). */
  script: string;
  summary: string;
}

/** Partisyon adı: `audit_logs_2026_03` (tablo adı + ay, alt çizgiyle). */
export function partitionName(table: string, month: string): string {
  if (!IDENT.test(table)) return "";
  const m = /^(\d{4})-(\d{2})$/.exec(month);
  if (!m) return "";
  return `${table}_${m[1]}_${m[2]}`;
}

function qi(ident: string): string {
  if (!IDENT.test(ident)) throw new Error(`geçersiz SQL kimliği: ${ident}`);
  return `"${ident}"`;
}

/**
 * Ayın **tamamının** arşivde olduğunu kanıtlar.
 *
 * Karar yalnız sayı karşılaştırmasıyla verilir: doğrulanmış arşiv parçalarındaki
 * satır sayısı, o ayın canlı tablodaki satır sayısına **eşitse** (`liveRows`) ayın
 * tamamı arşivdedir. Uygulama canlı tablodan silmez, bu yüzden canlı satırların
 * durması beklenen hâldir. Eksik/fazla her durum kilitlidir — "muhtemelen
 * tamamdır" diye silme planı üretilmez.
 */
function evidenceFor(
  parts: ArchivedMonthPart[],
  liveRows: number,
  month: string,
  cutoff: Date,
): { state: MonthState; rows: number } {
  const nm = nextMonth(month);
  const start = monthStart(month);
  const endExcl = nm ? monthStart(nm) : null;
  if (!start || !endExcl) return { state: "arsiv-yok", rows: 0 };
  // Ay tamamen pencerede: silinecek kayıt yok, ay silme planına girmez.
  if (start.getTime() >= cutoff.getTime()) return { state: "pencere-ici", rows: 0 };
  // Ay kısmen pencerede: son anı eşiği geçiyor → tamamı silinemez.
  if (endExcl.getTime() > cutoff.getTime()) return { state: "kismi-ay", rows: 0 };
  const used = parts.filter((p) => p.rows > 0);
  if (used.length === 0) return { state: "arsiv-yok", rows: 0 };
  const unverified = used.filter((p) => !p.verified);
  const rows = used.reduce((a, p) => a + p.rows, 0);
  if (unverified.length > 0) return { state: "arsiv-gecersiz", rows };
  if (!Number.isFinite(liveRows) || liveRows < 0) return { state: "kismi-arsiv", rows };
  if (liveRows === 0) return { state: "ayrilmis", rows };
  return { state: liveRows === rows ? "silinebilir" : "kismi-arsiv", rows };
}

/**
 * Ay-bazlı silme planı üretir. **Hiçbir şey silmez**, SQL **çalıştırmaz**.
 *
 * `archivedMonths`: ay bazlı kanıt. `parts` arşivlerin o aya düşen satırları
 * (tekrarlar sayılmadan), `liveRows` o ayın canlı tablodaki satır sayısıdır.
 */
export function planPurge(
  cfg: PurgeConfig,
  archivedMonths: { month: string; parts: ArchivedMonthPart[]; liveRows: number }[],
  now = new Date(),
): PurgePlan {
  const cutoff = cfg.days ? new Date(now.getTime() - cfg.days * 86_400_000) : null;
  const cutoffMonth = cutoff ? monthOf(cutoff) : null;
  if (!cutoff || !cutoffMonth) {
    return {
      enabled: false, days: 0, cutoff: null, cutoffMonth: null, months: [],
      status: "kapali", script: "",
      summary: "Saklama politikası kapalı (AUDIT_RETENTION_DAYS yok) — silme planı üretilmedi.",
    };
  }

  const months: MonthPlan[] = [];
  for (const entry of [...archivedMonths].sort((a, b) => a.month.localeCompare(b.month))) {
    const month = entry.month;
    const partition = partitionName(cfg.table, month);
    if (!partition) continue;
    const { state, rows } = evidenceFor(entry.parts, entry.liveRows, month, cutoff);
    const reasons: Record<MonthState, string> = {
      "silinebilir": `${rows} satır doğrulanmış arşivde; ay politika sınırının tamamen dışında.`,
      "kismi-ay": "Eşik bu ayın içinde — ayın bir kısmı hâlâ canlı pencerede, tamamı silinemez.",
      "pencere-ici": "Ay canlı pencerenin içinde — silinecek kayıt yok.",
      "ayrilmis": "Bu ayın kayıtları arşivde; canlı tabloda satır kalmamış — yapılacak iş yok.",
      "kismi-arsiv": `Arşivde ${rows}, canlı tabloda ${Number.isFinite(entry.liveRows) ? entry.liveRows : "okunamayan sayıda"} satır var — sayılar eşit olmadan silinmez.`,
      "arsiv-yok": "Bu ay için arşiv kaydı yok — silme için kanıt yok.",
      "arsiv-gecersiz": "Bu ayın arşivi doğrulanamadı (imza/zincir) — silme reddedildi.",
      "kapali": "Politika kapalı.",
    };
    months.push({
      month, partition, state, archivedRows: state === "silinebilir" ? rows : 0,
      sql: state === "silinebilir" ? detachSql(cfg, month, partition) : null,
      reason: reasons[state],
    });
  }

  const droppable = months.filter((m) => m.state === "silinebilir");
  const locked = months.filter((m) => m.state !== "silinebilir");
  const script = droppable.length ? renderScript(cfg, droppable, cutoff, now) : "";
  return {
    enabled: true,
    days: cfg.days,
    cutoff: cutoff.toISOString(),
    cutoffMonth,
    months,
    status: droppable.length === 0 ? "kilitli" : "uygulanabilir",
    script,
    summary:
      droppable.length === 0
        ? `Silinebilir ay yok (eşik ${cutoff.toISOString().slice(0, 10)}); ${locked.length} ay kilitli — neden ` +
          `sütununda yazılı. Arşivleme önce çalışmalı.`
        : `${droppable.length} ay ayrılabilir (${droppable.map((m) => m.month).join(", ")}); ` +
          `${locked.length} ay kilitli. Betik DBA tarafından çalıştırılır — uygulama DDL ÇALIŞTIRMAZ.`,
  };
}

/** Tek ay için betik: önce DETACH, sonra (opsiyonel) DROP — ayrı ifadeler. */
function detachSql(cfg: PurgeConfig, month: string, partition: string): string {
  return [
    `-- ${month}: arşiv doğrulandı, canlı pencerede tamamen dışarıda`,
    `ALTER TABLE ${qi(cfg.schema)}.${qi(cfg.table)} DETACH PARTITION ${qi(cfg.schema)}.${qi(partition)};`,
    `ALTER TABLE ${qi(cfg.schema)}.${qi(partition)} SET SCHEMA ${qi(cfg.detachSchema)};`,
  ].join("\n");
}

function renderScript(cfg: PurgeConfig, months: MonthPlan[], cutoff: Date, now: Date): string {
  const header = [
    "-- ATIKVIEWER — denetim saklama: ay bazlı partisyon ayrımı",
    `-- Üretim zamanı: ${now.toISOString()}   Eşik: ${cutoff.toISOString()} (${cfg.days} gün)`,
    "-- Uygulama bu betiği ÇALIŞTIRMAZ. Kurumun DBA'sı bakım penceresinde çalıştırır.",
    "-- Ön koşullar: (1) partisyonlu tablo + aylık partisyonlar mevcut,",
    "--               (2) her ay için şifreli arşiv ve imzalı manifesto doğrulanmış.",
    "-- DETACH sonrası partisyon `audit_cold` şemasına taşınır; DROP AYRI karardır.",
    "BEGIN;",
  ];
  const body = months.map((m) => `\n-- ${m.month} · ${m.archivedRows} satır arşivde\n${m.sql ?? ""}`).join("\n");
  const footer = ["\nCOMMIT;", "-- Geri alma: ALTER TABLE ... ATTACH PARTITION (kilitli şema adı değişene kadar)."].join("\n");
  return [...header, body, footer].join("\n");
}

/** Planın imzası (betik + kapsam): DBA'ya verilen metnin kimliği. */
export function planDigest(plan: PurgePlan): string {
  const canonical = JSON.stringify({
    days: plan.days,
    cutoff: plan.cutoff,
    months: plan.months.map((m) => ({ month: m.month, partition: m.partition, state: m.state, rows: m.archivedRows })),
    script: plan.script,
  });
  return createHash("sha256").update(canonical).digest("hex");
}

export function signPlan(plan: PurgePlan, key: string | Buffer): string {
  return createHmac("sha256", key).update(planDigest(plan)).digest("hex");
}

/** İmza doğrulaması — kurumun çalıştırdığı betiğin bu plandan geldiğini kanıtlar. */
export function verifyPlanSignature(plan: PurgePlan, sig: string, key: string | Buffer): { ok: boolean; reason: string } {
  if (!sig) return { ok: false, reason: "imza yok" };
  const expect = signPlan(plan, key);
  try {
    const a = Buffer.from(expect, "hex");
    const b = Buffer.from(sig, "hex");
    if (a.length !== b.length) return { ok: false, reason: "imza uzunluğu farklı" };
    return timingSafeEqual(a, b) ? { ok: true, reason: "" } : { ok: false, reason: "imza eşleşmiyor" };
  } catch {
    return { ok: false, reason: "imza biçimi geçersiz" };
  }
}
