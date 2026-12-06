/**
 * Gövde bölümü → DRL bölgesi eşlemesi (saf, paylaşılan).
 *
 * Neden ayrı modül: eşleme hem tek çalışma panelinde (etkin doz tahmini) hem
 * kurum kalite panosunda kullanılıyor. İki yerde ayrı anahtar listesi tutmak
 * «panelde toraks, panoda abdomen» gibi sessiz tutarsızlık üretirdi.
 *
 * Sıra:
 *  1. **Kurum eşlemeleri** (`dose.regionMap`, radyolog/yönetici kaydeder):
 *     normalize edilmiş `match` metni, gövde bölümü + seri açıklaması + protokol
 *     metninde **geçiyorsa** kazanır. Kurum kendi yazımını («TORAKS DÜŞÜK DOZ
 *     → chest») buradan sabitler; sözlüğü değiştirmeden düzeltebilir.
 *  2. **Sözlük anahtarları** (TR/EN eşanlamlılar, aşağıdaki sıra).
 *  3. Hiçbiri yoksa `null` — **uydurma atama yapılmaz**; panel bunu
 *     «bölgeye eşlenemedi» diye yazar ve kalite panosu bu kayıtları orana almaz.
 *
 * Yalnız iyonlaştırıcı modaliteler (CT/BT) eşlenir: MR/US için DRL kavramı
 * farklıdır, buradaki değerler yanıltıcı olurdu.
 */
import { EFFECTIVE_DOSE_REGIONS, type EffectiveDoseRegion } from "./dose";

/** Ayarlar tablosundaki anahtar (kurum kapsamı `dose.regionMap.<org>`). */
export const REGION_MAP_SETTING_KEY = "dose.regionMap";
export const REGION_MAP_MAX = 50;
export const REGION_MAP_MATCH_MAX = 64;

const REGIONS = new Set<string>(EFFECTIVE_DOSE_REGIONS.map((r) => r.id));
export const isRegionId = (v: unknown): v is EffectiveDoseRegion => typeof v === "string" && REGIONS.has(v);

/** Kurum kapsamlı ayar anahtarı (DRL ile aynı desen). */
export function regionMapSettingKey(org?: string | null): string {
  const clean = (org ?? "").trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "");
  return clean ? `${REGION_MAP_SETTING_KEY}.${clean}` : REGION_MAP_SETTING_KEY;
}

/**
 * Metni karşılaştırmaya hazırlar: büyük/küçük harf, Türkçe diakritik ve
 * noktalama farkı eşleşmeyi bozmasın («BT Toraks», «bt-TORAKS», «Toraks»).
 */
export function normalizeRegionText(s: string | undefined | null): string {
  return (s ?? "")
    .replace(/İ/g, "i").replace(/I/g, "i")
    .toLowerCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/ı/g, "i")
    .replace(/ş/g, "s").replace(/ğ/g, "g")
    .replace(/ü/g, "u").replace(/ö/g, "o").replace(/ç/g, "c")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

/**
 * Sözlük: sıra **önemli**. Birleşik metinlerde daha geniş alan kazanır
 * («TORAKS+ABDOMEN» → abdomen; «PELVIS+ABDOMEN» → pelvis), bu yüzden
 * `abdomen`, `chest`ten önce denenir.
 */
export const REGION_KEYWORDS: { region: EffectiveDoseRegion; keys: string[] }[] = [
  { region: "head", keys: ["beyin", "kafa", "kranyal", "kraniyal", "head", "skull", "serebral", "sinus", "kbb", "orbita", "mastoid"] },
  { region: "neck", keys: ["boyun", "neck", "larenks", "larinks", "tiroid", "servikal yumusak"] },
  { region: "spine", keys: ["omurga", "lomber", "lumbar", "torakal", "vertebra", "spine", "servikal", "cervical", "sakral", "sagittal"] },
  { region: "pelvis", keys: ["pelvis", "pelvik", "pelvic", "kalca"] },
  { region: "abdomen", keys: ["abdomen", "abdominal", "abdomin", "karin", "batin", "batin", "batın", "enterografi", "kolon"] },
  { region: "chest", keys: ["toraks", "thorax", "akciger", "pulmoner", "chest", "gogus", "toraks", "anjiyo pulmoner"] },
];

