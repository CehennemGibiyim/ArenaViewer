import {
  pgTable,
  serial,
  text,
  integer,
  timestamp,
  jsonb,
  real,
  boolean,
  uniqueIndex,
  index,
} from "drizzle-orm/pg-core";
import type { CohortDefinition } from "@/lib/cohort";
import type { LesionRecord } from "@/lib/lesionRegistry";

/**
 * Kullanıcı hesabı. `passwordHash` scrypt ile üretilir ("-" = parolasız/demo satırı).
 * İki faktörlü doğrulama için `twoFactorSecret` (TOTP gizli anahtarı, açık metin:
 * yalnızca bu sunucuda tutulur) ve `twoFactorEnabled`.
 */
export const users = pgTable("users", {
  id: serial("id").primaryKey(),
  username: text("username").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  fullName: text("full_name").notNull(),
  title: text("title").notNull().default(""),
  regNo: text("reg_no").notNull().default(""),
  role: text("role").notNull().default("radyolog"), // yonetici | radyolog | teknisyen
  active: boolean("active").notNull().default(true),
  twoFactorSecret: text("two_factor_secret").notNull().default(""),
  twoFactorEnabled: boolean("two_factor_enabled").notNull().default(false),
  /**
   * Kurumsal dizin (LDAP/AD) kimliği: dizindeki kullanıcının DN'i.
   * Parola **asla** burada tutulmaz (`password_hash` = "-"); kimlik doğrulama
   * her girişte dizinde yapılır. Boş = yerel hesap.
   */
  ldapDn: text("ldap_dn").notNull().default(""),
  /**
   * SAML bağlantısı: IdP entityID + NameID. Çift birlikte kimliğin kalıcı eşidir;
   * oturum bu eşleşmeyle açılır, e-posta ile eşleştirme varsayılan KAPALIDIR.
   */
  samlIssuer: text("saml_issuer").notNull().default(""),
  samlNameId: text("saml_name_id").notNull().default(""),
  /**
   * Kendi kendine parola sıfırlama için e-posta (w-auth). Adres **şifreli**
   * (`email_cipher`, AES-256-GCM) saklanır; yalnız arama için deterministik
   * `email_hash` (pepper'lı SHA-256) tutulur. İkisi de boş = e-posta yok.
   */
  emailCipher: text("email_cipher"),
  emailHash: text("email_hash"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  lastLoginAt: timestamp("last_login_at"),
}, (t) => [
  index("users_ldap_dn_idx").on(t.ldapDn),
  index("users_email_hash_idx").on(t.emailHash),
  index("users_saml_idx").on(t.samlIssuer, t.samlNameId),
]);

/**
 * SAML tek kullanım kaydı: doğrulanmış her Assertion ID'si buraya yazılır.
 *
 * Neden DB: uygulama birden çok süreçte çalışabilir; yeniden oynatma (replay)
 * korumasının süreçler arası çalışması gerekir. `assertion_id` benzersizdir;
 * yinelenen ekleme hata verir ve giriş reddedilir.
 */
export const samlReplay = pgTable(
  "saml_replay",
  {
    id: serial("id").primaryKey(),
    assertionId: text("assertion_id").notNull(),
    consumedAt: timestamp("consumed_at").notNull().defaultNow(),
    /** Assertion'ın son geçerlilik anı; sonrasında satır silinebilir. */
    expiresAt: timestamp("expires_at").notNull(),
  },
  (t) => [uniqueIndex("saml_replay_assertion_idx").on(t.assertionId), index("saml_replay_expiry_idx").on(t.expiresAt)]
);

/**
 * Veri sahibi silme/anonimleştirme başvuruları (KVKK m.7/m.11, t-privacy).
 *
 * Başvuru **staff** tarafından veri sahibi adına açılır; karar yalnız yönetici
 * verir. Onayda eşleşen çalışmaların kimlik alanları anonimleştirilir; serbest
 * metin raporlar ve DICOM pikselleri otomatik temizlenmez (elle inceleme).
 */
export const erasureRequests = pgTable("erasure_requests", {
  id: serial("id").primaryKey(),
  patientId: text("patient_id").notNull(),
  accession: text("accession").notNull().default(""),
  reason: text("reason").notNull(),
  status: text("status").notNull().default("talep"), // talep | onaylandi | reddedildi
  requestedBy: integer("requested_by").references(() => users.id, { onDelete: "set null" }),
  decidedBy: integer("decided_by").references(() => users.id, { onDelete: "set null" }),
  decidedAt: timestamp("decided_at"),
  decisionNote: text("decision_note").notNull().default(""),
  affected: integer("affected").notNull().default(0),
  /**
   * Onay sonrası kalan kimlik doğrulaması (t-privacy). `-1` → doğrulama
   * koşmadı (talep/red) veya tarama yapılamadı; `0` → eşleşme kalmadı.
   * Yalnız sayı/risk saklanır, kimlik metni saklanmaz.
   */
  residualHits: integer("residual_hits").notNull().default(-1),
  residualRisk: text("residual_risk").notNull().default(""),
  verifiedAt: timestamp("verified_at"),
  /** Başvurunun açıldığı kurum: aynı hasta no başka kurumda başka kişi olabilir. */
  org: text("org").notNull().default(""),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [
  index("erasure_status_idx").on(t.status),
  index("erasure_patient_idx").on(t.patientId),
]);

/**
 * Parola sıfırlama jetonları (w-auth).
 *
 * Jetonun kendisi **saklanmaz**: yalnız SHA-256 özeti. Tek kullanımlık ve
 * 30 dakika ömürlüdür; kullanıldığında tüm oturumlar iptal edilir.
 */
export const passwordResetTokens = pgTable("password_reset_tokens", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull(),
  expiresAt: timestamp("expires_at").notNull(),
  usedAt: timestamp("used_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [
  index("password_reset_hash_idx").on(t.tokenHash),
  index("password_reset_user_idx").on(t.userId),
]);

/**
 * Sunucu taraflı oturum kaydı (w-auth / f-kimlik-rbac).
 *
 * Çerez yalnızca `sid` (rastgele kimlik) ve uid taşır; bu tablodaki satır
 * iptal edilirse (`revoked_at`) imzalı çerez teknik olarak geçerli olsa bile
 * istek reddedilir. Böylece "açık oturumları listele / bu cihazı kapat /
 * tümünü kapat" gerçek anlamda çalışır.
 *
 * `id_hash`: oturum kimliğinin SHA-256'sı saklanır (veritabanı sızarsa çerez
 * kimlikleri doğrudan kullanılamaz).
 */
export const userSessions = pgTable(
  "user_sessions",
  {
    id: serial("id").primaryKey(),
    idHash: text("id_hash").notNull().unique(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at").notNull().defaultNow(),
    expiresAt: timestamp("expires_at").notNull(),
    revokedAt: timestamp("revoked_at"),
    ip: text("ip").notNull().default(""),
    userAgent: text("user_agent").notNull().default(""),
    /**
     * SSO oturum bağı (w-auth): IdP `sub` ve `sid` iddiaları. Back-channel
     * logout bu değerlerle oturumu düşürür. Yerel girişlerde boş kalır.
     */
    idpSub: text("idp_sub").notNull().default(""),
    idpSid: text("idp_sid").notNull().default(""),
    /**
     * Çoklu üyelik (f-kimlik-rbac): oturumun **etkin kurum kodu**. Boş = hesabın
     * taban rolü geçerli. Oturum başına tutulur; aynı hekim iki cihazda iki
     * kurumda çalışabilir (üyeliği yoksa geçiş reddedilir).
     */
    activeOrg: text("active_org").notNull().default(""),
  },
  (t) => [
    index("user_sessions_user_idx").on(t.userId),
    index("user_sessions_exp_idx").on(t.expiresAt),
    index("user_sessions_idp_sub_idx").on(t.idpSub),
    index("user_sessions_idp_sid_idx").on(t.idpSid),
  ]
);

/**
 * Çoklu üyelik (f-kimlik-rbac): kullanıcı → kurum → rol.
 *
 * `users.role` hesabın **taban** rolüdür (üyeliği olmayan/tek kurumlu
 * kurulumlarda tek başına yeter). Birden çok kurumda çalışan hekimde yetki,
 * oturumun etkin kurumunun satırından gelir (`user_sessions.active_org`).
 * Tablo çalışma anında `CREATE TABLE IF NOT EXISTS` ile de açılır
 * (`server/membershipRepo.ts`) — yükseltmede ayrı geçiş adımı gerekmez.
 */
export const userMemberships = pgTable(
  "user_memberships",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    org: text("org").notNull(),
    role: text("role").notNull().default("radyolog"),
    /** yerel | ldap | oidc — yetki farkı yaratmaz, denetim/arayüz içindir. */
    source: text("source").notNull().default("yerel"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("user_memberships_user_org_uq").on(t.userId, t.org),
    index("user_memberships_org_idx").on(t.org),
  ]
);

/** Giriş denemeleri — kaba kuvvet kilidi (lockout) ve denetim için. */
export const loginAttempts = pgTable(
  "login_attempts",
  {
    id: serial("id").primaryKey(),
    username: text("username").notNull().default(""),
    ip: text("ip").notNull().default(""),
    ok: boolean("ok").notNull().default(false),
    at: timestamp("at").notNull().defaultNow(),
    reason: text("reason").notNull().default(""),
  },
  (t) => [index("login_attempts_user_idx").on(t.username, t.at)]
);

export const auditLogs = pgTable(
  "audit_logs",
  {
    id: serial("id").primaryKey(),
    ts: timestamp("ts", { precision: 3 }).notNull(),
    userId: integer("user_id"),
    username: text("username").notNull().default(""),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull().default(""),
    entityId: text("entity_id").notNull().default(""),
    details: text("details").notNull().default("{}"),
    prevHash: text("prev_hash").notNull(),
    hash: text("hash").notNull(),
  },
  (t) => [index("audit_logs_ts_idx").on(t.ts)]
);

export const studies = pgTable("studies", {
  id: serial("id").primaryKey(),
  /** DICOM StudyInstanceUID — benzersizlik **kurum bazlıdır** (`(org, study_uid)`).
   * Aynı UID iki kurumda meşru olarak bulunabilir (ortak PACS / aynı incelemenin
   * iki kurumda ayrı okunması); global benzersizlik bunu engelliyordu. */
  studyUid: text("study_uid").notNull(),
  patientName: text("patient_name").notNull().default("ANONIM"), // şifreli
  patientId: text("patient_id").notNull().default("TR-000001"), // şifreli
  patientAge: text("patient_age").notNull().default("-"),
  patientSex: text("patient_sex").notNull().default("U"),
  modality: text("modality").notNull(),
  bodyPart: text("body_part").notNull(),
  studyDate: text("study_date").notNull().default(""),
  seriesDescription: text("series_description").notNull(),
  /**
   * Cihaz (DICOM 0008,1010 StationName) ve protokol (0018,1030 ProtocolName).
   * Doz kalitesi kırılımı için tutulur; hasta kimliği değil, **cihaz/protokol**
   * adıdır. Eski satırlarda boş; kolon çalışma anında da eklenir (`studyRepo`).
   */
  stationName: text("station_name").notNull().default(""),
  protocolName: text("protocol_name").notNull().default(""),
  /**
   * İstem formundan (MWL/HBYS) gelen klinik endikasyon (d-icd). Yalnız
   * uygunluk puanı ve rapor ekranı ön dolgusu için tutulur; kolon eski
   * kurulumlarda çalışma anında da eklenir (`studyRepo`).
   */
  indication: text("indication").notNull().default(""),
  institution: text("institution").notNull().default(""),
  sliceCount: integer("slice_count").notNull().default(1),
  workStatus: text("work_status").notNull().default("bekliyor"), // bekliyor | okunuyor | taslak | onayli
  assignedTo: integer("assigned_to").references(() => users.id, { onDelete: "set null" }),
  triageLevel: text("triage_level").notNull().default(""),
  triageScore: real("triage_score").notNull().default(0),
  aiEngine: text("ai_engine").notNull().default(""),
  source: text("source").notNull().default("yerel"), // yerel | pacs | his
  accession: text("accession").notNull().default(""),
  hasFiles: boolean("has_files").notNull().default(false),
  /**
   * Kurum kodu (çoklu üyelik / tenant izolasyonu). Boş = **atanmamış** eski
   * satır; `TENANT_ISOLATION=org` iken görünürlüğü `TENANT_FALLBACK` belirler.
   * Sütun çalışma anında da eklenir (`server/tenantRepo.ts`).
   */
  org: text("org").notNull().default(""),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [
  index("studies_org_idx").on(t.org),
  /** Kurum içinde UID tekil; kurumlar arasında değil. */
  uniqueIndex("studies_org_uid_uq").on(t.org, t.studyUid),
  index("studies_assigned_to_idx").on(t.assignedTo),
  // `studies_org_id_uq` bilerek burada DEĞİL: `reports_org_study_fk` onu kullanırken
  // drizzle-kit dizini göremez, "yok" sanıp yeniden kurmaya çalışır ve push yarıda
  // kalır. İkisini de sahip rolle `src/lib/ownerSchemaSql.ts` kurar.
]);

export const reports = pgTable("reports", {
  id: serial("id").primaryKey(),
  studyId: integer("study_id")
    .notNull()
    .references(() => studies.id, { onDelete: "cascade" }),
  status: text("status").notNull().default("taslak"),
  version: integer("version").notNull().default(1),
  mode: text("mode").notNull().default("kapsamli"),
  clinicalInfo: text("clinical_info").notNull().default(""), // şifreli
  technique: text("technique").notNull().default(""),
  findingsText: text("findings_text").notNull().default(""),
  impression: text("impression").notNull().default(""),
  recommendation: text("recommendation").notNull().default(""),
  findingsJson: jsonb("findings_json").notNull().default([]),
  findingsApproval: jsonb("findings_approval").notNull().default({}),
  /** Reddedilen/düzenlenen bulgu gerekçeleri (bulgu id → metin). */
  findingsReason: jsonb("findings_reason").notNull().default({}),
  /** Gerekçe sınıfları (bulgu id → sınıf; r-review). Hekimin onayladığı/değiştirdiği seçim. */
  findingsReasonClass: jsonb("findings_reason_class").notNull().default({}),
  /**
   * Cümle → bulgu bağları (r-link): kaydedilen anlık görüntü + hekimin elle
   * düzeltmeleri. Otomatik bağlar açılışta yeniden hesaplanır; elle olanlar
   * cümle metni aynıysa yeniden uygulanır. `src/lib/reportLinks.ts`.
   */
  findingLinks: jsonb("finding_links").notNull().default([]),
  triageLevel: text("triage_level").notNull().default("rutin"),
  triageScore: real("triage_score").notNull().default(0),
  aiModel: text("ai_model").notNull().default(""),
  engine: text("engine").notNull().default(""),
  modelCard: text("model_card").notNull().default(""),
  approvedBy: text("approved_by").notNull().default(""),
  doctorTitle: text("doctor_title").notNull().default(""),
  doctorRegNo: text("doctor_reg_no").notNull().default(""),
  institution: text("institution").notNull().default(""),
  approvedAt: timestamp("approved_at"),
  contentHash: text("content_hash").notNull().default(""),
  signatureMeta: text("signature_meta").notNull().default(""),
  keyImageDataUrl: text("key_image_data_url").notNull().default(""), // şifreli
  createdBy: integer("created_by"),
  /**
   * Raporun kurumu — **çalışmasından türetilir**, istemciden yazılmaz.
   * `reports_org_sync_trg` her INSERT/UPDATE'te doldurur; `reports_org_study_fk`
   * `(org, study_id) → studies(org, id)` bileşik anahtarıyla başka kurumun
   * çalışmasına bağlanmayı veritabanında engeller (`tenantIntegrity.ts`).
   */
  org: text("org").notNull().default(""),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [
  index("reports_org_idx").on(t.org),
  index("reports_created_by_idx").on(t.createdBy),
]);

/**
 * Gölge mod (shadow mode) kaydı: henüz doğrulanmamış model çıktılarının rapora
 * girilmeden toplanması. Bulgular "aday" niteliğinde kalır; değerlendirme hekim
 * onayına bağlıdır. Ayrıntı: docs/KLINIK_DOGRULAMA_PLANI.md §2.
 */
export const shadowFindings = pgTable("shadow_findings", {
  id: serial("id").primaryKey(),
  engine: text("engine").notNull(),
  model: text("model").notNull().default(""),
  studyUid: text("study_uid").notNull().default(""),
  modality: text("modality").notNull().default(""),
  findingCount: integer("finding_count").notNull().default(0),
  findingsJson: jsonb("findings_json").notNull().default([]),
  createdBy: integer("created_by"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const reportVersions = pgTable("report_versions", {
  id: serial("id").primaryKey(),
  reportId: integer("report_id")
    .notNull()
    .references(() => reports.id, { onDelete: "cascade" }),
  versionNo: integer("version_no").notNull(),
  action: text("action").notNull(),
  snapshot: text("snapshot").notNull(),
  createdBy: integer("created_by"),
  createdByName: text("created_by_name").notNull().default(""),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const reportAddenda = pgTable("report_addenda", {
  id: serial("id").primaryKey(),
  reportId: integer("report_id")
    .notNull()
    .references(() => reports.id, { onDelete: "cascade" }),
  text: text("text").notNull(),
  createdBy: integer("created_by"),
  createdByName: text("created_by_name").notNull().default(""),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

/**
 * Yapılandırılmış skorlama kayıt öğeleri (r-structured-score kademesi).
 * Her skor satırının rapora eklenmesi burada saklanır: sistem, kategori,
 * metin, ekleyen, zaman ve raporun o anki durumu (taslak/onaylı). Rapor
 * onaylıysa satır ek olarak eklenir (eklendi-ek); taslaksa doğrudan metin
 * içeriğine eklenir (taslak).
 */
export const scoreEntries = pgTable("score_entries", {
  id: serial("id").primaryKey(),
  reportId: integer("report_id")
    .notNull()
    .references(() => reports.id, { onDelete: "cascade" }),
  system: text("system").notNull(),
  category: text("category").notNull(),
  text: text("text").notNull(),
  createdBy: integer("created_by"),
  createdByName: text("created_by_name").notNull().default(""),
  reportStatus: text("report_status").notNull().default(""),
  status: text("status").notNull().default("taslak"),
  revisionNote: text("revision_note"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

/**
 * Süreli paylaşım bağlantısı (F5): rapor/çalışma özetinin dışa açık, süreli,
 * kapatılabilir ve erişimleri denetlenen şekilde paylaşılması.
 */
export const shareLinks = pgTable("share_links", {
  id: serial("id").primaryKey(),
  token: text("token").notNull().unique(),
  kind: text("kind").notNull(), // report | image
  reportId: integer("report_id").references(() => reports.id, { onDelete: "cascade" }),
  studyId: integer("study_id").references(() => studies.id, { onDelete: "cascade" }),
  createdBy: integer("created_by"),
  createdByName: text("created_by_name").notNull().default(""),
  expiresAt: timestamp("expires_at").notNull(),
  revokedAt: timestamp("revoked_at"),
  accessCount: integer("access_count").notNull().default(0),
  /** Görüntüleme üst sınırı; null → sınırsız (f-share). Eski satırlarda null. */
  maxAccessCount: integer("max_access_count"),
  lastAccessAt: timestamp("last_access_at"),
  /** Alıcı erişim kodu özeti (scrypt); null → bağlantı kod istemez (f-share). */
  accessHash: text("access_hash"),
  /** Kodlu bağlantıda ardışık yanlış deneme sayısı. */
  failedAttempts: integer("failed_attempts").notNull().default(0),
  /** Deneme kilidinin bitişi (yanlış denemeler tükendiğinde). */
  lockedUntil: timestamp("locked_until"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

/**
 * İkinci okuma / peer review (D): raporun değerlendiren ikinci hekimden gelen uyum kaydı.
 * contentHash, incelemenin hangi rapor sürümüne ait olduğunu taşır.
 */
export const peerReviews = pgTable("peer_reviews", {
  id: serial("id").primaryKey(),
  reportId: integer("report_id")
    .notNull()
    .references(() => reports.id, { onDelete: "cascade" }),
  result: text("result").notNull(), // uyumlu | kismen-uyumlu | uyumsuz
  discrepancyType: text("discrepancy_type").notNull().default(""),
  note: text("note").notNull().default(""),
  reviewedBy: integer("reviewed_by"),
  reviewedByName: text("reviewed_by_name").notNull().default(""),
  contentHash: text("content_hash").notNull().default(""),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

/**
 * İkinci okuma **ataması** (d-peer): örneklenen rapor belirli bir hekime atanır.
 *
 * Neden ayrı tablo: `peer_reviews` bir **sonucu** tutar (kim, hangi puan); atama
 * ise sonuç doğmadan önceki iştir ve tamamlanınca sonuç kaydı ayrı yazılır.
 * Rapor başına tek atama vardır (`peer_assignments_report_uq`); iptal edilen
 * atama silinmez, `status = 'iptal'` olur (denetim izi).
 */
/**
 * Çalışma başına doz özeti (kümülatif hasta dozu için).
 *
 * Neden ayrı tablo: RDSR tarayıcıda çözülüyor ve kalıcı değil; hasta düzeyinde
 * toplam tutabilmek için çalışma başına **özet** sunucuda saklanır (tam SR
 * belgesi değil). Hasta gruplaması `patient_id` üzerindendir ve yalnız çalışma
 * kaydı varsa doldurulur; kimlik eşleştirme yapılmaz.
 *
 * `(org, study_uid)` benzersizdir: yeniden çekilen RDSR aynı satırı günceller
 * (mükerrer toplam olmaz).
 */
/**
 * DRL **sürüm geçmişi**: her kurum DRL kaydı buraya bir satır yazar.
 *
 * Neden: kalite oranı hangi eşikle hesaplandıysa o değerle okunmalı. Bugünkü
 * DRL ile geçmişi yorumlamak «eşiği düşürünce eski aşımlar buharlaştı»
 * yanılgısı üretir. Satırlar **sayısal** değerler ve değişiklik özetidir;
 * hasta verisi yoktur.
 */
export const doseDrlHistory = pgTable("dose_drl_history", {
  id: serial("id").primaryKey(),
  /** Kurum kodu; boş = genel (tek kurumlu) kayıt. */
  org: text("org").notNull().default(""),
  /** kurum | genel — kaydın hangi anahtara yazıldığı. */
  scope: text("scope").notNull().default("kurum"),
  entries: jsonb("entries").notNull().default([]),
  changes: jsonb("changes").notNull().default([]),
  changeCount: integer("change_count").notNull().default(0),
  savedBy: integer("saved_by"),
  savedByName: text("saved_by_name").notNull().default(""),
  savedAt: timestamp("saved_at").notNull().defaultNow(),
  /**
   * İki kişilik gözden geçirme izi: `bekliyor` | `onaylandi` | `reddedildi` |
   * `geri_alindi` (onay geri alındı — canlı DRL önceki onaylı sürüme döner).
   *
   * Dürüst sınır: onay **teknik kapı değildir** — kaydedilen DRL hemen
   * geçerlidir (tek kişilik kurulumda kalite referansı kilitlenmesin).
   * Onay, «başka bir radyolog gördü» kanıtıdır; panoda bekleyen sürüm uyarısı
   * olarak görünür. Kaydeden kendi sürümünü onaylayamaz.
   */
  status: text("status").notNull().default("bekliyor"),
  approvedBy: integer("approved_by"),
  approvedByName: text("approved_by_name").notNull().default(""),
  approvedAt: timestamp("approved_at"),
  /** Red gerekçesi zorunludur (boş gerekçe gözden geçirme kaydı üretmez). */
  rejectReason: text("reject_reason").notNull().default(""),
  rejectedBy: integer("rejected_by"),
  rejectedByName: text("rejected_by_name").notNull().default(""),
  rejectedAt: timestamp("rejected_at"),
  /** Onay geri alma izi: gerekçe zorunlu, kim ve ne zaman. */
  revokeReason: text("revoke_reason").notNull().default(""),
  revokedBy: integer("revoked_by"),
  revokedByName: text("revoked_by_name").notNull().default(""),
  revokedAt: timestamp("revoked_at"),
}, (t) => [
  index("dose_drl_history_org_idx").on(t.org, t.savedAt),
]);

export const doseRecords = pgTable(
  "dose_records",
  {
    id: serial("id").primaryKey(),
    studyUid: text("study_uid").notNull(),
    /** Kurum kodu (tenant); boş = tek kurumlu kurulum. */
    org: text("org").notNull().default(""),
    /** Hasta grubu — çalışma kaydından kopyalanır (yoksa boş); şifreli. */
    patientId: text("patient_id").notNull().default(""),
    totalDlp: real("total_dlp").notNull().default(0),
    meanCtdiVol: real("mean_ctdi_vol").notNull().default(0),
    maxCtdiVol: real("max_ctdi_vol").notNull().default(0),
    eventCount: integer("event_count").notNull().default(0),
    /** pacs | dosya | ornek */
    source: text("source").notNull().default("dosya"),
    /**
     * Kayıt anındaki cihaz/protokol — çalışma satırından **kopyalanır**.
     * Neden kopya: çalışma sonradan silinse/taşınsa da kalite kırılımı kayıtlı
     * dozla tutarlı kalır; ayrıca çalışma yoksa (kayıtsız UID) boş kalır.
     */
    stationName: text("station_name").notNull().default(""),
    protocolName: text("protocol_name").notNull().default(""),
    capturedAt: timestamp("captured_at").notNull().defaultNow(),
    capturedBy: integer("captured_by"),
    capturedByName: text("captured_by_name").notNull().default(""),
  },
  (t) => [uniqueIndex("dose_records_org_study_uq").on(t.org, t.studyUid)]
);

/**
 * Hasta kimlik eşleştirmesi (r-dose): aynı hastanın farklı numaralarla
 * girilmiş çalışmalarını kümülatif dozda **tek toplamda** göstermek için
 * kullanıcının açıkça onayladığı alias → kanonik numara kayıtları.
 *
 * Otomatik eşleştirme yoktur; `studies.patient_id` / `dose_records.patient_id`
 * değişmez, yalnız toplama sırasında aile çözülür (geri alınabilir).
 */
export const patientAliases = pgTable(
  "patient_aliases",
  {
    id: serial("id").primaryKey(),
    /** Kurum kodu (tenant); boş = tek kurumlu kurulum. */
    org: text("org").notNull().default(""),
    alias: text("alias").notNull(),
    canonical: text("canonical").notNull(),
    /** Eşleştirmenin gerekçesi (zorunlu, denetimde metin yerine uzunluğu tutulur). */
    reason: text("reason").notNull().default(""),
    createdBy: integer("created_by"),
    createdByName: text("created_by_name").notNull().default(""),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("patient_aliases_org_alias_uq").on(t.org, t.alias), index("patient_aliases_org_canonical_idx").on(t.org, t.canonical)]
);

export const peerAssignments = pgTable(
  "peer_assignments",
  {
    id: serial("id").primaryKey(),
    reportId: integer("report_id")
      .notNull()
      .references(() => reports.id, { onDelete: "cascade" }),
    /** Atanan hekim; hesap silinirse atama kalır (geçmiş bozulmaz). */
    assignedTo: integer("assigned_to").references(() => users.id, { onDelete: "set null" }),
    assignedToName: text("assigned_to_name").notNull().default(""),
    assignedBy: integer("assigned_by"),
    assignedByName: text("assigned_by_name").notNull().default(""),
    /** Gerekçe/not (ör. "örneklem %5", "şüpheli memede ikinci görüş"). */
    note: text("note").notNull().default(""),
    status: text("status").notNull().default("bekliyor"), // bekliyor | tamamlandi | iptal
    createdAt: timestamp("created_at").notNull().defaultNow(),
    completedAt: timestamp("completed_at"),
    /**
     * Hatırlatma durumu (d-peer): bekleyen atama için kaç kez hatırlatıldığı,
     * son hatırlatmanın zamanı ve **bir kez** yapılan eşik yükseltmesi.
     * Zamanlanmış tarama (`/api/reports/peer-assignments/sweep`) bu alanlarla
     * tekrar gönderimi engeller — kapanış döngüsündeki `reminderCount` deseni.
     */
    reminderCount: integer("reminder_count").notNull().default(0),
    lastReminderAt: timestamp("last_reminder_at"),
    escalatedAt: timestamp("escalated_at"),
  },
  (t) => [
    uniqueIndex("peer_assignments_report_uq").on(t.reportId),
    index("peer_assignments_assignee_idx").on(t.assignedTo, t.status),
  ]
);

/**
 * RADPEER **kalite toplantısı** kaydı (d-peer).
 *
 * Neden: ikinci okuma sonucu ve atama kişi bazlıdır; kurumun kalite
 * toplantısında hangi vakaların tartışıldığı ve hangi kararın çıktığı
 * izlenemiyordu. Gündem `cases` (JSONB) içinde **rapor kimliği + RADPEER puanı
 * + karar + sorumlu/termin** olarak tutulur; hasta adı/numarası yazılmaz.
 * `minutes` kurumun kendi notudur (hasta bilgisi içerebilir) → dışa aktarımda
 * yalnız bilinçli olarak eklenir, kanallara gönderilmez.
 */
export const peerConferences = pgTable(
  "peer_conferences",
  {
    id: serial("id").primaryKey(),
    /** Kurum kodu (çoklu üyelik); boş = atanmamış eski satır. */
    org: text("org").notNull().default(""),
    title: text("title").notNull(),
    /** Toplantı tarihi YYYY-MM-DD (metin: saat dilimi kayması olmasın). */
    heldAt: text("held_at").notNull().default(""),
    chair: text("chair").notNull().default(""),
    participants: jsonb("participants").notNull().default([]),
    minutes: text("minutes").notNull().default(""),
    /** planlandi | yapildi | iptal — terminal durumdan çıkış yok. */
    status: text("status").notNull().default("planlandi"),
    cases: jsonb("cases").notNull().default([]),
    cancelReason: text("cancel_reason").notNull().default(""),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    createdByName: text("created_by_name").notNull().default(""),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [index("peer_conferences_org_idx").on(t.org, t.heldAt)],
);

/** Seri bazlı ölçüm/anotasyon ve anahtar kesitler. keyImages şifreli JSON. */
export const studyState = pgTable(
  "study_state",
  {
    id: serial("id").primaryKey(),
    studyUid: text("study_uid").notNull(),
    seriesKey: text("series_key").notNull(),
    annotations: text("annotations").notNull().default("[]"),
    keyImages: text("key_images").notNull().default(""),
    /**
     * Kurum kodu. Aynı `study_uid` iki kurumda meşru olduğu için anahtar
     * **kurum kapsamlıdır**: `(org, study_uid, series_key)`. Boş = eski/atanmamış.
     */
    org: text("org").notNull().default(""),
    updatedBy: integer("updated_by"),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("study_state_org_uq").on(t.org, t.studyUid, t.seriesKey)]
);

/**
 * Model kayıt defteri (a-modelops): her model sürümü için aşama (aday/aktif/emekli)
 * ve A/B trafik oranı. Aşama değişiklikleri denetim izine yazılır; kayıt defteri
 * yalnız yönetici tarafından değiştirilir.
 */
/**
 * Nodül/lezyon kayıt defteri (a-turn: a-track). Hasta bazlı, kurum kapsamlı.
 * `(org, patientKey, clientId)` benzersizdir; `points` ölçüm zaman serisidir.
 * Eşzamanlı düzenleme `updated_at` ile yakalanır (bayat yazım 409).
 */
export const lesionRegistry = pgTable(
  "lesion_registry",
  {
    id: serial("id").primaryKey(),
    patientKey: text("patient_key").notNull(),
    clientId: text("client_id").notNull(),
    label: text("label").notNull(),
    location: text("location").notNull().default(""),
    kind: text("kind").notNull().default("solid"),
    points: jsonb("points").$type<LesionRecord["points"]>().notNull().default([]),
    org: text("org").notNull().default(""),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    createdByName: text("created_by_name").notNull().default(""),
    updatedBy: integer("updated_by").references(() => users.id, { onDelete: "set null" }),
    updatedByName: text("updated_by_name").notNull().default(""),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("lesion_registry_org_patient_client_uq").on(t.org, t.patientKey, t.clientId),
    index("lesion_registry_org_patient_idx").on(t.org, t.patientKey),
  ],
);

/**
 * Bağımsız triyaj karar kayıtları (a-triage).
 *
 * Bir çalışmanın triyaj grubuna varıldığında o anki eşikler, skor, grup
 * ve neden metni birlikte beklenir. Eşikler değişse bile geçmiş kayıt
 * değişmez — geçmiş oranlar yeniden etiketlenmez. `(org, study_id)`
 * tektir; aynı çalışma için yeniden kayıt eklenmez (yenisi eklenir,
 * eskisine dokunulmaz).
 */
export const triageDecisions = pgTable(
  "triage_decisions",
  {
    id: serial("id").primaryKey(),
    studyId: integer("study_id").notNull(),
    studyUid: text("study_uid").notNull().default(""),
    patientId: text("patient_id").notNull().default(""),
    score: real("score").notNull().default(0),
    engine: text("engine").notNull().default(""),
    thresholdsKritik: real("thresholds_kritik").notNull().default(0),
    thresholdsYuksek: real("thresholds_yuksek").notNull().default(0),
    group: text("group").notNull().default(""),
    reason: text("reason").notNull().default(""),
    modelVersion: text("model_version").notNull().default(""),
    org: text("org").notNull().default(""),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    createdByName: text("created_by_name").notNull().default(""),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("triage_decisions_org_study_uq").on(t.org, t.studyId),
    index("triage_decisions_org_idx").on(t.org),
  ],
);

export const aiModelRegistry = pgTable(
  "ai_model_registry",
  {
    id: serial("id").primaryKey(),
    /** Kurum kopyası bağı: "" = platform geneli kayıt (herkes görür); dolu = yalnız o kurumun kopyası (platformu gölgeler). */
    org: text("org").notNull().default(""),
    name: text("name").notNull(),
    version: text("version").notNull(),
    modality: text("modality").notNull().default(""),
    task: text("task").notNull().default(""),
    /** aday | aktif | emekli */
    stage: text("stage").notNull().default("aday"),
    /** A/B trafik payı (0–100) */
    trafficPercent: real("traffic_percent").notNull().default(0),
    fingerprint: text("fingerprint").notNull().default(""),
    notes: text("notes").notNull().default(""),
    createdBy: integer("created_by"),
    updatedBy: integer("updated_by"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("ai_model_registry_org_uq").on(t.org, t.name, t.version),
    index("ai_model_registry_task_idx").on(t.task, t.stage),
  ]
);

/**
 * Çıkarım başına **hizmet veren model** kaydı (a-modelops).
 *
 * Atama deterministik tohumla (çalışma UID'si) yapılır; bu tablo hangi sürümün
 * hangi çalışmaya hizmet verdiğini tutar. Kanarya değerlendirmesi bu satırları
 * rapor sonucuyla eşleştirir. Kişi verisi yoktur (UID + model kimliği).
 * Tablo çalışma anında `CREATE TABLE IF NOT EXISTS` ile de hazırlanır
 * (`src/lib/server/modelServingRepo.ts`).
 */
export const aiModelRuns = pgTable(
  "ai_model_runs",
  {
    id: serial("id").primaryKey(),
    /** Atamayı isteyen kullanıcının etkin kurumu; "" = eski/platform koşuları. */
    org: text("org").notNull().default(""),
    studyUid: text("study_uid").notNull().default(""),
    task: text("task").notNull().default(""),
    modelName: text("model_name").notNull(),
    modelVersion: text("model_version").notNull(),
    bucket: integer("bucket").notNull().default(0),
    engine: text("engine").notNull().default(""),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("ai_model_runs_task_idx").on(t.task, t.modelName, t.modelVersion),
    index("ai_model_runs_study_idx").on(t.studyUid, t.createdAt),
  ]
);

/**
 * Model değerlendirme geçmişi (t-validation) — sürüm bazlı eşik izleme.
 *
 * `ai_model_registry` yalnız **son** `[EVAL …]` satırını notta tutar; zaman içindeki
 * düşüş görünmez. Bu tablo her değerlendirmenin metriklerini saklar; kimlik/hasta
 * verisi yoktur (model adı, sürüm, metrikler, n, zaman, yapan).
 * Tablo çalışma anında `CREATE TABLE IF NOT EXISTS` ile de hazırlanır
 * (`src/lib/server/modelEvalRepo.ts`) — DDL yetkisi yoksa migration işidir.
 */
export const aiModelEvals = pgTable(
  "ai_model_evals",
  {
    id: serial("id").primaryKey(),
    modelName: text("model_name").notNull(),
    modelVersion: text("model_version").notNull(),
    /** Örneklem büyüklüğü. */
    n: integer("n").notNull().default(0),
    /** Metrikler (JSON): auc, sensitivity, specificity, ece, brier. */
    metrics: text("metrics").notNull().default("{}"),
    /**
     * Tabaka dökümü (JSON, a-modelops): grubun anahtarı + n/pozitif/negatif +
     * @0,5 duyarlılık/özgüllük + reliable. Vaka karışımı standardizasyonunun
     * girdisidir; eski kayıtlarda `""` (yok). Çağıran etiketi — PHI değildir.
     */
    strata: text("strata").notNull().default(""),
    /** Değerlendirmeyi yapan (görünen ad); kişi kimliği değil. */
    byName: text("by_name").notNull().default(""),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("ai_model_evals_model_idx").on(t.modelName, t.modelVersion, t.createdAt)],
);

/**
 * Ölçüm geçmişi (c-measure-history): hasta + tarih + lezyon başına tek ölçüm.
 * Nodül takibi panelinin tarayıcı kaydına ek olarak sunucuda kalıcı ve paylaşımlı
 * geçmiş tutulur; aynı üçlü yeniden gönderilirse satır güncellenir.
 *
 * `org` (t-privacy): satırın kurumu. Önceden yalnız hasta numarasıyla bağlıydı;
 * bu yüzden bir kurumun kullanıcısı, hasta numarasını bilerek **başka kurumun**
 * hasta adını ve lezyon ölçümlerini okuyabiliyor (ve yeni yazımda eziyor) idi.
 * Tekillik artık `(org, patient_id, study_date, label)`; org boş satırlar
 * (`includeUnassigned`) geçiş döneminde görünür kalır.
 */
export const measurementHistory = pgTable(
  "measurement_history",
  {
    id: serial("id").primaryKey(),
    patientId: text("patient_id").notNull(),
    patientName: text("patient_name").notNull().default(""),
    /** Satırın kurumu; izolasyon kapalıyken boş (geçiş dönemi satırları). */
    org: text("org").notNull().default(""),
    studyDate: text("study_date").notNull(),
    label: text("label").notNull(),
    anatomy: text("anatomy").notNull().default(""),
    kind: text("kind").notNull().default(""),
    longMm: real("long_mm").notNull(),
    hu: real("hu"),
    suv: real("suv"),
    createdBy: integer("created_by"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    /** Tekillik **kurum içinde**: aynı hasta no iki kurumda meşru olarak bulunur. */
    uniqueIndex("measurement_history_org_uq").on(t.org, t.patientId, t.studyDate, t.label),
    index("measurement_history_org_patient_idx").on(t.org, t.patientId, t.studyDate),
  ]
);

export const storedFiles = pgTable("stored_files", {
  id: serial("id").primaryKey(),
  studyId: integer("study_id")
    .notNull()
    .references(() => studies.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  size: integer("size").notNull(),
  path: text("path").notNull(),
  sha256: text("sha256").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

/**
 * Kritik bulgu bildirimi (D1) ve takip önerisi görevi (D2) tek tabloda.
 *
 * `kind` ile ayrılır; mevcut satırlar kind=NULL bırakılır ve geriye dönük olarak
 * kural tabanlı “bulgu bildirimi” sayılır. Yeni sütunların tamamı opsiyoneldir, yani
 * eski veri bozulmadan şema uygulanabilir.
 */
/**
 * HBYS/RIS'ten çekilen sonuçlar (d-followup): HL7 ORU^R01 + FHIR
 * DiagnosticReport köprüleri `/api/his/results` üzerinden kuyruğa yazar;
 * uç sonuçları açık takip görevlerine eşler ve kapatır. Metin şifreli tutulur.
 */
export const hisResults = pgTable("his_results", {
  id: serial("id").primaryKey(),
  batchId: text("batch_id").notNull(),
  source: text("source").notNull().default("hl7"), // hl7 | fhir
  patientId: text("patient_id").notNull().default(""),
  accessionNumber: text("accession_number").notNull(),
  modality: text("modality").notNull().default(""),
  bodyPart: text("body_part").notNull().default(""),
  description: text("description").notNull().default(""),
  textCipher: text("text_cipher").notNull(), // AES-256-GCM şifreli sonuç metni
  atText: text("at_text").notNull().default(""),
  studyUid: text("study_uid").notNull().default(""),
  fhirSource: text("fhir_source").notNull().default(""),
  status: text("status").notNull().default("pending"), // pending | matched | unmatched | closed
  matchedTaskId: integer("matched_task_id").notNull().default(0),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [index("his_results_batch_idx").on(t.batchId, t.status)]);

export const notifications = pgTable("notifications", {
  id: serial("id").primaryKey(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  kind: text("kind"), // null | finding | followup
  severity: text("severity").notNull(),
  studyUid: text("study_uid").notNull().default(""),
  message: text("message").notNull(),
  ackBy: integer("ack_by"),
  ackByName: text("ack_by_name").notNull().default(""),
  ackAt: timestamp("ack_at"),
  /** Kapanış döngüsü: bildirimin iletildiği kişi/kanal ve kanıt zamanı. */
  relayedTo: text("relayed_to").notNull().default(""),
  relayedAt: timestamp("relayed_at"),
  escalated: boolean("escalated").notNull().default(false),
  escalatedAt: timestamp("escalated_at"),
  /**
   * Kapanış döngüsü — otomatik hatırlatma (d-close-loop).
   * `lastReminderAt`: son hatırlatmacının (zil/masaüstü bildirimi) gönderildiği
   * an; tekrar üretim `REMIND_EVERY_MIN` ile sınırlanır.
   * `reminderCount`: kaç kez hatırlatıldığı (denetim/istatistik).
   */
  lastReminderAt: timestamp("last_reminder_at"),
  reminderCount: integer("reminder_count").notNull().default(0),
  /**
   * Eskalasyon hedefi: yalnız 'eskalasyon:rol[:kişi]' metni değil, ayrıştırılmış
   * alanlar da tutulur (raporlama ve "kim, ne zaman" kanıtı için).
   */
  escalationRole: text("escalation_role").notNull().default(""),
  escalationContact: text("escalation_contact").notNull().default(""),
  /** Takip önerisi alanları (D2). */
  modality: text("modality").notNull().default(""),
  bodyRegion: text("body_region").notNull().default(""),
  recommendedIntervalDays: integer("recommended_interval_days"),
  dueDate: text("due_date").notNull().default(""),
  status: text("status").notNull().default("acik"), // acik | tamamlandi | iptal
  completedAt: timestamp("completed_at"),
  reportId: integer("report_id"),
  /**
   * Takip görevi kapanış kanıtı (d-followup): sonucun hasta kaydına işlendiği
   * doğrulaması kim/ne zaman yaptı. "Görev kapandı" tek başına yeterli değildir;
   * klinik kapanış döngüsünde sonucun görüldüğü kanıtı aranır.
   */
  outcomeText: text("outcome_text").notNull().default(""),
  confirmedBy: integer("confirmed_by"),
  confirmedByName: text("confirmed_by_name").notNull().default(""),
  confirmedAt: timestamp("confirmed_at"),
});

/**
 * Rapor şablonu. `indication` (endikasyon/klinik soru) ve `protocol` (önerilen sekans/
 * görüntüleme düzeni) alanları şablon kütüphanesinin bölge+endikasyon ekseninde
 * gruplanmasını sağlar; eski satırlar boş dize alır.
 */
export const reportTemplates = pgTable("report_templates", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  modality: text("modality").notNull().default(""),
  bodyPart: text("body_part").notNull().default(""),
  indication: text("indication").notNull().default(""),
  protocol: text("protocol").notNull().default(""),
  technique: text("technique").notNull().default(""),
  findings: text("findings").notNull().default(""),
  impression: text("impression").notNull().default(""),
  recommendation: text("recommendation").notNull().default(""),
  createdBy: integer("created_by"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

/**
 * Kullanıcı tercihleri (F3). `prefs` JSONB, yalniz beyaz-listeli alanlar
 * (`src/lib/prefs.ts`) kabul edilir; eski kayitlar bos nesne alir.
 */
export const userPreferences = pgTable("user_preferences", {
  userId: integer("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  prefs: jsonb("prefs").notNull().default({}),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

/**
 * Kurum düzeyinde tercih politikaları (f-prefs). Bugün `shortcuts` anahtarı
 * kullanılır: yönetici etkin kurumun **varsayılan** kısayol haritasını tanımlar.
 * Kullanıcının kendi kaydı politikayı ezer (kilit değil, varsayılan).
 */
export const orgPreferencePolicies = pgTable(
  "org_preference_policies",
  {
    id: serial("id").primaryKey(),
    /** Etkin kurum kodu; boş = kurum atanmamış hesaplar. */
    org: text("org").notNull().default(""),
    /** Politika anahtarı (şimdilik yalnız "shortcuts"). */
    key: text("key").notNull(),
    value: jsonb("value").notNull().default({}),
    updatedBy: integer("updated_by").notNull().default(0),
    updatedByName: text("updated_by_name").notNull().default(""),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("org_pref_policy_org_key_uq").on(t.org, t.key)],
);

export const appSettings = pgTable("app_settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull().default(""),
});

/**
 * Denetim → SIEM teslimat kuyruğu (w-audit). Her CEF olayı buraya yazılır,
 * toplayıcı erişilemezse satır kuyrukta kalır ve yeniden denenir; denetim
 * kaydının kendisi hiçbir zaman değiştirilmez.
 */
export const auditDelivery = pgTable(
  "audit_delivery",
  {
    id: serial("id").primaryKey(),
    auditId: integer("audit_id"),
    /** CEF satırı (toplayıcı/JSON olarak aynen gönderilir). */
    payload: text("payload").notNull(),
    status: text("status").notNull().default("bekliyor"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error").notNull().default(""),
    lastAttemptAt: timestamp("last_attempt_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("audit_delivery_status_idx").on(t.status)],
);

/**
 * SEG/RTSTRUCT STOW yeniden deneme kuyruğu (A0.3, seg-stow-return).
 * PACS gönderilemediğinde (ağ/5xx/zaman aşımı) nesne silinmesin diye burada
 * birikir; başarıyla PACS'a yazılana ya da kullanıcı vazgeçene kadar durur.
 * `payloadCipher` DICOM baytlarının AES-256-GCM şifreli base64'üdür (hasta
 * kimliği içerir — DB düz metnine asla yazılmaz). PACS content-reddi
 * (0008,1198) kuyruğa alınmaz (retry çözüm değildir).
 */
export const stowQueue = pgTable(
  "stow_queue",
  {
    id: serial("id").primaryKey(),
    kind: text("kind").notNull(), // seg | rtstruct
    studyUid: text("study_uid").notNull(),
    fileName: text("file_name").notNull().default(""),
    /** AES-256-GCM şifreli DICOM baytları (base64) — crypto.encryptText çıktısı. */
    payloadCipher: text("payload_cipher").notNull(),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error").notNull().default(""),
    lastAttemptAt: timestamp("last_attempt_at"),
    /** Kuyruğu oluşturan kullanıcı (yetkilendirme kapsamı + denetim). */
    owner: text("owner").notNull().default(""),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("stow_queue_owner_idx").on(t.owner, t.createdAt)],
);

/**
 * Toplu/arka plan içe aktarma kuyruğu (f-batch).
 * Klasör/seri toplu içe aktarmada ögeleri arka planda sıraya alır: baytlar
 * (`payloadCipher`) şifreli, meta veri (isim/boyut/sha/studyUid/modality)
 * düz; ilerleme ve hata raporu durumlar üzerinden hesaplanır. `batchId`
 * bir kuyruk turunu bağlar.
 */
export const batchImportQueue = pgTable(
  "batch_import_queue",
  {
    id: serial("id").primaryKey(),
    batchId: text("batch_id").notNull(),
    name: text("name").notNull(),
    size: integer("size").notNull(),
    sha256: text("sha256").notNull().default(""),
    studyUid: text("study_uid").notNull().default(""),
    modality: text("modality").notNull().default(""),
    status: text("status").notNull().default("pending"), // pending | processing | done | failed
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error").notNull().default(""),
    /** Şifreli dosya baytları (base64) — crypto.encryptText çıktısı; listelemede dönmez. */
    payloadCipher: text("payload_cipher"),
    owner: text("owner").notNull().default(""),
    /** Çoklu worker kilidi: ögeyi işleyen worker ve kilidin bitişi. */
    claimedBy: text("claimed_by").notNull().default(""),
    leaseUntil: timestamp("lease_until"),
    lastAttemptAt: timestamp("last_attempt_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("batch_queue_batch_idx").on(t.batchId, t.status)],
);

/**
 * C-STORE (DIMSE) kuyruğu (e-stow). STOW-RS (DICOMweb) yanında DIMSE C-STORE
 * gönderimleri kuyrukta sıralanır: payload baytları şifreli, meta veri düz;
 * DIMSE durum kodları (status_code) köprüden gelir ve yeniden deneme politikası
 * bu kodalara göre uygulanır.
 */
export const cstoreQueue = pgTable(
  "cstore_queue",
  {
    id: serial("id").primaryKey(),
    batchId: text("batch_id").notNull(),
    aet: text("aet").notNull().default(""),
    name: text("name").notNull(),
    sopClass: text("sop_class").notNull().default(""),
    sopUid: text("sop_uid").notNull().default(""),
    studyUid: text("study_uid").notNull(),
    seriesUid: text("series_uid").notNull().default(""),
    size: integer("size").notNull().default(0),
    sha256: text("sha256").notNull().default(""),
    /** Şifreli DICOM baytları (base64) — crypto.encryptText çıktısı; listelemede dönmez. */
    payloadCipher: text("payload_cipher"),
    status: text("status").notNull().default("pending"), // pending | processing | done | failed
    statusCode: integer("status_code").notNull().default(0),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error").notNull().default(""),
    owner: text("owner").notNull().default(""),
    lastAttemptAt: timestamp("last_attempt_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("cstore_queue_batch_idx").on(t.batchId, t.status)],
);

/**
 * PACS geri çekme (DIMSE C-FIND/C-MOVE) işleri — w-pacs.
 *
 * Node içinde DIMSE yığını yoktur; köprü süreci (`scripts/dimse-bridge.ts`)
 * gerçeği dcm4che `findscu`/`movescu` ile konuşur. Kuyruk yalnız **meta veri**
 * tutar (çalışma UID listesi, hedef AET, sayaçlar); hasta kimliği ve görüntü
 * baytı saklanmaz. Sayaçlar PACS'in alt işlem yanıtlarından gelir.
 */
export const pacsRetrievalJobs = pgTable(
  "pacs_retrieval_jobs",
  {
    id: serial("id").primaryKey(),
    batchId: text("batch_id").notNull(),
    destinationAet: text("destination_aet").notNull(),
    /** C-FIND anahtarlarının okunur özeti (hasta kimliği içermez). */
    queryText: text("query_text").notNull().default(""),
    level: text("level").notNull().default("STUDY"),
    /** Taşınacak çalışma UID'leri (JSON dizi metni). */
    studyUids: text("study_uids").notNull().default("[]"),
    total: integer("total").notNull().default(0),
    completed: integer("completed").notNull().default(0),
    failed: integer("failed").notNull().default(0),
    warning: integer("warning").notNull().default(0),
    remaining: integer("remaining").notNull().default(0),
    status: text("status").notNull().default("queued"), // queued | running | retrieved | partial | failed | cancelled
    statusCode: integer("status_code").notNull().default(0),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error").notNull().default(""),
    owner: text("owner").notNull().default(""),
    lastAttemptAt: timestamp("last_attempt_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("pacs_retrieval_batch_idx").on(t.batchId, t.status)],
);

/**
 * Ekip çalışma etiketleri (h-label) — **append-only** olay tablosu.
 *
 * Satır silinmez: ekleme/kaldırma yeni olaydır. Görünen etiket kümesi ve sürüm
 * `src/lib/studyLabels.ts::foldStudyLabelEvents` ile türetilir. `seq` çalışma
 * başına 1'den başlar; eşzamanlı yazım çalışma satırı kilitlenerek serileştirilir
 * ve `(study_id, seq)` benzersizliği yarışı veritabanında da keser.
 */
export const studyLabelEvents = pgTable(
  "study_label_events",
  {
    id: serial("id").primaryKey(),
    studyId: integer("study_id")
      .notNull()
      .references(() => studies.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    labelId: text("label_id").notNull(),
    action: text("action").notNull(), // ekle | kaldir
    authorId: integer("author_id").references(() => users.id, { onDelete: "set null" }),
    authorName: text("author_name").notNull().default(""),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("study_label_events_study_seq_uq").on(t.studyId, t.seq),
    index("study_label_events_study_idx").on(t.studyId),
  ],
);

/**
 * Kuruma özel etiket sözlüğü (h-label kalanı).
 *
 * Yerleşik etiketler kodda sabittir (`src/lib/studyLabels.ts`); kurumun kendi
 * etiketleri burada tutulur. **Silme yoktur**: satır `retired = true` ile
 * emekliye ayrılır — böylece geçmiş olayların kimlikleri tanımsız kalmaz ve
 * eski kayıtlar görünür olmaya devam eder. `(org, label_id)` benzersizdir;
 * kimlik Türkçe metinden slug olarak üretilir ve yerleşik kimliklerle çakışamaz.
 */
export const studyLabelVocabulary = pgTable(
  "study_label_vocabulary",
  {
    id: serial("id").primaryKey(),
    /** Kurum kodu; boş = kurum atanmamış (tek kurumlu) kurulum. */
    org: text("org").notNull().default(""),
    labelId: text("label_id").notNull(),
    label: text("label").notNull(),
    /** Arayüz rengi (klinik anlam taşımaz). */
    tone: text("tone").notNull().default("slate"),
    retired: boolean("retired").notNull().default(false),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    createdByName: text("created_by_name").notNull().default(""),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("study_label_vocabulary_org_label_uq").on(t.org, t.labelId),
    index("study_label_vocabulary_org_idx").on(t.org),
  ],
);

/**
 * Kohort tanımları (h-cohort): kaydedilmiş süzgeç. Hasta kimliği taşımaz;
 * tanım JSON'dur, dışa aktarım de-identified manifest üretir.
 * `org` kurum izolasyonu içindir; izolasyon kapalıyken boş dizedir.
 */
export const cohorts = pgTable(
  "cohorts",
  {
    id: serial("id").primaryKey(),
    name: text("name").notNull(),
    definition: jsonb("definition").$type<CohortDefinition>().notNull(),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    createdByName: text("created_by_name").notNull().default(""),
    org: text("org").notNull().default(""),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("cohorts_org_name_uq").on(t.org, t.name),
    index("cohorts_org_idx").on(t.org),
  ],
);

/**
 * Zamanlanmış kohort dışa aktarım kayıtları (h-cohort): nesne şifreli depoda
 * tutulur; burada yalnız meta + SHA-256 özeti. Kohort silinirse kayıtlar da
 * düşer (cascade). Nesnenin kendisi yetkiyle indirilir (rota denetimli).
 */
export const cohortExports = pgTable(
  "cohort_exports",
  {
    id: serial("id").primaryKey(),
    cohortId: integer("cohort_id").notNull().references(() => cohorts.id, { onDelete: "cascade" }),
    org: text("org").notNull().default(""),
    format: text("format").notNull(), // csv | json
    fileName: text("file_name").notNull(),
    objectKey: text("object_key").notNull(),
    size: integer("size").notNull(),
    sha256: text("sha256").notNull(),
    rowCount: integer("row_count").notNull(),
    truncated: boolean("truncated").notNull().default(false),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("cohort_exports_cohort_idx").on(t.cohortId, t.createdAt),
  ],
);

/**
 * Model değişikliği onay talepleri (a-modelops — dört göz).
 * Kayıt defteri platform genelidir; talep satırı etkin kurumu taşır ki kurum
 * kendi onay kuyruğunu görsün (tek kurum kurulumunda `org` boştur).
 */
export const modelChangeRequests = pgTable(
  "model_change_requests",
  {
    id: serial("id").primaryKey(),
    org: text("org").notNull().default(""),
    name: text("name").notNull(),
    version: text("version").notNull(),
    task: text("task").notNull().default(""),
    fromStage: text("from_stage").notNull().default("aday"),
    toStage: text("to_stage").notNull(),
    fromTraffic: real("from_traffic").notNull().default(0),
    toTraffic: real("to_traffic").notNull().default(0),
    reason: text("reason").notNull().default(""),
    /** bekliyor | onaylandi | reddedildi | uygulandi (süre sonu okuma anında hesaplanır) */
    status: text("status").notNull().default("bekliyor"),
    requestedBy: integer("requested_by"),
    requestedByName: text("requested_by_name").notNull().default(""),
    /** Kurum kalite dosyası belge referansı; "" = alan öncesi eski talep */
    qualityRef: text("quality_ref").notNull().default(""),
    approvals: jsonb("approvals")
      .$type<{ byId: number; byName: string; at: string; decision: "onay" | "ret"; note: string }[]>()
      .notNull()
      .default([]),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    expiresAt: timestamp("expires_at").notNull(),
    decidedAt: timestamp("decided_at"),
    appliedAt: timestamp("applied_at"),
  },
  (t) => [
    index("model_change_requests_status_idx").on(t.org, t.status, t.createdAt),
    index("model_change_requests_model_idx").on(t.name, t.version),
  ],
);

/**
 * Birleştirilmiş (emekli) hasta kimlikleri — HL7 ADT A40/A41.
 *
 * Neden şemada: tablo önce yalnız çalışma anında açılıyordu. `drizzle-kit push
 * --force` şemada olmayan tabloyu **verisiyle düşürdüğü** için her dağıtım
 * birleştirme geçmişini siliyordu; DDL yapamayan uygulama rolünde ise tablo hiç
 * açılamıyordu. Aynı nedenle `push_subscriptions` de buradadır.
 */
export const legacyPatientIds = pgTable("legacy_patient_ids", {
  id: serial("id").primaryKey(),
  oldId: text("old_id").notNull(),
  newId: text("new_id").notNull(),
  event: text("event").notNull().default("A40"),
  org: text("org").notNull().default(""),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

/**
 * Web Push cihaz abonelikleri (a-notify). `endpoint`/`p256dh`/`auth` **şifreli**
 * saklanır (uç adresi taşıyıcı sırdır); `tag` uç özetinin 12 hex kısaltmasıdır.
 */
export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id").notNull(),
    username: text("username").notNull().default(""),
    org: text("org").notNull().default(""),
    tag: text("tag").notNull(),
    endpointEnc: text("endpoint_enc").notNull(),
    p256dhEnc: text("p256dh_enc").notNull(),
    authEnc: text("auth_enc").notNull(),
    label: text("label").notNull().default(""),
    keyFp: text("key_fp").notNull().default(""),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    lastOkAt: timestamp("last_ok_at"),
    failCount: integer("fail_count").notNull().default(0),
    deadAt: timestamp("dead_at"),
  },
  (t) => [
    uniqueIndex("push_subscriptions_tag_idx").on(t.tag),
    index("push_subscriptions_user_idx").on(t.userId),
  ],
);

export type Study = typeof studies.$inferSelect;
export type Report = typeof reports.$inferSelect;
