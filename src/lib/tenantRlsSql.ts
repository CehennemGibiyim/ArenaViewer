/**
 * RLS politikasının **saf** tanımı (veritabanı importu yok).
 *
 * Neden ayrı dosya: hem sunucu modülü (`tenantRls.ts`) hem kurulum betiği
 * (`scripts/rls-setup.ts`) hem testler **aynı** SQL'i kullanmalı. Tek kaynak
 * olmadan "test edilen politika" ile "kurulan politika" sessizce ayrışır.
 */
export type TenantRlsMode = "kapali" | "politika" | "zorla";

/**
 * Politikası kurulan tablolar. Üçü de `org` sütunu taşır ve `(org, …)` anahtarı
 * kullanır: `study_state` ek açıklama/anahtar kesit satırları da başka kuruma
 * okutulmamalı (aynı UID iki kurumda meşru olduğu için satır bazında ayrışır).
 */
export const RLS_TABLES = ["studies", "reports", "study_state"] as const;
/** Politika adı iki tabloda da aynıdır (teşhis sorgusu tek ad arar). */
export const RLS_POLICY_NAME = "arena_tenant_scope";

/** `TENANT_RLS` ortam bayrağını okur (bilinmeyen değer = kapalı). */
export function tenantRlsMode(env: NodeJS.ProcessEnv = process.env): TenantRlsMode {
  const v = (env.TENANT_RLS ?? "").trim().toLowerCase();
  if (["force", "zorla", "2"].includes(v)) return "zorla";
  if (["1", "on", "acik", "policy", "politika"].includes(v)) return "politika";
  return "kapali";
}

/**
 * Politika koşulu (tek kaynak). Testler **bu** metni kullanır; böylece
 * kanıtlanan SQL, üretimde kurulan SQL'in kendisidir.
 */
export function rlsPredicate(): string {
  return [
    "current_setting('app.mode', true) = 'tum'",
    "OR (current_setting('app.mode', true) = 'org' AND (",
    "  org = current_setting('app.org', true)",
    "  OR (current_setting('app.include_unassigned', true) = 'on' AND org = '')",
    "))",
  ].join(" ");
}

/** Politika DDL'i (idempotent: her açılışta sadeleşir). */
export function rlsDdl(table: (typeof RLS_TABLES)[number], mode: TenantRlsMode): string[] {
  const pred = rlsPredicate();
  const stmts = [
    `DROP POLICY IF EXISTS ${RLS_POLICY_NAME} ON ${table}`,
    `CREATE POLICY ${RLS_POLICY_NAME} ON ${table} FOR ALL USING (${pred}) WITH CHECK (${pred})`,
    `ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`,
  ];
  if (mode === "zorla") stmts.push(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`);
  return stmts;
}

