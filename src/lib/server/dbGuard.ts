/**
 * Veritabanı erişilebilirlik bekçisi (hızlı düşüş).
 *
 * Neden: PostgreSQL kapalı/yanlış adres olduğunda her istek bağlantı denemesi
 * yapıyordu. `pg` hatayı hızla döndürse bile Next.js istek hattında (ve hata
 * katmanında) bu durum **saniyeler/dakikalar süren asılı yükleme** olarak
 * görünüyordu: `/`, `/ayna`, `/giris`, `/tercihler`, `/yonetim` «404» değil,
 * sonsuz «yükleniyor» veriyordu.
 *
 * Çözüm: bir DB hatası görüldüğünde kısa bir süre (varsayılan 10 sn) **tekrar
 * denenmez**; çağıranlar bu sürede hızlı yola (`catch` → demo profili / kurulum
 * ekranı) gider. Süre sonunda yeniden denenir, böylece veritabanı ayağa
 * kalkınca uygulama kendiliğinden normale döner (yeniden başlatma gerekmez).
 *
 * Sır/veri sızdırmaz: yalnız «erişilebilir/erişilemez» durumu tutulur.
 */
const DEFAULT_BACKOFF_MS = 10_000;

/** globalThis: geliştirme modunda modül yeniden yüklenince sayaç sıfırlanmasın. */
const g = globalThis as unknown as { __avDbDownUntil?: number; __avDbLastError?: string };

/** Bir DB hatası görüldü: kısa süre sorgu denenmez. */
export function markDbDown(err?: unknown, backoffMs = DEFAULT_BACKOFF_MS): void {
  const raw = Number(process.env.DB_BACKOFF_MS);
  const ms = Number.isFinite(raw) && raw >= 0 ? raw : backoffMs;
  g.__avDbDownUntil = Date.now() + ms;
  g.__avDbLastError = err instanceof Error ? err.message.slice(0, 300) : undefined;
}

/** Veritabanı şu an «erişilemez» sayılıyor mu? (yeni deneme yapmadan) */
export function dbDownRecently(now = Date.now()): boolean {
  return (g.__avDbDownUntil ?? 0) > now;
}

/** Tanılama için son hata mesajı (sır içermez; yalnız sürücü mesajı). */
export function lastDbError(): string | undefined {
  return g.__avDbLastError;
}

/** Bekçiyi sıfırla (testler ve «Yeniden dene» düğmesi için). */
export function resetDbGuard(): void {
  g.__avDbDownUntil = 0;
  g.__avDbLastError = undefined;
}
