import { NextResponse, type NextRequest } from "next/server";
import { accessEnabled, checkAccess } from "@/lib/server/access";
import { requestOrigin } from "@/lib/server/requestOrigin";
import {
  buildCsp,
  checkCsrf,
  clientKey,
  CSRF_COOKIE,
  rateSubject,
  CSP_REPORT_PATH,
  hstsHeader,
  httpsUrlFor,
  isStateChanging,
  newCsrfToken,
  rateStorePlan,
  MemoryRateStore,
  rateHit,
  reportingHeaders,
  ruleFor,
  settleWith,
  type RateStore,
  tlsPolicy,
  tlsViolation,
} from "@/lib/webSecurity";

/**
 * Hız sınırı sayaçları (g-webhard).
 *
 * Depo seçimi `rateStorePlan()` ile yapılır: `REDIS_URL` varsa sayaçlar örnekler
 * arasında **paylaşılır** (`RedisRateStore`), yoksa süreç belleğinde tutulur.
 *
 * Neden ayrım: proxy **Edge çalışma zamanında** koşar ve Redis sürücüsüne
 * bağımlılık eklemek istemedik. Bu yüzden burada yalnız **karar + uyarı** var;
 * Redis istemcisi gerçek dağıtımda `src/instrumentation.ts` içinde kurulur ve
 * `globalThis.__avRateStore` üzerinden buraya verilir (`RateStore` arayüzü).
 * İstemci yoksa bellek deposuna düşülür ve `INSTANCE_COUNT>1` ise açılışta
 * uyarı verilir — sessiz seyreltme yok.
 *
 * `globalThis` üzerinde: geliştirme modunda modül yeniden yüklenince sıfırlanmasın.
 */
/** Paylaşılan depo yüzeyi — `RateStore` ile birebir aynı (import yolu Edge uyumlu kalsın diye yerel). */
type AsyncStore = RateStore;
const g = globalThis as unknown as {
  __avRate?: MemoryRateStore; __avRateStore?: AsyncStore; __avRateWarned?: boolean;
};
const memoryStore = (): MemoryRateStore => (g.__avRate ??= new MemoryRateStore());
// Not: bellek deposu `globalThis.__avRate` üzerinde tutulur; başarılı giriş
// (`/api/auth/login`) aynı sayacı sıfırlayabilsin diye dışa açıktır.
const plan = rateStorePlan();
if (plan.warning && !g.__avRateWarned) {
  g.__avRateWarned = true;
  // Edge çalışma zamanında düğümlü günlükçü yüklenmez; proxy kendi konsolunu kullanır.
  console.warn(`[g-webhard] ${plan.warning}`);
}
/** Redis destekli depo (varsa) — instrumentation tarafından atanır. */
const sharedStore = (): AsyncStore | undefined => (plan.kind === "redis" ? g.__avRateStore : undefined);

/** Tek biçimli `429` yanıtı: sınır, kalan süre ve sayacın paylaşımlı olup olmadığı. */
function rate429(name: string, r: { retryAfterSec: number; limit: number }, shared: boolean): NextResponse {
  return NextResponse.json(
    { error: `Çok fazla istek (${name}). ${r.retryAfterSec} sn sonra deneyin.`, retryAfter: r.retryAfterSec },
    {
      status: 429,
      headers: {
        "Retry-After": String(r.retryAfterSec),
        "X-RateLimit-Limit": String(r.limit),
        "X-RateLimit-Remaining": "0",
        "X-RateLimit-Shared": shared ? "1" : "0",
        "Cache-Control": "no-store",
      },
    },
  );
}

/**
 * Önizleme panelleri uygulamayı bazen kökeni "null" olan kısıtlı bir iframe içinde açar.
 * Bu durumda tarayıcı aynı sunucuya giden API isteklerini bile "farklı köken" sayar ve engeller
 * (ölçüm kaydı, rapor, çalışma listesi sessizce çalışmaz). Yalnızca iki köken kabul edilir:
 * uygulamanın kendi kökeni ve sandbox iframe'in "null" kökeni — üçüncü taraf siteler değil.
 */
