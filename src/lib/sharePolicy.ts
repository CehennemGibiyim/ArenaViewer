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
 */

import { SHARE_TTL_HOURS } from "./share";

export interface SharePolicy {
  /** Yeni bağlantılarda erişim kodu zorunlu mu? */
  requireCode: boolean;
  /** İzin verilen en uzun geçerlilik (saat) — izinli listeden. */
  maxTtlHours: number;
}

export const SHARE_POLICY_KEY = "share.policy";
export const SHARE_POLICY_DEFAULT: SharePolicy = { requireCode: false, maxTtlHours: 720 };

const TTL_OPTIONS = SHARE_TTL_HOURS as readonly number[];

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
  return {
    requireCode: asBool(o.requireCode),
    maxTtlHours: TTL_OPTIONS.includes(ttl) ? ttl : SHARE_POLICY_DEFAULT.maxTtlHours,
  };
}

export function serializeSharePolicy(p: SharePolicy): string {
  return JSON.stringify({ requireCode: p.requireCode, maxTtlHours: p.maxTtlHours });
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
  return { ok: true, policy: { requireCode: o.requireCode === true, maxTtlHours: ttl } };
}

export interface ShareCreateInput {
  /** Normalize edilmiş erişim kodu (yoksa null). */
  accessCode: string | null;
  ttlHours: number;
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
  if (policy.requireCode && !input.accessCode) {
    return {
      error: "Kurum politikası bu bağlantıda erişim kodunu zorunlu tutuyor; 6 haneli kod girin.",
      code: "kod-zorunlu",
    };
  }
  return null;
}

/** Arayüz/denetim için tek satır özet. */
export function sharePolicySummary(p: SharePolicy): string {
  return `Kod ${p.requireCode ? "zorunlu" : "isteğe bağlı"} · en fazla ${p.maxTtlHours} saat (${Math.round(p.maxTtlHours / 24)} gün)`;
}
