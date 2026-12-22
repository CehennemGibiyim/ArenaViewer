/**
 * Hasta kimlik eşleştirme — **saf** kurallar (r-dose).
 *
 * Neden: kümülatif doz toplamı çalışma kaydındaki hasta numarasına göre
 * gruplanır. Aynı hasta kurumda farklı numaralarla girilmişse (eski
 * numara, yazım farkı, birleşen hasta kayıtları) toplam **bölünür** ve
 * hekim gerçek kümülatif dozu göremez. Bu modül, kullanıcının **açıkça
 * onayladığı** eşleştirmeleri (alias → kanonik numara) çözer.
 *
 * Dürüst sınırlar (bilinçli):
 * - **Otomatik eşleştirme yok.** İsim/doğum tarihi benzerliğiyle birleştirme
 *   yapılmaz: yanlış birleştirme, iki hastanın dozunu tek toplamda gösterip
 *   klinik kararı bozar. Eşleştirme yalnız kullanıcının gerekçeli kaydıyla olur.
 * - Eşleştirme **hasta kimliğini birleştirmez**: `studies.patient_id` ve
 *   `dose_records.patient_id` değişmez; yalnız toplama sırasında aile çözülür
 *   (geri alınabilir, kayıt bozulmaz).
 * - Normalleştirme **yalnız boşluk kırpma**dır. `0012` ile `12` gibi
 *   farklı yazımlar kendiliğinden birleşmez; gerekiyorsa açıkça eşleştirilir
 *   (baştaki sıfır bazı kurumlarda anlamlıdır).
 * - Zincir serbesttir (A→B→C hepsi C'de toplanır) ama **döngü reddedilir**;
 *   veritabanında bozuk bir döngü bulunursa çözüm `cycle: true` döner ve
 *   çağıran birleştirme yapmaz.
 */

export const PATIENT_ID_MAX = 64;
export const ALIAS_REASON_MIN = 3;
export const ALIAS_REASON_MAX = 200;
/** Kurum başına eşleştirme sınırı (yanlış toplu içe aktarmanın önünü keser). */
export const PATIENT_ALIAS_MAX = 200;

export interface PatientAlias {
  /** Eşleştirilen numara (ham, kaydedildiği gibi). */
  alias: string;
  /** Hedef numara; kendisi de başka bir numaraya işaret edebilir (zincir). */
  canonical: string;
  reason?: string;
  createdByName?: string;
  createdAt?: string;
}

const CONTROL = /[\u0000-\u001f\u007f]/;

/** Kimlik metni: kırpılır, kontrol karakteri ve uzunluk denetlenir. */
export function cleanPatientId(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (!s || s.length > PATIENT_ID_MAX) return null;
  if (CONTROL.test(s)) return null;
  return s;
}

/**
 * Hastayı **ayırt etmeyen** numara mı? Boş değer, numara gelmediğinde yazılan `-`,
 * anonimleştirmenin ortak karşılığı (`TR-000000`) ve anonimleştirme araçlarının numara
 * yerine yazdığı sözcük (`ANONIM`, `ANONYMOUS`) birçok hastada aynıdır.
 * Bunlarla gruplama ya da toplu güncelleme farklı kişileri tek hasta sayar.
 */
export function isPlaceholderPatientId(id: string | null | undefined): boolean {
  const s = (id ?? "").trim();
  return s === "" || /^-+$/.test(s) || /^TR-000000(-|$)/.test(s) || /^anon([ıiIİ]m|ym(ous|i[sz]ed)?)?$/i.test(s);
}

export type AliasParse =
  | { ok: true; alias: string; canonical: string; reason: string }
  | { ok: false; error: string };

/**
 * İstemciden gelen eşleştirme isteğini doğrular.
 * Gerekçe **zorunludur**: hasta kimliği birleştirmek denetlenebilir bir iş
 * olmalı; boş gerekçeyle yapılan sessiz birleştirme sonradan açıklanamaz.
 */
export function parseAliasInput(raw: unknown): AliasParse {
  if (!raw || typeof raw !== "object") return { ok: false, error: "Gövde nesne olmalı" };
  const r = raw as Record<string, unknown>;
  const alias = cleanPatientId(r.alias);
  const canonical = cleanPatientId(r.canonical);
  if (!alias) return { ok: false, error: `Eşleştirilecek hasta numarası 1–${PATIENT_ID_MAX} karakter olmalı (kontrol karakteri yok)` };
  if (!canonical) return { ok: false, error: `Hedef hasta numarası 1–${PATIENT_ID_MAX} karakter olmalı (kontrol karakteri yok)` };
  if (alias === canonical) return { ok: false, error: "Bir numara kendisiyle eşleştirilemez" };
  const reason = typeof r.reason === "string" ? r.reason.trim().replace(/\s+/g, " ") : "";
  if (reason.length < ALIAS_REASON_MIN) return { ok: false, error: `Gerekçe en az ${ALIAS_REASON_MIN} karakter olmalı` };
  if (reason.length > ALIAS_REASON_MAX) return { ok: false, error: `Gerekçe en çok ${ALIAS_REASON_MAX} karakter olabilir` };
  return { ok: true, alias, canonical, reason };
}