function allowedOrigin(req: NextRequest): string | null {
  const origin = req.headers.get("origin");
  if (!origin) return null;
  if (origin === "null") return "null";
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  try {
    if (host && new URL(origin).host === host) return origin;
  } catch {
    /* geçersiz Origin */
  }
  return null;
}

/** SAML yanıtının geldiği uç: istek IdP'nin sitesinden, tarayıcının POST'uyla gelir. */
const SAML_ACS_PATH = "/api/auth/saml/callback";

/** Erişim anahtarı varken kapıdan önce geçmesi gereken yollar. */
function isPublic(pathname: string): boolean {
  if (
    // Yük dengeleyici/kapsül yöneticisi anahtar taşımaz (`/live`, `/ready` dahil).
    pathname === "/api/health" ||
    pathname === "/api/health/live" ||
    pathname === "/api/health/ready" ||
    pathname === CSP_REPORT_PATH || // tarayıcı CSP raporları çerezsiz/jetonsuz gelir
    pathname === "/giris" ||
    pathname === "/api/auth/login" ||
    pathname === "/api/auth/logout" ||
    pathname === "/api/auth/setup" ||
    // SSO (OIDC): giriş akışı erişim kapısından önce geçer (login/setup gibi).
    // Yalnızca başlatma ve callback yolları açıktır; başka /api/auth yolu değil.
    // Parola sıfırlama (jetonla gelen kullanıcı henüz oturum açmamıştır).
    pathname === "/api/auth/password-reset/request" ||
    pathname === "/api/auth/password-reset/check" ||
    pathname === "/api/auth/password-reset/confirm" ||
    pathname === "/sifre-sifirla" ||
    pathname === "/api/auth/oidc/start" ||
    pathname === "/api/auth/oidc/callback" ||
    // Back-channel logout: IdP çağırır, çerez taşımaz; kanıt imzalı logout_token.
    pathname === "/api/auth/oidc/backchannel-logout" ||
    // SSO (SAML): başlatma, IdP dönüşü ve IdP'nin okuduğu SP meta verisi.
    pathname === "/api/auth/saml/start" ||
    pathname === SAML_ACS_PATH ||
    pathname === "/api/auth/saml/metadata" ||
    // Kurulabilir uygulama dosyaları: tarayıcı bildirimi çerezsiz ister, veri taşımazlar.
    pathname === "/manifest.webmanifest" ||
    pathname === "/sw.js" ||
    pathname === "/offline.html" ||
    pathname === "/favicon.ico"
  ) {
    return true;
  }
  // Süreli paylaşım: alıcı kurum dışındadır, elinde yalnız bağlantı (ve varsa kod)
  // bulunur. Jeton, süre ve kod bu uçlarda denetlenir; bağlantı **yönetimi**
  // (`/api/shares`, `DELETE /api/shares/<jeton>`) kapının arkasında kalır.
  if (/^\/paylas\/[^/]+$/.test(pathname) || /^\/api\/share\//.test(pathname) || /^\/api\/shares\/[^/]+\/unlock$/.test(pathname)) return true;
  return (
    pathname.startsWith("/_next/") ||
    // Statik çözücü kaynakları (JS + WASM) kimlik kapısının dışındadır: herkese açık
    // kütüphanelerdir, hasta verisi taşımazlar ve önizleme iframe'inden de yüklenir.
    pathname.startsWith("/codecs/") ||
    pathname.startsWith("/wasm/") ||
    pathname.startsWith("/icons/") ||
    pathname.startsWith("/downloads/")
  );
}

export async function proxy(req: NextRequest) {
  const path = req.nextUrl.pathname;

  // ── 0) TLS zorunluluğu (t-privacy) ──────────────────────────────────────
  // `REQUIRE_TLS=1` (ters vekil x-forwarded-proto bildirir) veya `direct`.
  // Sayfa istekleri https'e yönlendirilir; API istekleri 426 ile reddedilir
  // (yönlendirme izleyen istemci POST gövdesini kaybederdi — sessiz veri kaybı olmasın).
  const tls = tlsPolicy();
  if (tlsViolation({ forwardedProto: req.headers.get("x-forwarded-proto"), protocol: req.nextUrl.protocol, pathname: path }, tls)) {
    const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
    if (path.startsWith("/api/")) {
      return NextResponse.json(
        { error: "Bu uç yalnız HTTPS üzerinden kullanılabilir (REQUIRE_TLS).", tlsRequired: true },
        { status: 426, headers: { Upgrade: "TLS/1.3" } }
      );
    }
    const hedef = httpsUrlFor(req.url, host);
    if (hedef) {
      const r = NextResponse.redirect(hedef, 308);
      r.headers.set("Strict-Transport-Security", hstsHeader(tls) ?? "");
      return r;
    }
  }

  // ── 1) Hız sınırı: API uçlarında IP (ve oturum varsa kullanıcı) bazlı ──
  // `AV_RATE_LIMIT=off` testler/ölçüm için kapatır (varsayılan: açık).
  const rule = process.env.AV_RATE_LIMIT === "off" ? null : ruleFor(path, req.method);
  /** Bu isteğin hız sınırı kararı (sonraki yanıt başlıklarında kullanılır). */
  let rl: { limit: number; remaining: number; shared: boolean } | null = null;
  if (rule) {
    // Paylaşılan sayaç GERÇEKTEN devrede: `REDIS_URL` varsa sayaçlar örnekler
    // arasında ortak tutulur (instrumentation → globalThis.__avRateStore).
    // Ağ deposu yavaşlarsa kısa bir zaman aşımıyla yarışılır ve **fail-open**
    // davranılır: hız sınırı kullanılabilirlik kalkanıdır, kimlik doğrulama
    // değil — Redis arızası tüm hastaneyi kilitlememeli. Aşım sessiz değil:
    // yanıtta X-RateLimit-Shared: 0 ve Sağlık sekmesinde durum görünür.
    const store = sharedStore();
    // Sayaç anahtarı SINIF ADINI taşır (`auth:ip:…`, `ai:u:…`): aksi hâlde bir
    // uçtaki trafik diğer uçların sınırını tüketirdi (aynı IP hem `auth` hem
    // `ai` sayacını paylaşırdı).
    const karar = rateHit(rateSubject(rule.name, req.headers), rule.rule, { memory: memoryStore(), shared: store });
    const { result, timedOut } = await settleWith({ immediate: null, pending: karar }, rule.rule);
    const shared = !!store && !timedOut;
    rl = { limit: result.limit, remaining: result.remaining, shared };
    if (!result.ok) return rate429(rule.name, result, shared);
  }

  // ── 2) CSRF: durum değiştiren API istekleri ──
  // CSP rapor ucu tarayıcılardan çerezsiz ve jetonsuz POST alır; kendi doğrulamasını
  // (16 KB sınırı + gürültü filtresi) yapar — CSRF/jeton kontrolü buraya uygulanmaz.
  // SAML dönüşü tanım gereği başka kökendendir: kanıtı IdP imzası, imzalı durum
  // çerezi, InResponseTo ve RelayState eşleşmesidir (uçta denetlenir).
  if (path.startsWith("/api/") && path !== CSP_REPORT_PATH && path !== SAML_ACS_PATH && isStateChanging(req.method)) {
    const csrf = checkCsrf({ method: req.method, headers: req.headers, selfOrigin: requestOrigin(req) });
    if (!csrf.ok) {
      return NextResponse.json({ error: csrf.reason ?? "CSRF koruması", needsCsrfToken: !!csrf.needsToken }, { status: 403 });
    }
  }

  const origin = allowedOrigin(req);
  const cors: Record<string, string> = origin
    ? {
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, Authorization",
        "Access-Control-Max-Age": "600",
        Vary: "Origin",
      }
    : {};

  // İsteğe bağlı erişim kapısı: ACCESS_TOKEN tanımlıysa sayfa istekleri /giris'e,
  // API istekleri 401 döner. Tanım yoksa davranış değişmez (demo).
  if (accessEnabled() && !isPublic(req.nextUrl.pathname) && !checkAccess(req)) {
    if (req.nextUrl.pathname.startsWith("/api/")) {
      return NextResponse.json({ error: "Kimlik doğrulama gerekli" }, { status: 401 });
    }
    const hedef = new URL("/giris", req.url);
    hedef.searchParams.set("next", req.nextUrl.pathname + req.nextUrl.search);
    return NextResponse.redirect(hedef, 303);
  }

  if (req.method === "OPTIONS") return new NextResponse(null, { status: origin ? 204 : 403, headers: cors });
  // ── 3) Sayfa/AI yanıtları: CSP (nonce) + X-Frame-Options ──
  // Next.js, inline bootstrap betiğine nonce eklemek için CSP'yi **istek**
  // başlıklarından okur; bu yüzden aynı politika isteğe de yazılır ki sayfadaki
  // nonce ile yanıt başlığındaki nonce birebir eşleşsin (eşleşmezse tarayıcı
  // tüm betikleri engeller — G1'de CSP bu yüzden geri çekilmişti).
  const belge = !path.startsWith("/_next/") && !path.startsWith("/codecs/") && !path.startsWith("/wasm/");
  const nonce = belge ? newCsrfToken().slice(0, 32) : "";
  // Önizleme gömme: Arena/IDE önizlemeleri sayfayı **başka bir kökende** iframe'e
  // alır; `frame-ancestors 'self'` bu yüzden sayfayı boş gösterirdi. Muafiyet
  // yalnız geliştirme derlemesinde ve açıkça `PREVIEW_EMBED=1` iken uygulanır —
  // üretimde CSP değişmez (t-privacy: tıklama hırsızlığına karşı koruma sürer).
  const previewEmbed = process.env.NODE_ENV !== "production" && process.env.PREVIEW_EMBED === "1";
  const csp = belge
    ? buildCsp({ nonce, dev: process.env.NODE_ENV !== "production", frameAncestors: previewEmbed ? "*" : undefined })
    : "";
  const requestHeaders = new Headers(req.headers);
  if (belge) {
    requestHeaders.set("x-csp-nonce", nonce);
    requestHeaders.set("Content-Security-Policy", csp);
  }
  const res = NextResponse.next({ request: { headers: requestHeaders } });
  for (const [k, v] of Object.entries(cors)) res.headers.set(k, v);
  if (rl) {
    res.headers.set("X-RateLimit-Limit", String(rl.limit));
    res.headers.set("X-RateLimit-Remaining", String(rl.remaining));
    res.headers.set("X-RateLimit-Shared", rl.shared ? "1" : "0");
  }
  // HSTS: yalnız TLS ile erişilmiş yanıtlarda yazılır (http üzerinden HSTS
  // göndermek etkisizdir ve tarayıcı yok sayar).
  const hsts = hstsHeader(tls);
  if (hsts && !tlsViolation({ forwardedProto: req.headers.get("x-forwarded-proto"), protocol: req.nextUrl.protocol, pathname: path }, tls)) {
    res.headers.set("Strict-Transport-Security", hsts);
  }
  if (belge) {
    res.headers.set("Content-Security-Policy", csp);
    // iframe gömme muafiyetinde X-Frame-Options yazılmaz (SAMEORIGIN embed'i engeller).
    if (!previewEmbed) res.headers.set("X-Frame-Options", "SAMEORIGIN");
    res.headers.set("x-csp-nonce", nonce);
    // Modern raporlama: `report-to` yönergesinin çözülebilmesi için grup tanımı.
    for (const [k, v] of Object.entries(reportingHeaders())) res.headers.set(k, v);
  }

  // CSRF çerezini (çift gönderim jetonu) yoksa oluştur; HttpOnly DEĞİL çünkü
  // istemci aynı değeri `x-csrf-token` başlığında göndermek zorunda.
  if (!req.cookies.get(CSRF_COOKIE)) {
    res.cookies.set(CSRF_COOKIE, newCsrfToken(), {
      sameSite: "strict",
      secure: req.nextUrl.protocol === "https:" || req.headers.get("x-forwarded-proto") === "https",
      path: "/",
      // Oturum süresince geçerli; oturum çereziyle birlikte ölür.
      httpOnly: false,
    });
  }
  return res;
}

export const config = { matcher: ["/((?!_next/static|_next/image).*)"] };
