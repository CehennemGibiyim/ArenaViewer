/**
 * Ortak kuyruk yürütücüsü (f-batch kalanı): **tek tur döngüsü + tek deneme politikası**.
 *
 * Neden: projede iki kuyruk var ve ikisi de "bir turda N öge dene, başarılıyı işle,
 * başarısızı say + yeniden dene" işini **ayrı ayrı** yazmıştı:
 *
 *  - `batch_import_queue` (toplu içe aktarma, `batchImport.ts`)
 *  - `stow_queue` (PACS'a geri gönderim, `stowQueue.ts`)
 *
 * Kopyalanmış iki döngü birinde düzeltilen hatanın diğerinde kalmasına yol açar
 * (bu projede tam bu sınıf hata daha önce yaşandı: `cronAuth`'un ayrı modüle
 * çıkarılma gerekçesi). Bu modül **kararı** ortaklaştırır; kuyruğa özgü farklar
 * (hangi hata yeniden denenir, backoff tabanı, vazgeçme eşiği) bir **politika
 * nesnesiyle** dışarıdan verilir — yani mevcut davranış **değişmez**.
 *
 * Dürüstlük kuralları (testle kilitli):
 *  - Politika **varsayılan olarak yoktur**: her çağıran kendi politikasını açıkça
 *    verir; yanlışlıkla "her hata yeniden denenebilir" varsayımına düşülmez.
 *  - `verdict` üç durum döner: `ok`, `retry` (deneme sayacı artar), `give-up`
 *    (vazgeçildi — sayaç artmaz, kullanıcıya **görünür** kalır, sessiz silme yok).
 *  - Bir ögenin hatası turu **durdurmaz**: kalan ögeler denenir (tek bozuk dosya
 *    tüm kuyruğu kilitlemez).
 *  - Duraklatma (`shouldStop`) yalnız **öge sınırında** uygulanır; yarıda kalan
 *    öge için "gönderildi" denmez.
 *  - Tur sonucu sayaçlarla **gerçek denemelerden** hesaplanır; tahmin yok.
 */

/** Kuyruğa özgü yeniden deneme politikası. */
export interface RetryPolicy {
  /** Politika adı (denetim/günlük satırında görünür). */
  name: string;
  /** Hata yeniden denenebilir mi? İçerik reddi/4xx → false. */
  isRetryable: (error: string) => boolean;
  /** Kaçıncı denemeden sonra vazgeçilir. */
  maxAttempts: number;
  /** `attempts` denemeden sonra beklenecek süre (ms). */
  delayMs: (attempts: number) => number;
}

export type QueueOutcome = "ok" | "retry" | "give-up";

/** Tek ögenin kaderini belirler — **saf** karar, yan etki yok. */
export function verdict(
  policy: RetryPolicy,
  item: { attempts: number },
  error: string | null,
): QueueOutcome {
  if (error === null) return "ok";
  if (!policy.isRetryable(error)) return "give-up";
  // Denemeler bu turdan ÖNCEKİ sayıdır: bu turda yapılan deneme dahil edilir.
  return item.attempts + 1 >= policy.maxAttempts ? "give-up" : "retry";
}

export interface RunItem {
  id: number;
  attempts: number;
}

export interface RunReport<T extends RunItem> {
  /** Kaç öge denendi (plan dışında kalan yok). */
  tried: number;
  /** Başarılı ögeler. */
  ok: T[];
  /** Yeniden denenecekler (sayaç artırılır). */
  retried: T[];
  /** Vazgeçilenler (sayaç artmaz, kuyrukta görünür kalır). */
  gaveUp: T[];
  /** Deneme sırasında fırlayan beklenmeyen istisnalar (politika dışı). */
  crashed: { item: T; error: string }[];
  /** `shouldStop` nedeniyle denenmeyen ögeler (sıra korunur). */
  skipped: T[];
  /** Tur erken bitti mi (duraklatma istendi). */
  stopped: boolean;
  /** Sonraki tur için öneri: yeniden deneneceklerin en erken zamanı. */
  nextDueAt: number | null;
  /** Tek satırlık özet (günlük/toast). */
  summary: string;
}

/**
 * Bir turu yürütür.
 *
 * `run` ögeyi işler: **`null` → başarı**, **metin → o metinle sınıflandırma**.
 * `run` istisna fırlatırsa tur **durmaz**; mesaj hataya çevrilir ve öge ayrıca
 * `crashed` listesine yazılır — böylece "işlendi" gibi görünen ama sözleşmeyi
 * bozan bir çağıran sessizce yutulmaz.
 */