/** Modalite iyonlaştırıcı mı? `BT` Türkçe kısaltmadır. */
export function isIonizingModality(modality: string | undefined | null): boolean {
  const mod = normalizeRegionText(modality).replace(/\s+/g, "");
  return mod.startsWith("ct") || mod.startsWith("bt");
}

export interface RegionMapEntry {
  /** Normalize edilmiş eşleşme metni (kayıtta normalize hâli tutulur). */
  match: string;
  region: EffectiveDoseRegion;
}

export interface RegionMapSet {
  entries: RegionMapEntry[];
  updatedAt?: string;
  updatedBy?: string;
}

export type RegionMapParse = { ok: true; entries: RegionMapEntry[] } | { ok: false; error: string };

/**
 * İstemciden gelen eşleme listesini doğrular.
 *
 * Kurallar: `match` 2–64 karakter ve normalization sonrası en az 2 harf;
 * bölge bilinen bölgelerden biri; aynı normalize `match` iki kez olamaz
 * (hangisinin kazandığı belirsiz kalmasın); en çok `REGION_MAP_MAX` kayıt.
 * Bozuk gövde sessizce yutulmaz — kullanıcı kaydettiğini sanmasın.
 */
export function parseRegionMapPayload(raw: unknown): RegionMapParse {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object" && Array.isArray((raw as { entries?: unknown }).entries)
      ? ((raw as { entries: unknown[] }).entries)
      : null;
  if (!list) return { ok: false, error: "Gövde beklenen biçimde değil: { entries: [{ match, region }] }" };
  if (list.length > REGION_MAP_MAX) return { ok: false, error: `En çok ${REGION_MAP_MAX} eşleme kaydedilebilir` };

  const out: RegionMapEntry[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (!item || typeof item !== "object") return { ok: false, error: "Eşleme kaydı nesne olmalı" };
    const rec = item as { match?: unknown; region?: unknown };
    if (!isRegionId(rec.region)) {
      return { ok: false, error: `Bilinmeyen bölge: ${String(rec.region ?? "").slice(0, 24) || "(boş)"}` };
    }
    const rawMatch = typeof rec.match === "string" ? rec.match : "";
    if (rawMatch.length > REGION_MAP_MATCH_MAX * 2) return { ok: false, error: "Eşleşme metni çok uzun" };
    const match = normalizeRegionText(rawMatch).slice(0, REGION_MAP_MATCH_MAX);
    if (match.replace(/\s+/g, "").length < 2) return { ok: false, error: "Eşleşme metni en az 2 karakter olmalı" };
    if (seen.has(match)) return { ok: false, error: `Aynı metin iki kez gönderildi: ${rawMatch}` };
    seen.add(match);
    out.push({ match, region: rec.region });
  }
  return { ok: true, entries: out };
}

/** Ayarlardan okunan JSON; bozuk kayıt `null` (panel «eşleme yok» der). */
export function parseRegionMapSetting(raw: string | undefined | null): RegionMapSet | null {
  const text = (raw ?? "").trim();
  if (!text) return null;
  try {
    const obj = JSON.parse(text) as { entries?: unknown; updatedAt?: unknown; updatedBy?: unknown } | unknown[];
    const parsed = parseRegionMapPayload(obj);
    if (!parsed.ok) return null;
    const meta = Array.isArray(obj) ? {} : obj;
    return {
      entries: parsed.entries,
      updatedAt: typeof meta.updatedAt === "string" ? meta.updatedAt : undefined,
      updatedBy: typeof meta.updatedBy === "string" ? meta.updatedBy : undefined,
    };
  } catch {
    return null;
  }
}

