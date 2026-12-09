/**
 * Denetim kaydı **bağımsız doğrulama** çekirdeği (w-audit kalanı).
 *
 * Neden ayrı ve saf: `verifyChain()` tüm tabloyu belleğe alıyor ve doğrulamayı
 * yalnız sunucu sürecinde yapıyor. Denetimde kanıt, **dışarıdan** (DB'ye
 * güvenmeden) yeniden hesaplanabilmelidir:
 *   1. satır özeti, `audit.ts`'in yazdığı formülle birebir aynı olmalı
 *      (`sha256(prev|ts|userId|username|action|entityType|entityId|details)`),
 *   2. zincir `prevHash` bağları ve sıra (id) artan olmalı,
 *   3. büyük tablolar **parça parça** (cursor + beklenen önceki özet) doğrulanmalı,
 *   4. dışa aktarılmış JSONL dosyası DB olmadan doğrulanabilmeli,
 *   5. sonuç **imzalı kanıt raporu** olarak dışa verilebilmeli.
 *
 * Sınır: bu modül zincirin *tutarlılığını* kanıtlar; kayıtların silinmediğini
 * yalnız zincir kırılması üzerinden gösterir. Dış zaman damgası/noter yoktur;
 * rapor imzası kurumun `AUDIT_ARCHIVE_KEY` sırrına dayanır.
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const GENESIS = "GENESIS";
export const VERIFY_REPORT_VERSION = 1;

export interface AuditRowLike {
  /** DB'de varsa id; dışa aktarılmış JSONL'de yoktur. */
  id?: number | null;
  ts: string | Date;
  userId: number | null;
  username: string;
  action: string;
  entityType: string;
  entityId: string;
  details: string;
  prevHash: string;
  hash: string;
}

const iso = (ts: string | Date) => (ts instanceof Date ? ts : new Date(ts)).toISOString();

/**
 * Satır özeti — `src/lib/server/audit.ts`'deki `computeHash` ile **birebir**
 * aynı formül. Değiştirilirse eski kayıtların tamamı "bozuk" görünür; bu yüzden
 * ayrı test vektörüyle korunur.
 */
export function auditRowHash(
  prev: string,
  ts: string | Date,
  userId: number | null,
  username: string,
  action: string,
  entityType: string,
  entityId: string,
  details: string,
): string {
  return createHash("sha256")
    .update([prev, iso(ts), userId ?? "", username, action, entityType, entityId, details].join("|"))
    .digest("hex");
}

export interface RowVerify {
  ok: boolean;
  /** Doğrulanan satır sayısı. */
  checked: number;
  /** Kırılma noktası: id (varsa) ya da 1 tabanlı sıra. */
  brokenAt: number | null;
  reason: string;
  /** Son doğrulanan satırın özeti (sonraki parçaya `expectedPrev` olarak verilir). */
  lastHash: string;
  firstId: number | null;
  lastId: number | null;
}

/**
 * Bir pencereyi doğrular.
 * `expectedPrev`: pencerenin ilk satırının `prevHash`'i olması gereken değer
 * (önceki parçanın `lastHash`'i; ilk parça için `GENESIS`). `null` verilirse
 * çapa denetlenmez (arşiv/parça içi doğrulama).
 */
export function verifyChainRows(rows: readonly AuditRowLike[], opts: { expectedPrev?: string | null } = {}): RowVerify {
  const expected = opts.expectedPrev === undefined ? GENESIS : opts.expectedPrev;
  let prev = expected ?? "";
  let checked = 0;
  let firstId: number | null = null;
  let lastId: number | null = null;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const pos = typeof r.id === "number" ? r.id : i + 1;
    if (i === 0 && expected !== null) {
      if (r.prevHash !== expected) {
        return {
          ok: false, checked, brokenAt: pos,
          reason: `İlk satırın prevHash'i beklenen çapaya uymuyor (${r.prevHash.slice(0, 12)} ≠ ${expected.slice(0, 12)})`,
          lastHash: prev, firstId, lastId,
        };
      }
    } else if (i > 0) {
      if (r.prevHash !== prev) {
        return {
          ok: false, checked, brokenAt: pos,
          reason: `Önceki kayıt özeti uyuşmuyor (${r.prevHash.slice(0, 12)} ≠ ${prev.slice(0, 12)}) — satır silinmiş/araya eklenmiş olabilir`,
          lastHash: prev, firstId, lastId,
        };
      }
      if (typeof rows[i - 1].id === "number" && typeof r.id === "number" && r.id <= (rows[i - 1].id as number)) {
        return {
          ok: false, checked, brokenAt: pos,
          reason: `Sıra bozuk (${rows[i - 1].id} → ${r.id})`,
          lastHash: prev, firstId, lastId,
        };
      }
    }
    const want = auditRowHash(r.prevHash, r.ts, r.userId, r.username, r.action, r.entityType, r.entityId, r.details);
    if (want !== r.hash) {
      return {
        ok: false, checked, brokenAt: pos,
        reason: "Satır içeriği özet ile uyuşmuyor (değiştirilmiş)",
        lastHash: prev, firstId, lastId,
      };
    }
    prev = r.hash;
    checked++;
    if (typeof r.id === "number") {
      if (firstId === null) firstId = r.id;
      lastId = r.id;
    }
  }
  return {
    ok: true, checked, brokenAt: null,
    reason: rows.length ? "Zincir bütün." : "Doğrulanacak satır yok.",
    lastHash: prev, firstId, lastId,
  };
}

