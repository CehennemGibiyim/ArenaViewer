/**
 * Kurum (tenant) izolasyonu — **saf politika** (f-kimlik-rbac devamı).
 *
 * Neden: çoklu üyelik yalnız **rolü** değiştiriyordu; veri ayrımı yoktu. Bir
 * kurumun hekimi, UID'yi bilirse başka kurumun çalışmasını listeleyip
 * açabiliyordu. Bu modül "hangi satırı kim görebilir" sorusunu tek yerde
 * tanımlar; uygulama tarafı `server/tenantRepo.ts` ile SQL koşuluna çevirir.
 *
 * Varsayılan **kapalıdır** (`TENANT_ISOLATION` boş): tek kurumlu kurulumlar
 * etkilenmez. Açıldığında:
 *  - kullanıcı yalnız **etkin üyeliğinin** kurumundaki satırları görür;
 *  - kurumu boş (eski/atanmamış) satırların görünürlüğü `TENANT_FALLBACK` ile
 *    belirlenir: `atanmamis` (varsayılan — geçiş döneminde kimse kilitlenmez)
 *    ya da `hicbiri` (backfill sonrası önerilen sıkı mod);
 *  - etkin kurum yoksa liste boş döner / tek kayda erişim reddedilir.
 *
 * Dürüst sınır: bu modül karar üretir; **her** uç ona bağlanmadıkça izolasyon
 * tamamlanmış sayılmaz. Hangi uçların kapsandığı README ve `gapAnalysis`
 * satırında listelenir.
 */
import { normalizeOrg } from "./membership";

export type TenantFallback = "atanmamis" | "hicbiri";

export interface TenantConfig {
  /** `TENANT_ISOLATION=org` (ya da `1`/`acik`) → açık. */
  enabled: boolean;
  /** Kurumu boş satırlar görünür mü? */
  fallback: TenantFallback;
}

export const TENANT_DISABLED: TenantConfig = { enabled: false, fallback: "atanmamis" };

/** Ortamdan yapılandırma. Bilinmeyen değer **kapalı** sayılır (güvenli varsayılan). */
export function tenantConfig(env: Record<string, string | undefined> = process.env): TenantConfig {
  const raw = String(env.TENANT_ISOLATION ?? "").trim().toLowerCase();
  const enabled = raw === "org" || raw === "1" || raw === "acik" || raw === "açık" || raw === "on";
  const fb = String(env.TENANT_FALLBACK ?? "").trim().toLowerCase();
  const fallback: TenantFallback = fb === "hicbiri" ? "hicbiri" : "atanmamis";
  return { enabled, fallback };
}

export type TenantScope =
  /** İzolasyon kapalı: tüm satırlar (eski davranış). */
  | { mode: "tum" }
  /** Yalnız belirli kurum; `includeUnassigned` ise kurumu boş satırlar da. */
  | { mode: "org"; org: string; includeUnassigned: boolean }
  /** Hiçbir satır (izolasyon açık ama etkin kurum yok). */
  | { mode: "yok"; reason: string };

/**
 * **Sistem işleri** kapsamı: tüm kurumlar.
 *
 * Yalnız güvenilir, sunucu içi, **istekten türetilmeyen** işler içindir:
 * zamanlanmış tarama (kapanış döngüsü), anahtar rotasyonu, yedek öncesi tarama,
 * kapanış defteri dışa aktarımı, RLS/şema doğrulaması.
 *
 * Kural: bir HTTP isteği kapsamı **asla** buradan almaz — kullanıcı kapsamı
 * `scopeForUser()` ile oturumdan gelir. İki istisna: süreli paylaşım (`openShare`;
 * alıcının oturumu yoktur, yetki jetondur ve tek rapor okunur) ve erişim kararından
 * önceki kurum araması (`tenantRepo` → `lookupOrg`; yalnız kurum kodu okunur). Bu ayrım `tests/tenant-scope-routes.ts`
 * ve `tests/tenant-system-jobs.test.ts` ile korunur.
 */
export function systemTenantScope(): TenantScope {
  return { mode: "tum" };
}

/**
 * Kullanıcının etkin kurumundan görünürlük kapsamı.
 * `org` alanı `UserInfo`'dan gelir (oturumun etkin üyeliği).
 */
