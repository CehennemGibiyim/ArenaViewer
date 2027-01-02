/**
 * Paylaşım bağlantısı **kurum politikası** (f-share) — saf karar katmanı.
 *
 * Neden: erişim kodu bugüne kadar **isteğe bağlıydı**; kurum "kodsuz bağlantı
 * açılmasın" veya "en fazla 7 gün geçerli olsun" diyemiyordu. Bu modül politikayı
 * tanımlar ve paylaşım oluşturma isteğinin politikaya uyup uymadığını söyler.
 *
 * Dürüst sınırlar:
 *  - Kod tek faktördür (6 hane, en fazla 5 deneme/15 dk kilidi). Politikayı
 *    zorunlu kılmak **kimlik doğrulaması değildir**: kodu bilen açar.
 *  - Politika yalnız **yeni** bağlantılara uygulanır; mevcut bağlantılar geriye
 *    dönük kapatılmaz (gerekirse yönetici tek tek kapatır).
 *  - TTL tavanı yalnız izinli süre listesini daraltır (24/72/168/720 saat).
 *  - Görüntüleme tavanı varken **sınırsız** bağlantı da açılmaz: tavan ayarı
 *    yalnız sonlu limitleri sınırlasaydı boş bırakmak tavanı atlatırdı.
 *  - **Bağlantı düzeyi kod zorunluluğu** (`requireCode` isteği) kurum
 *    politikasına eklenebilir ama onu **gevşetemez**: bağlantı `false` istese
 *    bile kurum zorunlu tutuyorsa kod yine zorunludur.
 */

import { SHARE_TTL_HOURS } from "./share";

export interface SharePolicy {
  /** Yeni bağlantılarda erişim kodu zorunlu mu? */
  requireCode: boolean;
  /** İzin verilen en uzun geçerlilik (saat) — izinli listeden. */
  maxTtlHours: number;
  /**
   * Yeni bağlantılarda görüntüleme limitinin kurum tavanı (`null` = tavan yok,
   * link başına 1–1000 ya da sınırsız seçilebilir). Tavan varken sınırsız
   * bağlantı da reddedilir.
   */
  maxViewsCap: number | null;
}

export const SHARE_POLICY_KEY = "share.policy";
export const SHARE_POLICY_DEFAULT: SharePolicy = { requireCode: false, maxTtlHours: 720, maxViewsCap: null };

const TTL_OPTIONS = SHARE_TTL_HOURS as readonly number[];

/** İzinli görüntüleme tavanları (link başına üst sınır 1000'dir; ötesi zaten tavandır). */
export const SHARE_POLICY_VIEW_CAPS = [1, 3, 5, 10, 25, 100] as readonly number[];

const asBool = (v: unknown): boolean => v === true || v === "true" || v === 1 || v === "1";

/** Ham ayar (JSON metni, nesne ya da boş) → geçerli politika; bozuksa varsayılan. */
export function parseSharePolicy(raw: unknown): SharePolicy {
  let obj: unknown = raw;
  if (typeof raw === "string") {
    if (!raw.trim()) return { ...SHARE_POLICY_DEFAULT };
    try {
      obj = JSON.parse(raw);
    } catch {
      return { ...SHARE_POLICY_DEFAULT };
    }
  }
  if (!obj || typeof obj !== "object") return { ...SHARE_POLICY_DEFAULT };
  const o = obj as Record<string, unknown>;
  const ttl = Number(o.maxTtlHours);
  const cap = o.maxViewsCap === null || o.maxViewsCap === undefined ? null : Number(o.maxViewsCap);
  return {
    requireCode: asBool(o.requireCode),
    maxTtlHours: TTL_OPTIONS.includes(ttl) ? ttl : SHARE_POLICY_DEFAULT.maxTtlHours,
    maxViewsCap: cap !== null && SHARE_POLICY_VIEW_CAPS.includes(cap) ? cap : null,
  };
}

export function serializeSharePolicy(p: SharePolicy): string {
  return JSON.stringify({ requireCode: p.requireCode, maxTtlHours: p.maxTtlHours, maxViewsCap: p.maxViewsCap ?? null });
}

