/**
 * Rol → izin matrisi (f-kimlik-rbac) — **tek kaynak**.
 *
 * Neden: uçlar bugüne dek `authorize(req, ["radyolog", "yonetici"])` gibi
 * dağınık rol listeleriyle korunuyordu; yeni bir uç eklendiğinde ya da rol
 * listesi kopyalanırken yanlış genişlik sessizce kalabiliyordu. Bu dosya
 * "hangi rol ne yapabilir" sorusunu tek yerde tanımlar; `tests/rbac.test.ts`
 * uç dosyalarındaki `authorize(...)` çağrılarını bu matrise göre denetler.
 *
 * Sınır: bu modül **karar** üretir, oturum açmaz. Kimlik doğrulama ve oturum
 * iptali `src/lib/server/auth.ts` + `sessionStore.ts` tarafındadır.
 */
import type { Role } from "./types";

export const ROLES = ["yonetici", "radyolog", "teknisyen", "arator"] as const;

export type Permission =
  // Çalışma / görüntü
  | "study.read"
  | "study.write"
  | "study.assign"
  | "study.delete"
  // Rapor
  | "report.read"
  | "report.write"
  | "report.sign"
  | "report.share"
  | "report.export"
  // Klinik yardımcılar
  | "ai.run"
  | "measurement.write"
  // İş listesi / PACS
  | "worklist.read"
  | "worklist.write"
  | "pacs.retrieve"
  | "pacs.send"
  // Yönetim
  | "admin.users"
  | "admin.settings"
  | "admin.audit"
  | "admin.privacy"
  | "admin.quality"
  | "admin.pacs"
  | "admin.integrations"
  | "admin.backup";

export const ALL_PERMISSIONS: readonly Permission[] = [
  "study.read", "study.write", "study.assign", "study.delete",
  "report.read", "report.write", "report.sign", "report.share", "report.export",
  "ai.run", "measurement.write",
  "worklist.read", "worklist.write", "pacs.retrieve", "pacs.send",
  "admin.users", "admin.settings", "admin.audit", "admin.privacy",
  "admin.quality", "admin.pacs", "admin.integrations", "admin.backup",
];

/**
 * Rol → izinler. Kural: **teknisyen klinik kayda yazmaz ve imzalamaz**;
 * radyolog yönetim izinlerine sahip değildir; yönetici tümüne sahiptir.
 * **`arator` (araştırmacı/okuyucu) salt okunurdur:** yalnız `study.read` +
 * `report.read`. Ölçüm/iş listesi/PACS/yönetim izni yoktur ve satır düzeyinde
 * yalnız **kendisine atanmış** çalışmayı görür.
 */
export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  yonetici: ALL_PERMISSIONS,
  radyolog: [
    "study.read", "study.write", "study.assign",
    "report.read", "report.write", "report.sign", "report.share", "report.export",
    "ai.run", "measurement.write",
    "worklist.read", "worklist.write", "pacs.retrieve", "pacs.send",
  ],
  teknisyen: [
    "study.read", "study.write",
    "measurement.write",
    "worklist.read", "worklist.write", "pacs.retrieve", "pacs.send",
  ],
  arator: ["study.read", "report.read"],
};

/**
 * Yazma izni olmayan roller. `server/auth.ts` bu rolleri, rol listesi
 * belirtilmemiş **yazma** uçlarında reddeder (merkezî salt-okunur kapısı).
 */
export const READ_ONLY_ROLES: readonly Role[] = ROLES.filter((r) => !ROLE_PERMISSIONS[r].includes("study.write"));

export const ROLE_LABEL: Record<Role, string> = {
  yonetici: "Yönetici",
  radyolog: "Radyolog",
  teknisyen: "Teknisyen",
  arator: "Araştırmacı (salt okunur)",
};

/** Bilinmeyen/bozuk rol değeri (DB'den ya da IdP iddiasından) rol sayılmaz. */
export function isRole(v: unknown): v is Role {
  return typeof v === "string" && (ROLES as readonly string[]).includes(v);
}

/** Tanınmayan rol → boş izin kümesi (kapalı varsayılan). */
export function permissionsFor(role: string | null | undefined): readonly Permission[] {
  return isRole(role) ? ROLE_PERMISSIONS[role] : [];
}

export function can(role: string | null | undefined, permission: Permission): boolean {
  return permissionsFor(role).includes(permission);
}

export function canAll(role: string | null | undefined, permissions: readonly Permission[]): boolean {
  return permissions.every((p) => can(role, p));
}

