/**
 * BI-RADS (5. baskı) **sözlük** yardımcısı — mamografi bulgu/makro üretimi (a-mg).
 *
 * Neden: panelde yalnız kategori (0–6) seçilebiliyordu; bulgu **tanımlayıcıları**
 * (şekil, kenar, dansite, kalsifikasyon morfolojisi, eşlik eden bulgular)
 * standart sözlükle yazılmıyor, kategori ile tanımlayıcılar arasındaki
 * tutarsızlık görünmüyordu.
 *
 * Bu modül:
 *  - seçilen tanımlayıcılardan **standart terimlerle** Türkçe bulgu cümlesi üretir,
 *  - kategoriye göre **yönetim** satırını (ek görüntüleme / rutin / kısa aralıklı
 *    takip / biyopsi / bilinen malignite) yazar,
 *  - kategori ile tanımlayıcılar **çelişiyorsa uyarı** verir (örn. kategori 2 ama
 *    spiküle kenarlı kitle).
 *
 * DÜRÜST SINIRLAR:
 *  - Kategori **burada atanmaz**; hekim seçer. Modül yalnız tutarlılık uyarır.
 *  - Mamografi/US/MR bulgularının birleşimi ve klinik veri gerekir; tek bulguyla
 *    kategori verilmesi BI-RADS ile uyumlu değildir.
 *  - Terimler BI-RADS 5. baskı sözlüğünün **özetidir**; kurum sözlüğü/çeviri
 *    farkları olabilir. Klinik karar aracı değildir.
 */

export type MassShape = "oval" | "round" | "irregular";
export type MassMargin = "circumscribed" | "obscured" | "microlobulated" | "indistinct" | "spiculated";
export type MassDensity = "high" | "equal" | "low" | "fat";
export type CalcType =
  | "skin" | "vascular" | "coarse" | "popcorn" | "rod" | "round"
  | "amorphous" | "coarseHeterogeneous" | "finePleomorphic" | "fineLinearBranching";
export type Associated = "nippleRetraction" | "skinThickening" | "trabecularThickening" | "axillaryAdenopathy";

export const MASS_SHAPES: Record<MassShape, string> = {
  oval: "oval",
  round: "yuvarlak",
  irregular: "düzensiz",
};
export const MASS_MARGINS: Record<MassMargin, string> = {
  circumscribed: "düzgün sınırlı",
  obscured: "kısmen örtülü",
  microlobulated: "mikrolobüle",
  indistinct: "belirsiz",
  spiculated: "spiküle",
};
export const MASS_DENSITIES: Record<MassDensity, string> = {
  high: "yüksek dansiteli",
  equal: "eş dansiteli",
  low: "düşük dansiteli",
  fat: "yağ dansiteli",
};
export const CALC_TYPES: Record<CalcType, { label: string; suspicious: boolean }> = {
  skin: { label: "cilt kaynaklı kalsifikasyon", suspicious: false },
  vascular: { label: "vasküler kalsifikasyon", suspicious: false },
  coarse: { label: "kaba (makro) kalsifikasyon", suspicious: false },
  popcorn: { label: "patlamış mısır benzeri kalsifikasyon", suspicious: false },
  rod: { label: "çubuk şeklinde sekretoryal kalsifikasyon", suspicious: false },
  round: { label: "yuvarlak kalsifikasyon", suspicious: false },
  amorphous: { label: "amorf kalsifikasyon", suspicious: true },
  coarseHeterogeneous: { label: "kaba heterojen kalsifikasyon", suspicious: true },
  finePleomorphic: { label: "ince pleomorfik kalsifikasyon", suspicious: true },
  fineLinearBranching: { label: "ince lineer/dallanan kalsifikasyon", suspicious: true },
};
export const ASSOCIATED_FEATURES: Record<Associated, string> = {
  nippleRetraction: "meme başı çekintisi",
  skinThickening: "cilt kalınlaşması",
  trabecularThickening: "trabeküler kalınlaşma",
  axillaryAdenopathy: "aksiller lenfadenopati",
};

/** Kategoriye göre standart yönetim satırı (BI-RADS 5. baskı özeti). */
export const BIRADS_MANAGEMENT: Record<string, string> = {
  "0": "Ek görüntüleme (spot/magnifikasyon, US) ve/veya önceki tetkiklerle karşılaştırma gerekir; değerlendirme tamamlanmamıştır.",
  "1": "Negatif; rutin tarama izlemi.",
  "2": "Benign; rutin tarama izlemi.",
  "3": "Muhtemelen benign; kısa aralıklı (genellikle 6 ay) takip önerilir.",
  "4A": "Düşük kuşkulu; doku örneklemesi (biyopsi) önerilir.",
  "4B": "Orta kuşkulu; doku örneklemesi (biyopsi) önerilir.",
  "4C": "Yüksek kuşkulu; doku örneklemesi (biyopsi) önerilir.",
  "5": "Yüksek olasılıkla malign; uygun yönetim doku örneklemesi ve tedavi planıdır.",
  "6": "Biyopsi ile kanıtlanmış malignite; tedavi öncesi/sonrası izlem.",
};

export interface BiradsDescriptorInput {
  /** Sağ/sol + kadran/retroareolar gibi serbest konum. */
  location?: string;
  sizeMm?: number | null;
  mass?: { shape?: MassShape; margin?: MassMargin; density?: MassDensity } | null;
  calc?: CalcType | null;
  associated?: Associated[];
  /** Hekimin seçtiği kategori: "0"–"6" ya da "4A"/"4B"/"4C". */
  category: string;
}

export interface BiradsLexiconResult {
  sentence: string;
  management: string;
  warnings: string[];
  /** Kullanılan tanımlayıcılar (denetim/özet için). */
  descriptors: string[];
}