export async function runQueueRound<T extends RunItem>(
  items: T[],
  policy: RetryPolicy,
  handlers: {
    run: (item: T) => Promise<string | null>;
    /** Öge başarılıysa (kaydı sil/işaretle). */
    onOk?: (item: T) => Promise<void>;
    /** Yeniden denenecekse (sayaç + son hata + son deneme zamanı). */
    onRetry?: (item: T, error: string, nextDueAt: number) => Promise<void>;
    /** Vazgeçildiyse (sayaç artmaz; durum görünür kalır). */
    onGiveUp?: (item: T, error: string) => Promise<void>;
    /** Her ögeden sonra: `true` dönerse tur durur (kalanlar `skipped`). */
    shouldStop?: () => boolean;
    now?: () => number;
  },
): Promise<RunReport<T>> {
  const now = handlers.now ?? (() => Date.now());
  const ok: T[] = [];
  const retried: T[] = [];
  const gaveUp: T[] = [];
  const crashed: { item: T; error: string }[] = [];
  const skipped: T[] = [];
  let stopped = false;
  let tried = 0;
  let nextDueAt: number | null = null;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (handlers.shouldStop?.()) {
      skipped.push(...items.slice(i));
      stopped = true;
      break;
    }
    tried++;
    let error: string | null = null;
    try {
      error = await handlers.run(item);
    } catch (e) {
      // `run` sözleşmeyi bozdu (fırlattı): hata metnine çevir, tur devam etsin —
      // ama bunu `crashed` olarak raporla ki sessizce "denendi" sayılmasın.
      const msg = e instanceof Error ? e.message : String(e);
      crashed.push({ item, error: msg });
      // Sözleşme ihlali metni de normal sınıflandırmadan geçer: yeniden denenebilir
      // sayılırsa `retry` olur (deneme sayacı artar, `maxAttempts`'ta durur) ve
      // raporda **ayrıca** `crashed` altında görünür — sessizce yutulmaz.
      error = msg;
    }
    const outcome = verdict(policy, item, error);
    if (outcome === "ok") {
      // Defter tutma hatası (ör. başka worker kilidi kaptı) **tur durdurmaz** ama
      // başarı sayılmaz da: öge `crashed` altına yazılır, `ok` listesine girmez.
      try {
        await handlers.onOk?.(item);
        ok.push(item);
      } catch (e) {
        crashed.push({ item, error: e instanceof Error ? e.message : String(e) });
      }
      continue;
    }
    const msg = error ?? "";
    if (outcome === "retry") {
      const due = now() + Math.max(0, policy.delayMs(item.attempts + 1));
      nextDueAt = nextDueAt === null ? due : Math.min(nextDueAt, due);
      try {
        await handlers.onRetry?.(item, msg, due);
      } catch (e) {
        crashed.push({ item, error: e instanceof Error ? e.message : String(e) });
      }
      retried.push(item);
    } else {
      try {
        await handlers.onGiveUp?.(item, msg);
      } catch (e) {
        crashed.push({ item, error: e instanceof Error ? e.message : String(e) });
      }
      gaveUp.push(item);
    }
  }

  const summary = buildSummary(policy, { tried, ok: ok.length, retried: retried.length, gaveUp: gaveUp.length, crashed: crashed.length, skipped: skipped.length });
  return { tried, ok, retried, gaveUp, crashed, skipped, stopped, nextDueAt, summary };
}

function buildSummary(
  policy: RetryPolicy,
  a: { tried: number; ok: number; retried: number; gaveUp: number; crashed: number; skipped: number },
): string {
  if (a.tried === 0) return `${policy.name}: turda denenecek öge yok.`;
  const parts = [`${a.ok}/${a.tried} başarılı`];
  if (a.retried) parts.push(`${a.retried} yeniden denenecek`);
  if (a.gaveUp) parts.push(`${a.gaveUp} vazgeçildi`);
  if (a.crashed) parts.push(`${a.crashed} beklenmeyen hata`);
  if (a.skipped) parts.push(`${a.skipped} sonraki tura bırakıldı`);
  return `${policy.name}: ${parts.join(", ")}.`;
}

/**
 * Ögeleri yeniden deneme zamanına göre süzer — iki kuyruğun `dueFor…Retry`
 * fonksiyonları aynı sözleşmeyi taşıdığı için ortak kapı burada.
 */
export function dueItems<T extends RunItem & { lastAttemptAt: Date | string | null }>(
  items: T[],
  policy: RetryPolicy,
  now = Date.now(),
): T[] {
  return items.filter((it) => {
    if (it.attempts >= policy.maxAttempts) return false;
    if (!it.lastAttemptAt) return true;
    return now - new Date(it.lastAttemptAt).getTime() >= policy.delayMs(it.attempts);
  });
}

/**
 * İki kuyruğun **mevcut** politikalarını ortak sözleşmeye bağlar.
 *
 * Burada yeni kural **uydurulmaz**: her politika kuyruğun kendi modülündeki
 * gerçek fonksiyonları ve sabitlerini kullanır. Amaç yalnız döngüyü
 * ortaklaştırmak; davranış birebir aynı kalır.
 *
 * `batchImport` politikası: `isRetryableBatchError`, `MAX_BATCH_ATTEMPTS`,
 * `batchRetryDelayMs` (20 sn × 2ⁿ, 10 dk tavan).
 * `stow` politikası: `isRetryableStowError`, `MAX_STOW_ATTEMPTS`,
 * `stowRetryDelayMs` (30 sn × 2ⁿ, 1 saat tavan).
 */
export function batchImportPolicy(p: {
  isRetryable: (m: string) => boolean;
  maxAttempts: number;
  delayMs: (n: number) => number;
}): RetryPolicy {
  return { name: "Toplu içe aktarma", ...p };
}

export function stowPolicy(p: {
  isRetryable: (m: string) => boolean;
  maxAttempts: number;
  delayMs: (n: number) => number;
}): RetryPolicy {
  return { name: "PACS gönderim kuyruğu", ...p };
}
