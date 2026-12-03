/**
 * Bakım işlemlerinin kurum kapsamı (tenant izolasyonu devamı).
 *
 * Neden: `purge-drafts`, `encrypt-legacy` ve saklama (retention) süpürmesi
 * **tüm kurumların** kayıtlarını etkiliyordu. `yonetici` rolü artık bir kuruma
 * üye olarak da alınabildiği için, A kurumunun yöneticisi B kurumunun
 * taslaklarını silebiliyordu — geri alınamaz, çapraz kurum işlem.
 *
 * Kural:
 *  - `TENANT_ISOLATION` kapalı → bakım **sistem geneli** (tek kurumlu kurulum,
 *    mevcut davranış aynen korunur).
 *  - açık + etkin kurum var → işlem yalnız o kurumun (ve `TENANT_FALLBACK`
 *    izin veriyorsa atanmamış) satırlarına dokunur.
 *  - açık + etkin kurum yok → işlem **reddedilir** (fail-closed).
 *  - sistem geneli bakım (cron/operatör) açıkça `?scope=global` ister **ve**
 *    `TENANT_ALLOW_GLOBAL_MAINTENANCE=1` gerektirir: yanlışlıkla çapraz kurum
 *    silme, bir bayrak verilmeden mümkün olmaz.
 */
import { envFlag } from "@/lib/authPosture";
import { normalizeOrg } from "@/lib/membership";
import { tenantConfig, tenantScope, type TenantScope } from "@/lib/tenant";

export type MaintenanceDecision =
  | { ok: true; scope: TenantScope; global: boolean; reason: string }
  | { ok: false; reason: string };

export interface MaintenanceInput {
  /** Oturumun etkin kurumu. */
  userOrg?: string | null;
  /** `?scope=global` istendi mi? */
  requestedGlobal?: boolean;
  env?: Record<string, string | undefined>;
}

export function maintenanceDecision(input: MaintenanceInput): MaintenanceDecision {
  const env = input.env ?? process.env;
  const cfg = tenantConfig(env);
  if (!cfg.enabled) {
    return { ok: true, scope: { mode: "tum" }, global: true, reason: "Kurum izolasyonu kapalı: bakım sistem geneli." };
  }
  if (input.requestedGlobal) {
    if (envFlag(env.TENANT_ALLOW_GLOBAL_MAINTENANCE)) {
      return { ok: true, scope: { mode: "tum" }, global: true, reason: "Sistem geneli bakım açıkça yetkilendirildi (TENANT_ALLOW_GLOBAL_MAINTENANCE=1)." };
    }
    return {
      ok: false,
      reason:
        "Kurum izolasyonu açıkken sistem geneli bakım için TENANT_ALLOW_GLOBAL_MAINTENANCE=1 gerekir; " +
        "varsayılan olarak işlem etkin kurumla sınırlıdır.",
    };
  }
  // Fail-closed: etkin kurum yoksa (TENANT_FALLBACK ne olursa olsun) **bakım
  // yapılmaz**. Silme/şifreleme gibi işlemleri "atanmamış" havuzuna yöneltmek
  // sürpriz olurdu; yönetici önce kurum seçmeli.
  const org = normalizeOrg(input.userOrg);
  if (!org) {
    return { ok: false, reason: "Etkin kurum seçili değil; bakım işlemi kurum kapsamı olmadan çalıştırılamaz." };
  }
  const scope = tenantScope({ org }, cfg);
  if (scope.mode === "yok") {
    return { ok: false, reason: "Etkin kurum seçili değil; bakım işlemi kurum kapsamı olmadan çalıştırılamaz." };
  }
  return { ok: true, scope, global: false, reason: "Bakım etkin kurumla sınırlı." };
}

/** Arayüz/denetim için kısa etiket. */
export function maintenanceScopeLabel(scope: TenantScope): string {
  if (scope.mode === "tum") return "global";
  if (scope.mode === "yok") return "yok";
  return `org:${scope.org || "(atanmamis)"}${scope.includeUnassigned ? "+atanmamis" : ""}`;
}
