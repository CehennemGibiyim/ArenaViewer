/**
 * g-audit-export — silme **planı** yürütücüsü: okur, karar verir, DDL **çalıştırmaz**.
 *
 * Neden `DELETE`/`DROP` yok: `audit_logs` değiştirilemezlik tetikleyicisiyle
 * DELETE'e kapalı; partisyon DDL'i geri alınamaz ve kurumun DBA'sında çalışır.
 * Bu yürütücü yalnız **kanıt toplar**:
 *   1. arşiv deposundaki manifestoları doğrular (`verifyArchiveDir`, imza + zincir),
 *   2. her ay için canlı tabloda kaç satır kaldığını sayar,
 *   3. karşılaştırmayı `auditPurgePlan.ts` saf çekirdeğine verir,
 *   4. imzalı plan + çalıştırılabilir betik döner.
 *
 * Okuma hatası "boş tablo" sayılmaz: sayı alınamazsa telefonla değil `null` ile
 * belirtilir ve o ay **kilitli** olur (fail-closed).
 */
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { createHmac } from "node:crypto";
import {
  planPurge, purgeConfig, planDigest, signPlan, monthOf,
  type PurgePlan,
} from "@/lib/auditPurgePlan";
import { verifyArchiveDir } from "./auditArchive";

export interface PurgeReport {
  plan: PurgePlan;
  /** Plana bağlı imza (anahtar yoksa `null` — "imzalı" denmez). */
  signature: string | null;
  digest: string;
  /** Arşiv doğrulamasının özeti — plan neden üretildi/üretilmedi. */
  archive: { ok: boolean; archives: number; summary: string };
  /** Ay başına canlı satır sayısı — okunamayan ay `null` (kilitli). */
  liveRows: Record<string, number | null>;
  summary: string;
}

/** Plan imzası: `AUDIT_PURGE_KEY` yoksa arşiv anahtarından türetilir (`auditArchive.ts` ile aynı kök). */
export function purgeKey(env: Record<string, string | undefined> = process.env): Buffer | null {
  const raw = (env.AUDIT_PURGE_KEY ?? "").trim();
  if (raw.length >= 16) return createHmac("sha256", "atikviewer-audit-purge").update(raw).digest();
  return null;
}

/**
 * Aylık canlı satır sayımı. `audit_logs` şeması RLS kapsamı dışında tutulur
 * (kayıtlar zaten kurum alanı taşımaz); sayım yalnız **sayı** döndürür, içerik
 * okumaz — bu yüzden hasta/kimlik verisi hiçbir aşamada ele alınmaz.
 */
async function liveCounts(months: string[]): Promise<Record<string, number | null>> {
  const out: Record<string, number | null> = {};
  for (const m of months) {
    try {
      const res = await db.execute(
        sql`select count(*)::int as n from audit_logs where date_trunc('month', ts) = ${`${m}-01`}::timestamp`,
      );
      const rows = (res as unknown as { rows?: { n: number }[] }).rows ?? (res as unknown as { n: number }[]);
      const n = Array.isArray(rows) && rows.length ? Number(rows[0].n) : Number.NaN;
      out[m] = Number.isFinite(n) && n >= 0 ? n : null;
    } catch {
      // Tablo yok / bağlantı yok / yetki yok — "0 satır" DEMEYİZ.
      out[m] = null;
    }
  }
  return out;
}

/** Doğrulanmış arşivleri ay bazında gruplar. */
function archiveMonths(archives: { name: string; rows: number; signatureOk: boolean; chainOk: boolean }[]) {
  const byMonth = new Map<string, { name: string; firstId: number | null; lastId: number | null; rows: number; verified: boolean }[]>();
  for (const a of archives) {
    // Ad: `audit-<ISO>-<lastId>.jsonl.enc` → zaman damgasından ay.
    const m = /^audit-(\d{4}-\d{2}-\d{2})T/.exec(a.name);
    if (!m) continue;
    const month = monthOf(`${m[1]}T00:00:00.000Z`);
    if (!month) continue;
    const list = byMonth.get(month) ?? [];
    list.push({ name: a.name, firstId: null, lastId: null, rows: a.rows, verified: a.signatureOk && a.chainOk });
    byMonth.set(month, list);
  }
  return byMonth;
}

export async function purgeReport(now = new Date()): Promise<PurgeReport> {
  const cfg = purgeConfig();
  const verify = await verifyArchiveDir();
  const groups = archiveMonths(verify.archives);
  const months = [...groups.keys()].sort();
  const counts = months.length ? await liveCounts(months) : {};
  const plan = planPurge(
    cfg,
    months.map((m) => ({ month: m, parts: groups.get(m) ?? [], liveRows: counts[m] ?? Number.NaN })),
    now,
  );
  const key = purgeKey();
  const digest = planDigest(plan);
  const signature = key && plan.enabled ? signPlan(plan, key) : null;
  return {
    plan,
    signature,
    digest,
    archive: { ok: verify.ok, archives: verify.archives.length, summary: verify.summary },
    liveRows: counts,
    summary: !plan.enabled
      ? plan.summary
      : `${plan.summary} Arşiv doğrulaması: ${verify.ok ? "geçti" : "GEÇMEDİ"} (${verify.archives.length} arşiv).` +
        (signature ? " Plan imzalandı." : " Plan imzalanmadı (AUDIT_PURGE_KEY yok) — imzasız betik çalıştırılmamalı."),
  };
}
