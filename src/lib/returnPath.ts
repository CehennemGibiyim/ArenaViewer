/**
 * Dönüş yolu güvenliği (w-auth) — **açık yönlendirme (open redirect, CWE-601)**
 * koruması, saf ve tek kaynak.
 *
 * Neden ayrı modül: giriş sonrası "kaldığın yere dön" yolu üç ayrı yerde
 * üretiliyordu (yerel giriş formu, OIDC başlatma/dönüş, SAML başlatma/dönüş) ve
 * her biri kendi elle yazılmış kontrolünü taşıyordu. Bu tür kopya kontroller
 * sessizce ayrışır: birinde düzeltilen bir açık diğerinde açık kalır.
 *
 * **Gerçek kusur (bu modülün doğuş nedeni):** eski kontrol yalnız `//` ile
 * başlamayı reddediyordu. Ama `/\evil.example` **tek** eğik çizgiyle başlar ve
 * `new URL("/\\evil.example", origin)` **`https://evil.example`** üretir:
 * saldırgan `/api/auth/oidc/start?next=/\evil.example` bağlantısını kurban
 * yöneticiye gönderdiğinde kurban **gerçek** giriş ekranında kimliğini doğrular
 * ve ardından saldırganın sitesine yönlendirilir (oltalama için ikna edici bir
 * "oturum süresi doldu" sayfası). Sekme karakteri (`/\t/x`) de aynı sonucu verir;
 * bu yüzden kontrol **yalnız biçime değil, çözümlenen kökene** bakar.
 *
 * Kural: yol göreli olmalı **ve** taban adrese göre çözümlendiğinde köken
 * değişmemeli. Biçim kontrolleri (eğik çizgi, ters bölü, boşluk/kontrol
 * karakteri) hızlı ve okunur hata içindir; asıl kanıt köken karşılaştırmasıdır.
 */

/** Kabul edilen en uzun dönüş yolu (URL'de taşınan serbest metin sınırlanır). */
export const MAX_RETURN_PATH = 256;

/**
 * Yalnız **aynı kökende** kalan göreli yolu kabul eder; güvenli değilse `null`.
 *
 * Reddedilenler (hepsi gerçek yönlendirme kaçışıdır):
 *  - `//evil.example` (protokol-göreli), `/\evil.example` ve `\/…` (ters bölü
 *    tarayıcıda `/` sayılır), `/ %09 /`, satır sonu/satır başı,
 *  - mutlak adres (`https:…`, `javascript:…`, `data:…`),
 *  - `%2f%2f…` gibi kodlanmış kaçışlar **yol adı olarak** kalır (kökene
 *    dokunmaz) ama şüpheli olduğu için biçim kontrolünde reddedilir.
 *
 * Not: `new URL()` taban olarak geçersiz bir alan adı (`http://local.invalid`)
 * kullanır — ağa çıkmaz, yalnız çözümleme yapar; böylece fonksiyon sunucuda ve
 * tarayıcıda aynı sonucu verir.
 */
export function safeReturnPath(p: string | undefined | null): string | null {
  const v = String(p ?? "").trim();
  if (!v) return null;
  if (v.length > MAX_RETURN_PATH) return null;
  // Biçim: tek eğik çizgiyle başlamalı, çift eğik çizgi olmamalı.
  if (!v.startsWith("/") || v.startsWith("//")) return null;
  // Ters bölü, boşluk ve kontrol karakterleri: tarayıcı bunları yol ayırıcı ya
  // da ayraç sayar (`/\evil` → `//evil`).
  if (v.includes("\\")) return null;
  if (/[\u0000-\u0020\u007f]/.test(v)) return null;
  // Kodlanmış kaçış denemesi: çözümlenmiş hâli aynı kökende kalsa bile kabul etme.
  if (/%(?:2f|5c|09|0a|0d)/i.test(v)) return null;
  // Asıl kanıt: çözümlenen adresin kökeni değişmemeli.
  try {
    const resolved = new URL(v, "http://local.invalid/");
    if (resolved.origin !== "http://local.invalid") return null;
    if (!resolved.pathname.startsWith("/")) return null;
    // Parola/kullanıcı adı bileşeni taşıyan kaçışlar (`/x@evil`) zaten göreli
    // kaldığı için zararsızdır; yine de başka kökene çözümlenirse yukarıda elenir.
    return v;
  } catch {
    return null;
  }
}

/** Güvenli yolu döndürür, değilse `fallback` (varsayılan `/`). */
export function returnPathOr(p: string | undefined | null, fallback = "/"): string {
  return safeReturnPath(p) ?? fallback;
}
