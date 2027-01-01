/**
 * RLS politikasının **saf** tanımı (veritabanı importu yok).
 *
 * Neden ayrı dosya: hem sunucu modülü (`tenantRls.ts`) hem kurulum betiği
 * (`scripts/rls-setup.ts`) hem testler **aynı** SQL'i kullanmalı. Tek kaynak
 * olmadan "test edilen politika" ile "kurulan politika" sessizce ayrışır.
 *
 * Kapsam iki aileye ayrılır:
 *
 *  - **`org` sütunlu tablolar** (`RLS_ORG_TABLES`): satırın kurumu doğrudan
 *    kendi sütunundadır; politika `org` üzerinden kurulur.
 *  - **Ebeveyn kimliğiyle bağlı tablolar** (`RLS_CHILD_TABLES`): satırın kendi
 *    kurumu yoktur; `reports.id` / `studies.id` **benzersiz** olduğu için
 *    sahiplik `EXISTS` ile tek anlamlı belirlenir (aynı `study_uid` iki kurumda
 *    meşru olabildiği için `study_uid` bağlantısı bu iş için kullanılamaz).
 *
 * Kapsam dışı bırakılan tablolar ve gerekçeleri `RLS_EXCLUSIONS` içinde
 * **açıkça** yazılır; `tests/tenant-rls.test.ts` şemadaki her `org` sütunlu
 * tablonun ya kapsamda ya da gerekçeli listede olmasını zorlar (yeni tablo
 * sessizce RLS dışında kalamaz).
 */
export type TenantRlsMode = "kapali" | "politika" | "zorla";

/** Doğrudan `org` sütunu taşıyan kurum tabloları (politika `org` üzerinden). */
export const RLS_ORG_TABLES = [
  "cohorts",
  "dose_drl_history",
  "dose_records",
  "lesion_registry",
  "model_change_requests",
  "org_preference_policies",
  "patient_aliases",
  "peer_conferences",
  "reports",
  "studies",
  "study_label_vocabulary",
  "study_state",
  "triage_decisions",
] as const;

export interface RlsChildTable {
  table: string;
  /** Kurumu taşıyan ebeveyn tablo. */
  parent: "reports" | "studies";
  /** Çocuk tablodaki yabancı anahtar sütunu. */
  column: string;
}

/**
 * Ebeveyn kimliğiyle kuruma bağlanan tablolar. Hepsi **yabancı anahtar** ile
 * `reports.id` / `studies.id`'ye bağlıdır; bu yüzden sahiplik belirsiz değildir.
 */
export const RLS_CHILD_TABLES: readonly RlsChildTable[] = [
  { table: "peer_assignments", parent: "reports", column: "report_id" },
  { table: "peer_reviews", parent: "reports", column: "report_id" },
  { table: "report_addenda", parent: "reports", column: "report_id" },
  { table: "report_versions", parent: "reports", column: "report_id" },
  { table: "stored_files", parent: "studies", column: "study_id" },
  { table: "study_label_events", parent: "studies", column: "study_id" },
];

/** Politikası olan tüm tablolar (teşhis sorgusu ve betikler bunu kullanır). */
export const RLS_TABLES: readonly string[] = [
  ...RLS_ORG_TABLES,
  ...RLS_CHILD_TABLES.map((c) => c.table),
];

/** Politika adı tüm tablolarda aynıdır (teşhis sorgusu tek ad arar). */
export const RLS_POLICY_NAME = "arena_tenant_scope";

/**
 * Bilinçli olarak politika **kurulmayan** tablolar ve nedeni. Gerekçesiz muafiyet
 * yoktur: `tests/tenant-rls.test.ts` bu listeyi ve şema kapsamını birlikte denetler.
 */
