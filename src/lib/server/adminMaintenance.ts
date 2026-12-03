/**
 * Kurum kapsamlı bakım işlemleri (admin uçlarının veri katmanı).
 *
 * Uç dosyası ince kalsın ve mantık HTTP olmadan test edilebilsin diye ayrıldı.
 * Kapsam kararı `maintenanceDecision` (saf) tarafından verilir; buradaki
 * fonksiyonlar verilen `TenantScope` dışına **hiç** dokunmaz.
 * `mode: "tum"` = eski sistem geneli davranış.
 */
import { and, eq, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { reports, studies } from "@/db/schema";
import type { TenantScope } from "@/lib/tenant";
import { encryptText, isEncrypted } from "./crypto";
import { studyOrgCondition, studyOrgConditionFor } from "./tenantRepo";
import { withTenantScope } from "./tenantContext";

/** `reports` satırlarını kurum kapsamına bağlayan alt sorgu koşulu. */
export function reportsScopeCondition(scope: TenantScope): ReturnType<typeof sql> | undefined {
  if (scope.mode === "tum") return undefined;
  if (scope.mode === "yok") return sql`false`;
  return sql`${reports.studyId} in (select s.id from studies s where ${studyOrgConditionFor(scope, sql`s.org`)})`;
}

/**
 * Süresi dolmuş taslak raporları siler (yalnız kapsam içindeki çalışmaların).
 * Dönen sayı gerçekten silinen satır sayısıdır.
 */
export async function purgeExpiredDrafts(scope: TenantScope, days: number): Promise<number> {
  if (days <= 0) return 0;
  // Sorgular bağlantı düzeyinde kapsamla çalışır (RLS hazırlığı).
  return withTenantScope(scope, () => purgeExpiredDraftsInner(scope, days));
}

async function purgeExpiredDraftsInner(scope: TenantScope, days: number): Promise<number> {
  const cutoff = new Date(Date.now() - days * 86_400_000);
  const base = and(eq(reports.status, "taslak"), lt(reports.updatedAt, cutoff));
  if (scope.mode === "yok") return 0;
  const orgCond = reportsScopeCondition(scope);
  const del = await db
    .delete(reports)
    .where(orgCond ? and(base, orgCond) : base)
    .returning({ id: reports.id });
  return del.length;
}

export interface EncryptLegacyResult {
  studies: number;
  reports: number;
}

/**
 * Açık (şifrelenmemiş) kimlik alanlarını kapsam içinde şifreler.
 * Sayaçlar yalnız gerçekten güncellenen satırları sayar.
 */
export async function encryptLegacyInScope(scope: TenantScope): Promise<EncryptLegacyResult> {
  if (scope.mode === "yok") return { studies: 0, reports: 0 };
  return withTenantScope(scope, () => encryptLegacyInScopeInner(scope));
}

async function encryptLegacyInScopeInner(scope: TenantScope): Promise<EncryptLegacyResult> {
  let ns = 0;
  let nr = 0;
  const stCond = studyOrgCondition(scope);
  const stRows = await db
    .select({ id: studies.id, n: studies.patientName, p: studies.patientId })
    .from(studies)
    .where(stCond);
  for (const s of stRows) {
    if (!isEncrypted(s.n) || !isEncrypted(s.p)) {
      await db.update(studies).set({ patientName: encryptText(s.n), patientId: encryptText(s.p) }).where(eq(studies.id, s.id));
      ns++;
    }
  }
  const rCond = reportsScopeCondition(scope);
  const rRows = await db
    .select({ id: reports.id, k: reports.keyImageDataUrl, c: reports.clinicalInfo })
    .from(reports)
    .where(rCond);
  for (const r of rRows) {
    if ((r.k && !isEncrypted(r.k)) || (r.c && !isEncrypted(r.c))) {
      await db.update(reports).set({ keyImageDataUrl: encryptText(r.k), clinicalInfo: encryptText(r.c) }).where(eq(reports.id, r.id));
      nr++;
    }
  }
  return { studies: ns, reports: nr };
}
