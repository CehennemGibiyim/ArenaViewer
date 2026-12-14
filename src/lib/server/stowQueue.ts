/**
 * PACS STOW yeniden deneme kuyruğu — saf yardımcılar (DB'siz).
 * DB okuma/yazma: `stowQueueRepo.ts`. İstemci tarafı asla buraya dokunmaz.
 *
 * Neden kuyruk: PACS anlık erişilemez olduğunda kullanıcının ürettiği nesne
 * (SEG, RTSTRUCT, **KO, PR, SR, TID 1500**) kaybolmasın. Nesne PACS'a içerik
 * reddi (0008,1198) alırsa yeniden denemek çözüm değildir — o durumda kuyruğa
 * alınmaz.
 *
 * ## Düzeltilen iki boşluk (e-stow)
 *
 * 1. **Kapsam:** kuyruk yalnız `seg`/`rtstruct` için vardı. KO, PR, rapor SR'ı
 *    ve TID 1500 ölçüm SR'ı geçici bir PACS hatasında **esersiz kayboluyordu**
 *    (kullanıcı yeniden üretmek zorundaydı). `QueuedKind` artık gönderilen
 *    tüm nesne türlerini kapsar.
 * 2. **Sınıflandırma:** `isRetryableStowError` gerçek metinlerle ölçüldüğünde
 *    **7 kalıcı hatayı** «yeniden denenebilir» sayıyordu (yapılandırma eksikliği,
 *    okunamayan UID, 409/422, İngilizce `0008,1198`…). Karar mantığı
 *    `src/lib/stowRetry.ts`'e taşındı: bilinen **geçici** koşullar dışındaki her
 *    şey `stop`. Eski fonksiyon uyumluluk için korunur ama artık yeni çekirdeği
 *    çağırır.
 */
import type { DerivedKind } from "../derivedStow";
import { isRetryableStowErrorV2 } from "../stowRetry";

/**
 * Kuyruğa alınabilen nesne türleri: türetilmiş nesneler + rapor/ölçüm/yazdırma
 * çıktıları. `anon` **bilinçli olarak yok**: anonim seri istemcide sıfırdan
 * üretilir ve kaynağı (görüntü) hâlâ kullanıcıdadır; kuyrukta kimliksiz çöp
 * biriktirmek yerine kullanıcı yeniden gönderir.
 */
export type QueuedKind = DerivedKind | "ko" | "pr" | "sr" | "sr1500";

/** Kaç denemeden sonra kuyruk vazgeçer (satır silinmez — kullanıcıya görünür kalır). */
export const MAX_STOW_ATTEMPTS = 8;
/** Tek turda gönderilecek azami nesne (PACS'ı boğmamak için). */
export const STOW_BATCH = 20;

/** Yeniden deneme gecikmesi: 30 sn'den başlar, 1 saatte doygunlaşır. */
export function stowRetryDelayMs(attempts: number): number {
  const n = Math.max(0, Math.floor(attempts));
  return Math.min(30_000 * 2 ** n, 3_600_000);
}

/** Bir satır şimdi gönderilmeli mi? (vazgeçilenler ve süresi gelmeyenler hariç) */
export function dueForStowRetry(row: { attempts: number }, lastAttemptAt: Date | string | null, now = Date.now()): boolean {
  if (row.attempts >= MAX_STOW_ATTEMPTS) return false;
  if (!lastAttemptAt) return true;
  return now - new Date(lastAttemptAt).getTime() >= stowRetryDelayMs(row.attempts);
}

/**
 * Hata yeniden denenebilir mi?
 * - "reddetti": PACS nesneyi içerik olarak reddetti (0008,1198 / Failure Reason)
 *   — yeniden denemek aynı cevabı verir; DEĞİL.
 * - 4xx (408/429 hariç): kimlik/adres/yetki sorunu; sabit yeniden deneme faydasız — DEĞİL.
 * - Diğer her şey (ağ, zaman aşımı, 5xx, yapılandırma eksikliği): denenebilir.
 */
/**
 * @deprecated Doğrudan `classifyStowError` (src/lib/stowRetry.ts) kullanın;
 * burada yalnız geriye dönük uyum için duruyor. Eski kural metinde `reddetti`
 * ya da **parantezli** `(4xx)` arıyordu ve 7 kalıcı hatayı kaçırıyordu.
 */
export function isRetryableStowError(message: string): boolean {
  return isRetryableStowErrorV2(message ?? "");
}

export interface QueueRowView {
  id: number;
  kind: string;
  studyUid: string;
  fileName: string;
  attempts: number;
  lastError: string;
  lastAttemptAt: Date | string | null;
  createdAt: Date | string;
  owner: string;
}

/** Yönetim ekranına/liste ucuna giden satır: asla payload içermez. */
export function publicRow(r: QueueRowView) {
  return {
    id: r.id,
    kind: r.kind,
    studyUid: r.studyUid,
    fileName: r.fileName,
    attempts: r.attempts,
    lastError: r.lastError,
    lastAttemptAt: r.lastAttemptAt,
    createdAt: r.createdAt,
    owner: r.owner,
    exhausted: r.attempts >= MAX_STOW_ATTEMPTS,
  };
}