/** Bir izne sahip roller (uç koruması ve testler için). */
export function rolesWith(permission: Permission): Role[] {
  return ROLES.filter((r) => ROLE_PERMISSIONS[r].includes(permission));
}

/** Yönetim izinlerinin tamamı (panel/uç kapısı). */
export const ADMIN_ONLY_PERMISSIONS: readonly Permission[] = ALL_PERMISSIONS.filter((p) => p.startsWith("admin."));

/* ── Uç politikası ────────────────────────────────────────────────────────
 * Denetim testi bu tabloları kullanır. Yeni bir uç eklenirse ya kimlik
 * doğrulaması taşımalı ya da aşağıdaki belgelenmiş listelerden birine girmeli.
 */

/** Bu öneklerdeki uçlar **yalnız** `["yonetici"]` ile korunabilir. */
export const ADMIN_ONLY_PREFIXES: readonly { prefix: string; note: string }[] = [
  { prefix: "/api/admin", note: "yönetim işlemleri" },
  { prefix: "/api/users", note: "hesap/rol yönetimi" },
  { prefix: "/api/settings", note: "kurum ayarları" },
  { prefix: "/api/integrations", note: "entegrasyon sağlayıcıları ve anahtarları" },
  { prefix: "/api/security", note: "güvenlik görünümü" },
  { prefix: "/api/privacy", note: "veri sahibi başvuruları (KVKK)" },
];

/**
 * Yönetim önekindeki **bilinçli istisnalar**: başvuru sahibi personel kendi
 * kaydını görebilir/oluşturabilir; karar uçları yine yalnız yöneticide.
 */
export const ADMIN_ONLY_EXCEPTIONS: readonly { path: string; roles: readonly Role[]; note: string }[] = [
  { path: "/api/privacy/erasure", roles: ["radyolog", "yonetici"], note: "personel kendi KVKK başvurusunu açar/görür; karar ve tarama yalnız yöneticide" },
];

/** Teknisyen rolünün görünmesine izin verilen uçlar (iş listesi/çekim). */
export const TECH_ALLOWED_ROUTES: readonly { path: string; note: string }[] = [
  { path: "/api/his/mwl", note: "modalite iş listesi: teknisyen sorgular/aktarır, rapor yazamaz" },
  {
    path: "/api/dose/records",
    note:
      "doz kaydı: teknisyen çekim sonrası doz özetini kaydedebilir ve hastanın toplamını görür; rapor/ hasta metni yazmaz (yanıt yalnız UID + sayı)",
  },
];

/** Oturum gerektirmeyen, gerekçesi belgelenmiş uçlar. */
export const PUBLIC_ROUTES: readonly { path: string; note: string }[] = [
  { path: "/api/auth/login", note: "giriş" },
  { path: "/api/auth/logout", note: "çıkış (oturum yoksa da 200)" },
  { path: "/api/auth/setup", note: "ilk kurulum; yalnız kullanıcı yokken çalışır" },
  { path: "/api/auth/oidc/start", note: "SSO başlatma (state/PKCE çerezde)" },
  { path: "/api/auth/oidc/callback", note: "SSO dönüşü (ID token doğrulanır)" },
  { path: "/api/auth/saml/start", note: "SAML başlatma (AuthnRequest + imzalı durum çerezi)" },
  { path: "/api/auth/saml/callback", note: "SAML dönüşü (imza/koşul/replay doğrulanır; kod genel)" },
  { path: "/api/auth/saml/metadata", note: "SP meta verisi (yalnız entityID + ACS; PHI yok)" },
  { path: "/api/auth/password-reset/request", note: "kendi kendine sıfırlama talebi (numaralandırma korumalı)" },
  { path: "/api/auth/password-reset/check", note: "jeton geçerlilik kontrolü" },
  { path: "/api/auth/password-reset/confirm", note: "jetonla parola belirleme" },
  { path: "/api/health", note: "sağlık özeti (PHI yok)" },
  { path: "/api/health/live", note: "canlılık (PHI yok)" },
  { path: "/api/health/ready", note: "hazırlık (PHI yok)" },
  { path: "/api/csp-report", note: "tarayıcı CSP ihlal raporu" },
  { path: "/api/share/[token]", note: "paylaşım bağlantısı: jeton + süre + erişim kodu" },
  { path: "/api/share/[token]/image/[n]", note: "paylaşım görüntüsü: aynı jeton kapısı" },
  { path: "/api/shares/[token]/unlock", note: "erişim kodu doğrulama (jetonlu)" },
  {
    path: "/api/notifications/push/public-key",
    note: "VAPID açık anahtarı (sır değil, PHI yok); abonelik öncesi tarayıcı ister",
  },
];