export const RLS_EXCLUSIONS: Readonly<Record<string, string>> = {
  user_memberships:
    "oturum açma/üyelik çözümü kapsamdan ÖNCE çalışır; politika kullanıcıyı kendi kurumuna kilitler (fail-closed çıkmaz sokak)",
  share_links:
    "genel paylaşım jetonuyla kapsamsız erişilir (jeton yetenektir); politika paylaşımı kırardı — satır erişimi `shareRepo` + `shareAccess` ile denetlenir",
  notifications:
    "`study_uid`/`report_id` ile bağlı ama `study_uid` kurumlar arası benzersiz değil; satır sahipliği belirsiz → uygulama filtresi (`notificationScopeCondition`) korur",
  measurement_history:
    "ebeveyn FK'si yok; kurum `org` sütununda tutulur ve kapsam **uygulama katmanında** (`measurementRepo`) okuma koşulu + yazım anahtarı olarak uygulanır — aynı hasta numarası iki kurumda meşru",
  his_results:
    "HBYS kaynaklı, hasta numarası/`study_uid` ile bağlı; ebeveyn `id` FK'si yok",
  shadow_findings:
    "`study_uid` ile bağlı (kurumlar arası benzersiz değil); sahiplik `canAccessStudyUid` ile denetlenir",
  ai_model_runs:
    "`study_uid` ile bağlı (kurumlar arası benzersiz değil); koşunun `org` bağı uygulama katmanında süzülür (platform koşuları org=\"\" herkesçe görünür)",
  stow_queue: "arka plan kuyruğu sistem geneli işlenir (worker kapsam bildirmez)",
  cstore_queue: "arka plan kuyruğu sistem geneli işlenir (worker kapsam bildirmez)",
  batch_import_queue: "arka plan kuyruğu sistem geneli işlenir (worker kapsam bildirmez)",
  pacs_retrieval_jobs: "sistem geneli DIMSE işi; kurum bilgisi iş satırında yok",
  audit_delivery: "denetim teslimatı sistem geneli zamanlayıcıyla çalışır",
  audit_logs: "denetim defteri sistem geneli (yönetici tümünü görür, kurum filtresi uygulamada)",
  users: "kimlik doğrulama kapsamdan önce çalışır; kullanıcı birden çok kuruma üye olabilir",
  push_subscriptions:
    "cihaz aboneliği kullanıcıya bağlıdır (`user_id`); gönderim sistem geneli uyarı işidir ve kapsam bildirmez",
  user_preferences: "kullanıcı düzeyi (kurum değil); kişisel tercih satırları kullanıcıya bağlıdır",
  user_sessions: "oturum çözümü kapsamdan önce çalışır",
  login_attempts: "kimlik doğrulama sayacı kapsamsız çalışır",
  password_reset_tokens: "kimlik doğrulama akışı kapsamsız çalışır",
  saml_replay: "SAML tek kullanım defteri kapsamdan önce çalışır",
  erasure_requests:
    "kurum sütunu sonradan eklendi; eski başvuruda boştur ve gizlenmemelidir (yasal süre) → kapsamı `erasureRepo` uygular",
  legacy_patient_ids:
    "kurum sütunu sonradan eklendi; HL7 birleştirme defteri, okuma/yazma kapsamını `adtRepo` ve `erasureRepo` uygular",
  report_templates: "kurum öncesi paylaşılan şablon kataloğu (kurum alanı yok)",
  ai_model_registry:
    "satırın `org` bağı var ama platform satırları (org=\"\") her kurumca okunur; tek-kurum `org = kapsam` politikası platformu gizlerdi — görünürlük/gölgeleme uygulama katmanında (`visibleEntries`)",
  app_settings: "uygulama ayarları sistem geneli",
};

/** `TENANT_RLS` ortam bayrağını okur (bilinmeyen değer = kapalı). */
export function tenantRlsMode(env: NodeJS.ProcessEnv = process.env): TenantRlsMode {
  const v = (env.TENANT_RLS ?? "").trim().toLowerCase();
  if (["force", "zorla", "2"].includes(v)) return "zorla";
  if (["1", "on", "acik", "policy", "politika"].includes(v)) return "politika";
  return "kapali";
}

/**
 * `org` sütunlu tabloların politika koşulu (tek kaynak). Testler **bu** metni
 * kullanır; böylece kanıtlanan SQL, üretimde kurulan SQL'in kendisidir.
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

/**
 * Ebeveyn kimliğiyle bağlı tablonun koşulu. Ebeveyn satırı **görünmüyorsa**
 * çocuk satır da görünmez; bu yüzden RLS açıkken ebeveyn politikası ve çocuk
 * politikası aynı kapsamı iki kez uygular (savunma katmanı).
 */
export function rlsChildPredicate(c: RlsChildTable): string {
  return [
    "current_setting('app.mode', true) = 'tum'",
    "OR (current_setting('app.mode', true) = 'org' AND EXISTS (",
    `  SELECT 1 FROM ${c.parent} p WHERE p.id = ${c.table}.${c.column}`,
    "  AND (p.org = current_setting('app.org', true)",
    "       OR (current_setting('app.include_unassigned', true) = 'on' AND p.org = ''))",
    "))",
  ].join(" ");
}

/** Tablonun koşulu (org sütunlu ya da ebeveyn bağlantılı). */
export function rlsPredicateFor(table: string): string {
  const child = RLS_CHILD_TABLES.find((c) => c.table === table);
  if (child) return rlsChildPredicate(child);
  if ((RLS_ORG_TABLES as readonly string[]).includes(table)) return rlsPredicate();
  throw new Error(`RLS kapsamı tanımsız tablo: ${table}`);
}

/** Politika DDL'i (idempotent: her açılışta sadeleşir). */
export function rlsDdl(table: string, mode: TenantRlsMode): string[] {
  const pred = rlsPredicateFor(table);
  const stmts = [
    `DROP POLICY IF EXISTS ${RLS_POLICY_NAME} ON ${table}`,
    `CREATE POLICY ${RLS_POLICY_NAME} ON ${table} FOR ALL USING (${pred}) WITH CHECK (${pred})`,
    `ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`,
  ];
  if (mode === "zorla") stmts.push(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`);
  return stmts;
}
