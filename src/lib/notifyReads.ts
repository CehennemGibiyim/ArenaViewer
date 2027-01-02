/**
 * Bildirim "okundu" durumunun saf görünümü (a-notify).
 *
 * Okundu kaydı kullanıcı başınadır ve "alındı" (ack) kanıtından AYRI sınıftır:
 * ack klinik kapanış döngüsüne aittir; okundu yalnız o kullanıcının bildirimi
 * gördüğünü işaretler. DB katmanı `server/notificationReadsRepo.ts`.
 */

/** Satırlara çağıranın okuma zamanını işler; kaydı olmayan `readAt: null` olur. */
export function withReadState<T extends { id: number }>(
  rows: readonly T[],
  readAtById: ReadonlyMap<number, Date | string | null | undefined>,
): Array<T & { readAt: string | null }> {
  return rows.map((r) => {
    const v = readAtById.get(r.id);
    const readAt = v instanceof Date ? v.toISOString() : (v ?? null);
    return { ...r, readAt: typeof readAt === "string" && readAt ? readAt : null };
  });
}

/** Okunmamış sayısı (kayıt yoksa 0). */
export function unreadCount(rows: readonly { readAt?: string | null }[]): number {
  return rows.filter((r) => !r.readAt).length;
}
