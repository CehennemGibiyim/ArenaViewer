/**
 * API anahtarıyla gelen **makine** isteklerinin kurum kapsamı (HBYS/RIS, HL7,
 * FHIR, MPPS, DICOMweb).
 *
 * Bu isteklerde oturum yoktur; hangi kuruma yazılacağı kurulumda `INGEST_ORG`
 * ile verilir. Kapsam sistem işi kapsamı (`systemTenantScope`) **değildir**: bir
 * anahtar yalnız kendi kurumunun kaydını görür ve değiştirir.
 *
 * İzolasyon açık, `INGEST_ORG` boş ve atanmamış satırlar gizliyse kayıt hiçbir
 * kurumda görünmezdi (RLS açıkken yazım da reddedilir). Bu durumda istek
 * sessizce yutulmaz; ne yapılması gerektiğini söyleyen 503 döner.
 */
import { ingestOrg, tenantConfig, tenantScope, type TenantScope } from "@/lib/tenant";
import { enterTenantScope } from "./tenantContext";

export type MachineScope =
  | { ok: true; scope: TenantScope; org: string }
  | { ok: false; status: 503; error: string };

export const MACHINE_ORG_MISSING =
  "Kurum izolasyonu açık ama INGEST_ORG tanımsız: gelen kaydın hangi kuruma ait olduğu bilinmiyor. INGEST_ORG'u kurum koduyla tanımlayın.";

/** Kapsamı belirler (bağlama yazmaz). */
export function machineTenantScope(env: Record<string, string | undefined> = process.env): MachineScope {
  const cfg = tenantConfig(env);
  const org = ingestOrg({ envOrg: env.INGEST_ORG, cfg });
  const scope = tenantScope({ org }, cfg);
  if (scope.mode === "yok") return { ok: false, status: 503, error: MACHINE_ORG_MISSING };
  return { ok: true, scope, org };
}

/** Kapsamı belirler ve **bu isteğin** bağlantılarına bildirir (eşzamanlı çağrılmalı). */
export function enterMachineScope(env: Record<string, string | undefined> = process.env): MachineScope {
  const m = machineTenantScope(env);
  if (m.ok) enterTenantScope(m.scope);
  return m;
}