export function tenantScope(user: { org?: string | null } | null | undefined, cfg: TenantConfig = TENANT_DISABLED): TenantScope {
  if (!cfg.enabled) return { mode: "tum" };
  const org = normalizeOrg(user?.org);
  if (!org) {
    return cfg.fallback === "atanmamis"
      ? { mode: "org", org: "", includeUnassigned: true }
      : { mode: "yok", reason: "Etkin kurum seçili değil; çalışma listesi boş." };
  }
  return { mode: "org", org, includeUnassigned: cfg.fallback === "atanmamis" };
}

/** Satırın kurumu bu kapsamda görünür mü? (saf karar; DB'den bağımsız) */
export function canSeeStudyOrg(scope: TenantScope, rowOrg: string | null | undefined): boolean {
  if (scope.mode === "tum") return true;
  if (scope.mode === "yok") return false;
  const org = normalizeOrg(rowOrg);
  if (!org) return scope.includeUnassigned;
  return org === scope.org;
}

/**
 * Kurum sorgusunun sonucu. "Satır yok" ile "sorgu hatası" ayrıdır: hata
 * durumunda **erişim reddedilir** (fail-closed) — DB arızası bir kurumun
 * verisini diğerine açmamalı.
 */
export type OrgLookup =
  /**
   * `orgs`: bu `study_uid`nin bulunduğu **tüm** kurumlar.
   * `(org, study_uid)` benzersiz olduğundan aynı UID birden çok kurumda
   * bulunabilir; erişim kararı "herhangi biri benim kapsamımda mı?" sorusudur.
   * `org` ilk satırın kurumudur (tek kurumlu kurulumlarda tekildir) — yalnız
   * gösterim için kullanın, karar için `orgs` kullanın.
   */
  | { status: "ok"; org: string; orgs?: string[] }
  | { status: "yok" }
  | { status: "hata" };

/**
 * Tek kayda erişim kararı (saf). Geçerli kapsamda:
 *  - satır yoksa `true` (çağıran 404 verir; varlık sızdırmaz),
 *  - kurum okunamadıysa `false` (**fail-closed**),
 *  - kurum varsa `canSeeStudyOrg`.
 */
export function canAccessStudyLookup(scope: TenantScope, lookup: OrgLookup): boolean {
  if (scope.mode === "tum") return true;
  if (lookup.status === "yok") return true;
  if (lookup.status === "hata") return false;
  const orgs = lookup.orgs && lookup.orgs.length > 0 ? lookup.orgs : [lookup.org];
  // Aynı UID birden çok kurumda olabilir: kapsamımdaki **herhangi biri** yeter.
  return orgs.some((o) => canSeeStudyOrg(scope, o));
}

/** Tek kayda erişim reddi için kullanıcıya gösterilecek metin. */
export function tenantDeniedMessage(scope: TenantScope): string {
  return scope.mode === "yok"
    ? "Etkin kurum seçili değil; bu çalışmaya erişilemez."
    : "Bu çalışma etkin kurumunuzda değil.";
}

/** Arayüz/denetim için kısa etiket: "tum" · "org:trabzon-eah" · "yok". */
export function tenantScopeLabel(scope: TenantScope): string {
  if (scope.mode === "tum") return "tum";
  if (scope.mode === "yok") return "yok";
  return `org:${scope.org || "(atanmamis)"}${scope.includeUnassigned ? "+atanmamis" : ""}`;
}

/**
 * Alım (ingest) sırasında satıra yazılacak kurum.
 *
 * Makine→makine alımda (API anahtarı) kullanıcı oturumu yoktur; kurum
 * `INGEST_ORG` ile verilir. Kullanıcı oturumu varsa **etkin kurum** kullanılır.
 * İzolasyon kapalıyken boş yazılır (mevcut tek kurumlu davranış korunur).
 */
export function ingestOrg(input: { userOrg?: string | null; envOrg?: string | null; cfg?: TenantConfig }): string {
  const cfg = input.cfg ?? TENANT_DISABLED;
  if (!cfg.enabled) return "";
  return normalizeOrg(input.userOrg) || normalizeOrg(input.envOrg);
}