/** Makine→makine uçlar: API anahtarı / cron jetonu ile korunur. */
export const MACHINE_ROUTES: readonly { path: string; auth: string; note: string }[] = [
  { path: "/api/dicomweb/studies", auth: "INGEST_API_KEY", note: "DICOMweb STOW-RS alımı" },
  { path: "/api/metrics", auth: "METRICS_TOKEN (tanımlıysa)", note: "Prometheus sayımları (PHI yok)" },
  { path: "/api/audit/archive/sweep", auth: "CRON_SECRET", note: "zamanlanmış denetim arşivi" },
  { path: "/api/his/orders", auth: "HIS_API_KEY", note: "HBYS istem alımı" },
  { path: "/api/his/adt", auth: "HIS_API_KEY", note: "ADT akışı" },
  { path: "/api/his/fhir", auth: "HIS_API_KEY", note: "FHIR kaynak alımı" },
  { path: "/api/his/mpps", auth: "HIS_API_KEY", note: "MPPS durum güncellemesi" },
  { path: "/api/his/results", auth: "HIS_API_KEY", note: "sonuç çekimi" },
  { path: "/api/his/oru", auth: "HIS_API_KEY", note: "ORU^R01 sonuç gönderimi (HL7_OUTBOUND_HOST tanımlıysa MLLP)" },
  { path: "/api/his/fhir/report", auth: "HIS_API_KEY", note: "FHIR DiagnosticReport gönderimi (kök tanımlıysa POST)" },
  {
    path: "/api/his/results/sweep",
    auth: "CRON_SECRET (ya da radyolog/yönetici oturumu)",
    note: "zamanlanmış FHIR sonuç çekimi (vade kontrolü + tur kaydı); FHIR kimliği ortamda",
  },
  {
    path: "/api/his/mwl/sweep",
    auth: "CRON_SECRET (ya da radyolog/yönetici oturumu)",
    note: "zamanlanmış MWL otomatik sipariş çekme (e-hl7-mwl); yanıt yalnız sayaçlar",
  },
  {
    path: "/api/cohorts/schedule/sweep",
    auth: "CRON_SECRET (ya da yönetici oturumu)",
    note: "zamanlanmış kohort dışa aktarımı (vade kontrolü); yanıt yalnız sayaçlar, içerik şifreli nesneye yazılır",
  },
  {
    path: "/api/notifications/sweep",
    auth: "CRON_SECRET (ya da radyolog/yönetici oturumu)",
    note: "zamanlanmış kapanış döngüsü eskalasyon/hatırlatma taraması",
  },
  {
    path: "/api/reports/peer-assignments/sweep",
    auth: "CRON_SECRET (ya da radyolog/yönetici oturumu)",
    note: "zamanlanmış ikinci okuma hatırlatması/eşik yükseltme",
  },
  {
    path: "/api/notifications/outbox/retry",
    auth: "CRON_SECRET (ya da radyolog/yönetici oturumu)",
    note: "zamanlanmış bildirim teslim kuyruğu denemesi (a-notify)",
  },
  {
    path: "/api/ai/registry/rollback",
    auth: "CRON_SECRET (ya da yönetici oturumu)",
    note: "a-modelops: kanarya metrikleriyle otomatik geri alma (varsayılan kuru; uygulama açık onaylı, denetim izli)",
  },
  {
    path: "/api/auth/oidc/backchannel-logout",
    auth: "imzalı logout_token (OIDC)",
    note: "IdP oturum kapatma bildirimi; token imzası doğrulanmadan hiçbir oturum iptal edilmez",
  },
];

/** Rapor alt kaynaklarında satır düzeyi erişim matrisi zorunludur. */
export const REPORT_ROW_LEVEL_ROUTES: readonly string[] = [
  "/api/reports/[id]",
  "/api/reports/[id]/fhir",
  "/api/reports/[id]/addenda",
  "/api/reports/[id]/restore",
  "/api/reports/[id]/signature",
  "/api/reports/[id]/signature/verify",
];

/** Bilinçli istisna: RADPEER ikinci okuma başka hekimin raporunu gerektirir. */
export const REPORT_ROW_LEVEL_EXCEPTIONS: readonly { path: string; note: string }[] = [
  { path: "/api/reports/[id]/peer-reviews", note: "ikinci okuma (RADPEER) kasıtlı olarak satır matrisini aşar; kendi raporu değerlendirilemez" },
];