const CATS = ["0", "1", "2", "3", "4A", "4B", "4C", "4", "5", "6"];

export function normalizeBiradsCategory(v: unknown): string | null {
  const c = String(v ?? "").trim().toUpperCase().replace("BI-RADS", "").trim();
  return CATS.includes(c) ? c : null;
}

const suspiciousMass = (m?: { shape?: MassShape; margin?: MassMargin } | null): boolean =>
  !!m && (m.shape === "irregular" || m.margin === "spiculated" || m.margin === "indistinct" || m.margin === "microlobulated");

/** Seçilen tanımlayıcılardan Türkçe BI-RADS bulgu cümlesi + yönetim + uyarılar. */
export function composeBiradsLexicon(input: BiradsDescriptorInput): BiradsLexiconResult {
  const warnings: string[] = [];
  const descriptors: string[] = [];
  const cat = normalizeBiradsCategory(input.category);
  if (!cat) warnings.push("Kategori geçersiz; 0–6 (ve 4A/4B/4C) arasından seçin.");
  const category = cat ?? input.category;

  const loc = String(input.location ?? "").replace(/\s+/g, " ").trim();
  const size = Number(input.sizeMm);
  const hasSize = Number.isFinite(size) && size > 0;
  if (input.sizeMm !== undefined && input.sizeMm !== null && !hasSize) {
    warnings.push("Boyut pozitif bir sayı olmalı (mm).");
  }
  if (hasSize && size > 200) warnings.push("Boyut 200 mm'den büyük; mm cinsinden girdiğinizi doğrulayın.");

  const parts: string[] = [];
  const m = input.mass;
  const hasMass = !!m && (!!m.shape || !!m.margin || !!m.density);
  if (hasMass) {
    const bits = [
      m?.shape ? MASS_SHAPES[m.shape] : "",
      m?.margin ? MASS_MARGINS[m.margin] : "",
      m?.density ? MASS_DENSITIES[m.density] : "",
    ].filter(Boolean);
    parts.push(`${loc ? `${loc} ` : ""}${hasSize ? `${size} mm çaplı, ` : ""}${bits.join(", ")} kitle`);
    descriptors.push(`kitle: ${bits.join(", ")}`);
  }
  const c = input.calc ? CALC_TYPES[input.calc] : null;
  if (c) {
    parts.push(`${loc && !hasMass ? `${loc} ` : ""}${c.label}${hasSize && !hasMass ? ` (${size} mm)` : ""}`);
    descriptors.push(`kalsifikasyon: ${c.label}`);
  }
  const assoc = (input.associated ?? []).filter((a): a is Associated => a in ASSOCIATED_FEATURES);
  if (assoc.length) {
    parts.push(`eşlik eden bulgu: ${assoc.map((a) => ASSOCIATED_FEATURES[a]).join(", ")}`);
    descriptors.push(`eşlik eden: ${assoc.map((a) => ASSOCIATED_FEATURES[a]).join(", ")}`);
  }

  // ── Tutarlılık uyarıları (kategori vs tanımlayıcı) ──
  const anyFinding = parts.length > 0;
  const suspicious = suspiciousMass(m) || (input.calc ? CALC_TYPES[input.calc].suspicious : false) || assoc.length > 0;
  if (!anyFinding) {
    warnings.push("Tanımlayıcı seçilmedi; cümle yalnız kategoriyi taşır.");
  }
  if (cat === "1" && anyFinding) {
    warnings.push("Kategori 1 (negatif) seçili ama bulgu tanımlayıcısı girildi — çelişki.");
  }
  if (cat === "2" && suspicious) {
    warnings.push("Kategori 2 (benign) seçili ama şüpheli tanımlayıcı var (düzensiz/spiküle kenar, şüpheli kalsifikasyon ya da eşlik eden bulgu).");
  }
  if (cat === "3" && suspicious) {
    warnings.push("Kategori 3 seçili ama şüpheli tanımlayıcı var; BI-RADS'ta genellikle 4 ve üzeri değerlendirilir (hekim kararı).");
  }
  if ((cat === "4A" || cat === "4B" || cat === "4C" || cat === "4" || cat === "5") && anyFinding && !suspicious) {
    warnings.push("Kategori 4/5 seçili ama şüpheli tanımlayıcı girilmedi; kategori gerekçelendirilmeli.");
  }
  if (cat === "0") {
    warnings.push("Kategori 0 = değerlendirme tamamlanmadı; ek görüntüleme olmadan kesin kategori verilmemeli.");
  }
  if (cat === "6") {
    warnings.push("Kategori 6 yalnız biyopsi ile kanıtlanmış malignite içindir.");
  }
  if (!cat && anyFinding) warnings.push("Kategori seçilmedi; yönetim satırı boş kalacak.");

  const sentence = anyFinding ? `${parts.join("; ")}.` : "";
  const management = BIRADS_MANAGEMENT[category] ?? "";
  return { sentence, management, warnings, descriptors };
}

/** Bulgu + kategori + yönetim tek satırda (rapora ekleme için). */
export function biradsReportLine(input: BiradsDescriptorInput): string {
  const r = composeBiradsLexicon(input);
  const cat = normalizeBiradsCategory(input.category);
  const catPart = cat ? ` BI-RADS ${cat}.` : "";
  const mgmt = r.management ? ` Öneri: ${r.management}` : "";
  const body = r.sentence ? ` ${r.sentence}` : "";
  return `Mamografi:${body}${catPart}${mgmt} (Sözlük özeti; hekim doğrulaması gerekir.)`.replace(/\s+/g, " ").trim();
}