/** Ayar yazımı için doğrulama: geçersiz TTL **sessizce kırpılmaz**, reddedilir. */
export function validateSharePolicy(input: unknown): { ok: true; policy: SharePolicy } | { ok: false; error: string; code: string } {
  if (!input || typeof input !== "object") {
    return { ok: false, error: "Politika nesnesi gerekli", code: "gecersiz" };
  }
  const o = input as Record<string, unknown>;
  if (o.requireCode !== undefined && typeof o.requireCode !== "boolean") {
    return { ok: false, error: "requireCode mantıksal değer olmalı", code: "gecersiz" };
  }
  const ttl = Number(o.maxTtlHours ?? SHARE_POLICY_DEFAULT.maxTtlHours);
  if (!TTL_OPTIONS.includes(ttl)) {
    return {
      ok: false,
      error: `maxTtlHours şunlardan biri olmalı: ${TTL_OPTIONS.join(", ")}`,
      code: "gecersiz-sure",
    };
  }
  // Görüntüleme tavanı: yok (undefined/null) ya da izinli listeden biri olmalı;
  // liste dışı değer sessizce "tavan yok"a düşürülmez, reddedilir.
  let maxViewsCap: number | null = null;
  if (o.maxViewsCap !== undefined && o.maxViewsCap !== null) {
    const cap = Number(o.maxViewsCap);
    if (!SHARE_POLICY_VIEW_CAPS.includes(cap)) {
      return {
        ok: false,
        error: `maxViewsCap şunlardan biri ya da null olmalı: ${SHARE_POLICY_VIEW_CAPS.join(", ")}`,
        code: "gecersiz-tavan",
      };
    }
    maxViewsCap = cap;
  }
  return { ok: true, policy: { requireCode: o.requireCode === true, maxTtlHours: ttl, maxViewsCap } };
}

export interface ShareCreateInput {
  /** Normalize edilmiş erişim kodu (yoksa null). */
  accessCode: string | null;
  ttlHours: number;
  /** Çözümlenmiş link görüntüleme limiti (null/undefined = sınırsız). */
  maxViews?: number | null;
  /**
   * Bağlantı düzeyi kod zorunluluğu isteği. `true` ise bu bağlantı kod
   * istemek **zorunda** (kurum politikası izin verse bile). `false`/yok =
   * kurum politikasına bırakılır; kurum zorunluluğunu **kaldıramaz**.
   */
  requireCode?: boolean;
}

/** Etkin kod zorunluluğu: kurum politikası ya da bağlantı düzeyi istek. */
export function shareRequiresCode(policy: SharePolicy, perLink: boolean | undefined): boolean {
  return policy.requireCode || perLink === true;
}

/** Yeni bağlantı isteği politikaya uyuyor mu? Uymuyorsa Türkçe hata + kod. */
export function sharePolicyError(
  policy: SharePolicy,
  input: ShareCreateInput,
): { error: string; code: string } | null {
  const ttl = Number(input.ttlHours);
  if (!Number.isFinite(ttl) || !TTL_OPTIONS.includes(ttl)) {
    return { error: `Süre şunlardan biri olmalı: ${TTL_OPTIONS.join(", ")} saat`, code: "gecersiz-sure" };
  }
  if (ttl > policy.maxTtlHours) {
    return {
      error: `Kurum politikası en fazla ${policy.maxTtlHours} saatlik bağlantıya izin veriyor (istenen ${ttl} saat).`,
      code: "sure-politika",
    };
  }
  if (shareRequiresCode(policy, input.requireCode) && !input.accessCode) {
    return {
      error:
        input.requireCode === true && !policy.requireCode
          ? "Bu bağlantı kod korumalı isteniyor; 6 haneli kod girin."
          : "Kurum politikası bu bağlantıda erişim kodunu zorunlu tutuyor; 6 haneli kod girin.",
      code: "kod-zorunlu",
    };
  }
  const cap = policy.maxViewsCap ?? null;
  if (cap !== null) {
    const mv = input.maxViews ?? null;
    if (mv === null) {
      return {
        error: `Kurum politikası en fazla ${cap} görüntülemeye izin veriyor; sınırsız bağlantı açılamaz, bir limit seçin.`,
        code: "goruntuleme-politika",
      };
    }
    if (mv > cap) {
      return {
        error: `Kurum politikası en fazla ${cap} görüntülemeye izin veriyor (istenen ${mv}).`,
        code: "goruntuleme-politika",
      };
    }
  }
  return null;
}

/** Arayüz/denetim için tek satır özet. */
export function sharePolicySummary(p: SharePolicy): string {
  const cap = p.maxViewsCap ?? null;
  return `Kod ${p.requireCode ? "zorunlu" : "isteğe bağlı"} · en fazla ${p.maxTtlHours} saat (${Math.round(p.maxTtlHours / 24)} gün) · görüntüleme ${cap === null ? "tavansız" : `tavanı ${cap}`}`;
}