export function serializeRegionMap(set: RegionMapSet): string {
  return JSON.stringify({
    version: 1,
    updatedAt: set.updatedAt ?? new Date().toISOString(),
    updatedBy: set.updatedBy ?? "",
    entries: set.entries.map((e) => ({ match: e.match, region: e.region })),
  });
}

/** Eşlemenin nereden geldiği — panel «neden bu bölge» sorusuna cevap verir. */
export type RegionSource = "kurum" | "sozluk" | "yok";

export interface RegionResolution {
  region: EffectiveDoseRegion | null;
  source: RegionSource;
  /** Kurum eşlemesi kazandıysa eşleşen metin. */
  match?: string;
}

/**
 * Çalışma metninden DRL bölgesi.
 *
 * `map` boşsa yalnız sözlük çalışır. Kurum eşlemeleri **sıralı** denenir:
 * ilk eşleşen kazanır, böylece radyolog genel bir kuraldan önce özel bir
 * kuralı üste koyabilir (liste sırası anlamlıdır, panel bunu söyler).
 */
export function resolveRegion(
  input: { modality?: string | null; bodyPart?: string | null; seriesDescription?: string | null; protocolName?: string | null },
  map: RegionMapEntry[] = []
): RegionResolution {
  if (!isIonizingModality(input.modality)) return { region: null, source: "yok" };
  const corpus = normalizeRegionText(
    [input.bodyPart, input.seriesDescription, input.protocolName].filter(Boolean).join(" ")
  );
  if (!corpus) return { region: null, source: "yok" };

  // Kelime sınırı gözetilir: «el» eşlemesi «pelvis» içinde yakalanmaz
  // (kısa metinler yanlış bölgeye çekmesin). Normalleştirme tek boşluk bırakır.
  const padded = ` ${corpus} `;
  for (const entry of map) {
    if (!entry.match) continue;
    if (padded.includes(` ${entry.match} `)) return { region: entry.region, source: "kurum", match: entry.match };
  }

  for (const { region, keys } of REGION_KEYWORDS) {
    if (keys.some((k) => corpus.includes(normalizeRegionText(k)))) return { region, source: "sozluk" };
  }
  return { region: null, source: "yok" };
}

/** Yalnız bölge (geriye dönük kolaylık; panel/kalite aynı yolu kullanır). */
export function regionForStudy(
  modality: string | undefined | null,
  bodyPart: string | undefined | null,
  extra?: { seriesDescription?: string | null; protocolName?: string | null },
  map: RegionMapEntry[] = []
): EffectiveDoseRegion | null {
  return resolveRegion({ modality, bodyPart, ...extra }, map).region;
}

/**
 * Kalite panosu için eşlenemeyen gövde bölümlerini sayar.
 *
 * Neden: kullanıcı «neden oran düşük» sorusunun cevabını görmeli. Liste
 * normalize edilmiş metinle **gruplanır** (aynı bölümün yazım farkları tek
 * satır), en çok görülen önce gelir; ham hasta/çalışma verisi yoktur.
 */
export function unmatchedBodyParts(
  rows: { modality?: string | null; bodyPart?: string | null; seriesDescription?: string | null; protocolName?: string | null }[],
  map: RegionMapEntry[] = [],
  limit = 10
): { label: string; studies: number }[] {
  const counts = new Map<string, { label: string; studies: number }>();
  for (const row of rows) {
    if (!isIonizingModality(row.modality)) continue;
    if (resolveRegion(row, map).region) continue;
    const label = (row.bodyPart ?? "").trim().slice(0, 48) || "(gövde bölümü boş)";
    const key = normalizeRegionText(label) || "(bos)";
    const cur = counts.get(key) ?? { label, studies: 0 };
    cur.studies++;
    counts.set(key, cur);
  }
  return [...counts.values()].sort((a, b) => b.studies - a.studies || a.label.localeCompare(b.label, "tr")).slice(0, limit);
}
