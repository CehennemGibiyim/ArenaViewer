/**
 * Parola sıfırlama talebi için IP hız sınırı (w-auth).
 *
 * Süreç içi kayan pencere: tek örnekli kurulumda dağıtık depo gerektirmez.
 * **Sınır:** çok örnekli (yatay ölçekli) kurulumda her örnek kendi sayacını
 * tutar; kurum ters vekil/WAF hız sınırını ayrıca uygulamalıdır. Bu modül
 * kimlik/PHI saklamaz — IP yalnız 1 saat bellekte tutulur.
 *
 * IP bilinmiyorsa (güvenilir vekil yok) sayılmaz: ortak bir sayaç, tek kişinin on
 * istekle herkesin sıfırlama talebini bir saat kapatmasına izin verirdi.
 */
import { RESET_MAX_PER_HOUR_IP } from "@/lib/emailIdentity";

const WINDOW_MS = 3_600_000;
const MAX_ENTRIES = 5_000;

const buckets = new Map<string, number[]>();

const prune = (now: number) => {
  for (const [k, arr] of buckets) {
    const keep = arr.filter((t) => now - t < WINDOW_MS);
    if (keep.length) buckets.set(k, keep);
    else buckets.delete(k);
  }
};

/** Sayacı artırır ve son saatteki toplamı döndürür. */
export function hitIp(ip: string, now = Date.now()): number {
  const key = String(ip ?? "").trim();
  if (!key) return 0;
  if (buckets.size > MAX_ENTRIES) prune(now);
  const arr = (buckets.get(key) ?? []).filter((t) => now - t < WINDOW_MS);
  arr.push(now);
  buckets.set(key, arr);
  return arr.length;
}

/** Artırmadan okuma. */
export function getRecentByIp(ip: string, now = Date.now()): number {
  const arr = buckets.get(String(ip ?? "").trim()) ?? [];
  return arr.filter((t) => now - t < WINDOW_MS).length;
}

export function resetIpLimiter(): void {
  buckets.clear();
}

/** Karar için sınır değeri (sabit; test bunu doğrular). */
export const IP_HOURLY_LIMIT = RESET_MAX_PER_HOUR_IP;
