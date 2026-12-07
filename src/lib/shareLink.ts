/**
 * Paylaşım bağlantısı sunumu (f-share): mutlak URL + QR yükü.
 *
 * Neden ayrı saf modül: QR'a erişim kodu **konmamalıdır**. Kod ile bağlantıyı
 * aynı kareye gömmek iki faktörü tek faktöre indirir; kareyi gören herkes açar.
 * QR yalnız URL taşır, kod ayrı kanaldan (söz/telefon) iletilir.
 */

/** Sunucudan gelen göreli yolu mutlak URL'ye çevirir; çift eğik çizgi üretmez. */
export function absoluteShareUrl(origin: string, path: string, basePath = ""): string {
  const o = origin.replace(/\/+$/, "");
  const b = basePath && basePath !== "/" ? `/${basePath.replace(/^\/+|\/+$/g, "")}` : "";
  const p = path.startsWith("/") ? path : `/${path}`;
  return `${o}${b}${p}`;
}

/**
 * QR koduna yazılacak metin. `code` bilinçli olarak **kullanılmaz**; imzadaki
 * varlığı yalnız çağıranın yanlışlıkla kod eklemesini engelleyen bir sözleşmedir.
 */
export function shareQrPayload(input: { url: string; code?: string | null }): string {
  return input.url;
}

/** Kullanıcıya gösterilecek kod metni (yoksa null). */
export function shareCodeLabel(code?: string | null): string | null {
  const c = (code ?? "").trim();
  return c ? c : null;
}
