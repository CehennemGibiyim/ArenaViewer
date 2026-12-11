/**
 * Ölçüm geçmişi — **saf** kurum kapsamı kararları (t-privacy).
 *
 * Neden ayrı dosya: SQL/DB katmanı (`server/measurementRepo.ts`) olmadan da
 * kararlar test edilebilsin. Veritabanı importu yok; bu dosya yalnız `TenantScope`
 * ile çalışır.
 *
 * ## Kapatılan açık
 *
 * `measurement_history` yalnız hasta numarasıyla filtreleniyordu ve kurum sütunu
 * yoktu: B kurumunun kullanıcısı, A kurumunun hasta numarasını bilerek başka
 * kurumun hasta adını ve lezyon ölçümlerini okuyabiliyor; yazımda
 * `onConflictDoUpdate` ile o satırı **ezebiliyordu**.
 *
 * Kararlar:
 *  - İzolasyon kapalı → kapsam `tum` (eski davranış, koşul yok).
 *  - Kapsam `yok` (etkin kurum yok) → **hiçbir satır** okunmaz/yazılmaz.
 *  - Kapsam `org` → yalnız o kurumun satırı; `includeUnassigned` ise geçiş
 *    satırları (`org = ''`) okunabilir ama **ezilmez**.
 */
import type { TenantScope } from "./tenant";

/** Yazılacak satırın kurumu: izolasyon açıksa etkin kurum, kapalıysa boş. */
export function measurementWriteOrg(scope: TenantScope): string {
  return scope.mode === "org" ? scope.org : "";
}

/** Kapsam bu satırı **okuyabilir** mi? */
export function canReadMeasurementRow(scope: TenantScope, rowOrg: string): boolean {
  if (scope.mode === "tum") return true;
  if (scope.mode === "yok") return false;
  if (rowOrg === scope.org) return true;
  return scope.includeUnassigned && rowOrg === "";
}

/**
 * Kapsam bu satırı **güncelleyebilir** mi?
 *
 * `includeUnassigned` okuma için geçiş satırını açar, yazma için **açmaz**:
 * eski (kurumsuz) satırın kimin olduğu bilinmediği için bir kurumun yazımı onu
 * sessizce sahiplenmemelidir.
 */
export function sameOrgForWrite(scope: TenantScope, rowOrg: string): boolean {
  if (scope.mode === "tum") return true;
  if (scope.mode === "yok") return false;
  // Etkin kurum yoksa (`org: ""`) yazım yok: boş kurum anahtarı tüm kurumların
  // geçiş satırlarını paylaşır. Okuma tarafı geçişi açar, yazma açmaz.
  if (!scope.org) return false;
  return rowOrg === scope.org;
}

/** Kapsamın yazım modu (denetim satırında ve panelde gösterilir). */
export function measurementWriteMode(scope: TenantScope): "global" | "org" | "kapalı" {
  if (scope.mode === "tum") return "global";
  if (scope.mode === "yok") return "kapalı";
  return scope.org ? "org" : "kapalı";
}

/**
 * Kapsam ölçüm **yazabilir** mi?
 *
 * Etkin kurum seçilmemişken (`mode: "org"`, `org: ""`) yazım reddedilir:
 * boş kurumla yazmak tüm kurumların geçiş satırlarının anahtarını (`org = ''`)
 * paylaşır ve birinin değeri diğerininkini ezerdi. Okuma tarafında geçiş
 * satırları görünür kalır (`includeUnassigned`).
 */
export function canWriteMeasurements(scope: TenantScope): boolean {
  if (scope.mode === "tum") return true;
  if (scope.mode === "yok") return false;
  return scope.org.length > 0;
}