export interface ResolveResult {
  /** Zincirin sonundaki numara. */
  root: string;
  /** İzlenen adımlar (alias numaraları, sırayla). */
  chain: string[];
  /** Döngü bulunduysa true — bu durumda çağıran birleştirme yapmamalıdır. */
  cycle: boolean;
}

/** Alias zincirini köke kadar izler; döngüde **durur** (sonsuz döngü yok). */
export function resolveCanonical(id: string, aliases: readonly PatientAlias[]): ResolveResult {
  const map = new Map<string, string>();
  for (const a of aliases) {
    const k = a.alias.trim();
    const v = a.canonical.trim();
    if (k && v) map.set(k, v);
  }
  let cur = id.trim();
  const seen = new Set<string>([cur]);
  const chain: string[] = [];
  while (map.has(cur)) {
    const next = map.get(cur)!;
    chain.push(cur);
    if (seen.has(next)) return { root: cur, chain, cycle: true };
    seen.add(next);
    cur = next;
  }
  return { root: cur, chain, cycle: false };
}

export interface PatientFamily {
  root: string;
  /** Kök + köke çıkan tüm numaralar (boşlukları kırpılmış). */
  members: string[];
  cycle: boolean;
}

/**
 * Bir numaranın bilinen ailesi: kök ve köke çıkan tüm alias'lar.
 * Döngü varsa **yalnız o numara** döner (yanlış birleştirme yapmamak için).
 */
export function patientFamily(id: string, aliases: readonly PatientAlias[]): PatientFamily {
  const self = id.trim();
  const base = resolveCanonical(self, aliases);
  if (!self) return { root: base.root, members: [], cycle: base.cycle };
  if (base.cycle) return { root: base.root, members: [self], cycle: true };
  const members = new Set<string>([base.root, self]);
  for (const a of aliases) {
    const k = a.alias.trim();
    if (!k) continue;
    const r = resolveCanonical(k, aliases);
    if (!r.cycle && r.root === base.root) members.add(k);
  }
  return { root: base.root, members: [...members], cycle: false };
}

export type AliasChange = { ok: true } | { ok: false; error: string; code: "cycle" | "limit" };

/**
 * Yeni/değişen eşleştirmeyi mevcut küme üzerinde doğrular.
 * Aynı `alias` zaten varsa **güncelleme** sayılır (sınır onu engellemez).
 * Döngü (A→B ve B→A, ya da zincirin kendine dönmesi) reddedilir.
 */
export function validateAliasChange(
  existing: readonly PatientAlias[],
  input: { alias: string; canonical: string },
): AliasChange {
  const alias = input.alias.trim();
  const canonical = input.canonical.trim();
  const isUpdate = existing.some((a) => a.alias.trim() === alias);
  if (!isUpdate && existing.length >= PATIENT_ALIAS_MAX) {
    return { ok: false, code: "limit", error: `Kurumda en çok ${PATIENT_ALIAS_MAX} eşleştirme tutulabilir` };
  }
  const proposed: PatientAlias[] = [
    ...existing.filter((a) => a.alias.trim() !== alias),
    { alias, canonical },
  ];
  const root = resolveCanonical(alias, proposed);
  if (root.cycle) return { ok: false, code: "cycle", error: "Eşleştirme döngüsü oluşur (A→B→…→A); reddedildi" };
  // Hedef, alias'ın kendisine dönüyorsa da döngüdür.
  if (root.root === alias && (canonical === alias || root.chain.length > 0)) {
    return { ok: false, code: "cycle", error: "Eşleştirme döngüsü oluşur (A→B→…→A); reddedildi" };
  }
  if (resolveCanonical(canonical.trim(), proposed).cycle) {
    return { ok: false, code: "cycle", error: "Hedef numara var olan bir döngünün içinde; önce düzeltilmeli" };
  }
  return { ok: true };
}

export interface AliasSummary {
  /** Toplama katılan kanonik numara (boşlukları kırpılmış). */
  root: string;
  /** Kök dışındaki birleştirilmiş numara sayısı. */
  aliasCount: number;
  merged: boolean;
  cycle: boolean;
}

/** Panelin göstereceği birleştirme özeti (hasta adı taşımaz). */
export function aliasSummary(id: string, aliases: readonly PatientAlias[]): AliasSummary {
  const fam = patientFamily(id, aliases);
  const aliasCount = Math.max(0, fam.members.filter((m) => m !== fam.root).length);
  return { root: fam.root, aliasCount, merged: !fam.cycle && aliasCount > 0, cycle: fam.cycle };
}