/** `GET /api/audit/export?format=jsonl` çıktısını satırlara çevirir (bozuk satır → hata). */
export function parseExportJsonl(text: string): AuditRowLike[] {
  const out: AuditRowLike[] = [];
  const lines = (text ?? "").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      throw new Error(`Satır ${i + 1}: geçerli JSON değil`);
    }
    const r = raw as Partial<AuditRowLike>;
    if (!r || typeof r.hash !== "string" || !/^[a-f0-9]{64}$/i.test(r.hash)) {
      throw new Error(`Satır ${i + 1}: kayıt özeti geçersiz`);
    }
    if (typeof r.prevHash !== "string" || typeof r.action !== "string") {
      throw new Error(`Satır ${i + 1}: zorunlu alan eksik`);
    }
    out.push({
      id: typeof r.id === "number" ? r.id : null,
      ts: String(r.ts ?? ""),
      userId: typeof r.userId === "number" ? r.userId : null,
      username: String(r.username ?? ""),
      action: r.action,
      entityType: String(r.entityType ?? ""),
      entityId: String(r.entityId ?? ""),
      details: typeof r.details === "string" ? r.details : JSON.stringify(r.details ?? {}),
      prevHash: r.prevHash,
      hash: String(r.hash).toLowerCase(),
    });
  }
  return out;
}

/** Dışa aktarılmış JSONL'i (DB'ye gitmeden) doğrular. */
export function verifyExportJsonl(text: string, opts: { expectedPrev?: string | null } = {}): RowVerify {
  return verifyChainRows(parseExportJsonl(text), opts);
}

// ───────────────────────── İmzalı kanıt raporu ─────────────────────────

export interface VerifyReport {
  format: "atikviewer-denetim-dogrulama";
  version: typeof VERIFY_REPORT_VERSION;
  at: string;
  /** "db" (canlı tablo), "export" (JSONL dosyası) ya da "archive" (manifesto). */
  source: "db" | "export" | "archive";
  ok: boolean;
  checked: number;
  firstId: number | null;
  lastId: number | null;
  lastHash: string;
  brokenAt: number | null;
  reason: string;
  /** Doğrulanan aralığın parça sayısı. */
  chunks: number;
}

export function buildVerifyReport(input: Omit<VerifyReport, "format" | "version">): VerifyReport {
  return { format: "atikviewer-denetim-dogrulama", version: VERIFY_REPORT_VERSION, ...input };
}

/** İmza gövdesi: sabit alan sırası (JSON anahtar sırasına bağlı değil). */
export function reportBody(r: VerifyReport): string {
  return JSON.stringify([
    r.format, r.version, r.at, r.source, r.ok, r.checked, r.firstId, r.lastId, r.lastHash, r.brokenAt, r.reason, r.chunks,
  ]);
}

export function signVerifyReport(r: VerifyReport, key: string | Buffer | null): string | null {
  if (!key) return null;
  return createHmac("sha256", key).update(reportBody(r)).digest("hex");
}

/** İmza doğrulama; anahtar/imza yoksa `false` ("doğrulanamaz" ≠ "geçerli"). */
export function verifyVerifyReport(r: VerifyReport, sig: string | null, key: string | Buffer | null): { ok: boolean; reason: string } {
  if (!key) return { ok: false, reason: "imza anahtarı tanımlı değil (AUDIT_ARCHIVE_KEY)" };
  if (!sig || !/^[a-f0-9]{64}$/i.test(sig)) return { ok: false, reason: "imza yok/biçimi geçersiz" };
  const want = Buffer.from(signVerifyReport(r, key) as string, "hex");
  const got = Buffer.from(sig, "hex");
  if (want.length !== got.length || !timingSafeEqual(want, got)) return { ok: false, reason: "imza eşleşmiyor" };
  return { ok: true, reason: "" };
}
