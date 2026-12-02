/**
 * Kimlik duruşu (w-audit) — üretimde **hesap modu** beklentisi.
 *
 * Neden: `AUTH_MODE` tanımsızsa uygulama **demo** modunda çalışır ve oturumsuz
 * herkes yönetici yetkisiyle işlem yapabilir. Üretimde bu durum sessizce kabul
 * edilmemeli. Bu modül tek yerde karar verir:
 *
 *  - `AUTH_MODE=hesap`  → her istek oturum + etkin hesap ister (beklenen).
 *  - `AUTH_MODE` boş/demo → demo; **üretimde** sağlık ekranı `kritik` gösterir,
 *    açılışta uyarı yazılır. Davranış kendiliğinden değişmez (kurulum kilitlenmesin).
 *  - `REQUIRE_ACCOUNT_AUTH=1` → anonim oturum **tamamen kapanır** (demo modunda
 *    olsa bile oturum zorunlu). Böylece kurum, `AUTH_MODE`'a dokunmadan da
 *    demo girişini kapatabilir.
 *
 * Ayrıca `AUTH_MODE` değeri **büyük/küçük harf ve boşluk duyarsız** okunur:
 * önce `AUTH_MODE=Hesap` sessizce demo'ya düşüyordu (kimlik zorunluluğu sanılıp
 * atlanan bir yapılandırma hatası). Tanınmayan değer **kritik** olarak raporlanır.
 *
 * Dürüst sınır: bu modül *karar* üretir; üretimde demo modunu **zorla** kapatmaz,
 * görünür kılar (+ `REQUIRE_ACCOUNT_AUTH` ile kapatılabilir). Kurum politikası
 * (üretimde `AUTH_MODE=hesap` zorunluluğu) operasyonel bir karardır.
 */

export type AuthMode = "hesap" | "demo";
export type AuthLevel = "ok" | "uyari" | "kritik";

export interface AuthPosture {
  /** Etkin kimlik modu. */
  mode: AuthMode;
  /** Ham `AUTH_MODE` değeri (kırpılmış, normalize edilmemiş) — raporlama için. */
  raw: string;
  production: boolean;
  /** `REQUIRE_ACCOUNT_AUTH=1` verilmiş mi? */
  enforced: boolean;
  /** Oturum zorunlu mu (hesap modu **veya** zorlama)? */
  requiresSession: boolean;
  /** Anonim (oturumsuz) kullanım açık mı? */
  anonymousAllowed: boolean;
  level: AuthLevel;
  /** Tanınmayan AUTH_MODE değeri (yazım hatası) — varsa. */
  configError: string | null;
  summary: string;
  hint: string;
}

type Env = Record<string, string | undefined>;

export function envFlag(v: string | undefined): boolean {
  const s = String(v ?? "").trim().toLowerCase();
  return s === "1" || s === "true" || s === "evet" || s === "on" || s === "acik" || s === "açık";
}

/** `AUTH_MODE` değerini normalize eder; tanınmayan değer için hata metni döner. */
export function parseAuthMode(env: Env = process.env): { mode: AuthMode; raw: string; configError: string | null } {
  const raw = String(env.AUTH_MODE ?? "").trim();
  const s = raw.toLowerCase();
  if (!s || s === "demo") return { mode: "demo", raw, configError: null };
  if (s === "hesap" || s === "account") return { mode: "hesap", raw, configError: null };
  // `Hesap` gibi büyük harf artık doğru okunur (yukarıda); buraya düşen gerçek yazım hatası.
  return { mode: "demo", raw, configError: `Tanınmayan AUTH_MODE değeri: "${raw}" (beklenen: hesap | demo)` };
}

/** Kimlik duruşu: mod, zorlama ve risk düzeyi. */
export function authPosture(env: Env = process.env): AuthPosture {
  const { mode, raw, configError } = parseAuthMode(env);
  const production = String(env.NODE_ENV ?? "").trim().toLowerCase() === "production";
  const enforced = envFlag(env.REQUIRE_ACCOUNT_AUTH);
  const requiresSession = mode === "hesap" || enforced;

  let level: AuthLevel;
  if (configError) level = "kritik";
  else if (mode === "hesap") level = "ok";
  else if (production) level = "kritik";
  else level = "uyari";

  const summary = configError
    ? `${configError}; demo modu etkin (kimlik sorulmaz).`
    : mode === "hesap"
      ? "Hesap modu: her istek oturum ve etkin hesap ister."
      : enforced
        ? "Demo modu, ancak anonim oturum kapalı (REQUIRE_ACCOUNT_AUTH=1)."
        : production
          ? "ÜRETİMDE DEMO MODU: oturumsuz istekler yönetici yetkisiyle çalışır."
          : "Demo modu (geliştirme): oturumsuz istekler operatör profiline düşer.";

  const hint = mode === "hesap"
    ? "Kimlik ve roller sunucuda denetlenir; oturum kaydı iptal edilirse çerez geçersiz olur."
    : enforced
      ? "Anonim istekler 401 alır; kullanıcılar ad/parola (veya SSO) ile giriş yapar. Üretimde AUTH_MODE=hesap vererek politikayı açıkça belirtin."
      : "Üretimde AUTH_MODE=hesap verin. Hemen kapatmak için REQUIRE_ACCOUNT_AUTH=1 yeterlidir (anonim oturumlar reddedilir).";

  return {
    mode, raw, production, enforced, requiresSession,
    anonymousAllowed: !requiresSession,
    level, configError, summary, hint,
  };
}
