/**
 * Şablon endikasyon sözlüğü ve seçim listeleri (r-template).
 *
 * Neden: şablonlar zaten `indication` alanı taşıyordu ama serbest metindi —
 * aynı endikasyon "Akut inme", "akut inme " ve "AKUT İNME" olarak üç gruba
 * düşüyor, hekim de liste yerine ezberden yazıyordu. Bu modül:
 *
 *  - modalite + gövde bölgesine göre **önerilen endikasyon listesini** verir
 *    (kuruma özel metinler listeye eklenebilir, silinmez),
 *  - endikasyonu normalize eder ve **sessiz kırpma yapmaz**: 120 karakteri aşan
 *    metin reddedilir,
 *  - şablonları endikasyona göre **kararlı sırayla** gruplar (önerilenler önce,
 *    sonra alfabetik özel metinler, en sonda endikasyonsuzlar).
 *
 * Dürüst sınır: bu sözlük **RSNA RadReport/ACR seçim listeleri değildir**;
 * onların lisansı/kurum onayı gerekir. Buradaki metinler projenin kendi
 * şablonlarından türetilmiş yerel etiketlerdir, klinik sınıflama değildir.
 */
export const INDICATION_MAX = 120;

export interface TemplateLike {
  id: number | string;
  name?: string;
  modality?: string;
  bodyPart?: string;
  indication?: string;
  protocol?: string;
}

/** Modalite/bölge bazlı öneri listeleri. Metinler yereldir (RadReport değil). */
const PICKS: { modality: string; bodyParts: string[] | null; indications: string[] }[] = [
  { modality: "CT", bodyParts: ["BEYİN"], indications: [
    "Genel/değerlendirme", "Akut nörolojik defisit / kanama şüphesi", "Akut inme", "Tümör/Enfeksiyon/Plazma hattı araştırma",
  ] },
  { modality: "CT", bodyParts: ["TORAKS"], indications: [
    "Genel/değerlendirme", "Nodül takibi / tarama", "Akut solunum semptomları", "Pulmoner emboli şüphesi", "Tümör evreleme / takip",
  ] },
  { modality: "CT", bodyParts: ["KAR", "ABDOMEN"], indications: [
    "Genel/değerlendirme", "Karaciğer lezyonu/takip", "Akut karın / apandisit şüphesi", "Onkolojik evreleme",
  ] },
  { modality: "CT", bodyParts: ["BÖBREK"], indications: ["Renal kolik / taş taraması", "Hematüri", "Genel/değerlendirme"] },
  { modality: "CT", bodyParts: ["KEMİK", "EKSTREMİTE", "OMURGA"], indications: ["Travma / kırık şüphesi", "Onkolojik evreleme", "Genel/değerlendirme"] },
  { modality: "MR", bodyParts: ["BEYİN"], indications: [
    "Genel/değerlendirme", "Akut inme / ensefalopati", "Tümör/Enfeksiyon/Plazma hattı araştırma", "Demiyelinizan hastalık",
  ] },
  { modality: "MR", bodyParts: ["BOYUN"], indications: ["Boyun ağrısı / radyopati", "Radikülopati / myelopati", "Travma"] },
  { modality: "MR", bodyParts: ["DİZ", "EKLEM"], indications: ["Mekanik semptom / travma", "Spor yaralanması", "Postoperatif değerlendirme"] },
  { modality: "MR", bodyParts: ["KAR"], indications: ["Karaciğer lezyonu/takip", "Genel/değerlendirme", "Onkolojik evreleme"] },
  { modality: "MR", bodyParts: ["PROSTAT"], indications: ["Yükselen PSA / prostat kanseri taraması", "Biyopsi öncesi değerlendirme", "Aktif izlem"] },
  { modality: "MR", bodyParts: ["PELVIS"], indications: ["Jinekolojik araştırma", "Pelvik ağrı / adneks", "Onkolojik evreleme"] },
  { modality: "MR", bodyParts: ["ANGIO"], indications: ["Vasküler/ailevi endikasyon", "İnme / vaskülit"] },
  { modality: "US", bodyParts: ["KAR"], indications: ["Karaciğer enzimi yüksekliği / genel", "Safra yolu patolojisi", "Onkolojik takip"] },
  { modality: "US", bodyParts: ["BÖBREK"], indications: ["Renal kolik / hematüri", "Obstrüksiyon takibi", "Genel/değerlendirme"] },
  { modality: "US", bodyParts: ["BOYUN"], indications: ["Tiroid nodülü / takip", "Boyun kitlesi", "Lenfadenopati"] },
  { modality: "US", bodyParts: ["PELVIS"], indications: ["Pelvik ağrı / adneks", "Gebelik dışı kanama", "Takip"] },
  { modality: "US", bodyParts: ["KALP"], indications: ["Kalp yetmezliği / fonksiyon ölçümü", "Üfürüm değerlendirmesi", "Perikardiyal sıvı"] },
  { modality: "US", bodyParts: ["VEN"], indications: ["Derin ven trombozu şüphesi", "Vasküler erişim değerlendirmesi"] },
  { modality: "MG", bodyParts: ["MEME"], indications: ["Tarama / rutin", "Kitle / meme şikâyeti", "Yoğun doku / ek değerlendirme"] },
  { modality: "NM", bodyParts: null, indications: ["Onkolojik/hipermetabolik araştırma", "Tedavi yanıtı değerlendirmesi"] },
  { modality: "CR", bodyParts: ["TORAKS"], indications: ["Genel/ön değerlendirme", "PA ile birlikte değerlendirme", "Enfeksiyon takibi"] },
  { modality: "DX", bodyParts: ["EKSTREMİTE"], indications: ["Travma / akut ağrı", "Kontrol/takip", "Postoperatif değerlendirme"] },
];

/** Modalite için genel öneriler (bölge eşleşmese de gösterilir). */
const GENERIC: Record<string, string[]> = {
  CT: ["Genel/değerlendirme", "Tümör evreleme / takip", "Travma"],
  MR: ["Genel/değerlendirme", "Tümör/Enfeksiyon/Plazma hattı araştırma", "Travma"],
  US: ["Genel/değerlendirme", "Ağrı / akut semptom", "Takip"],
  MG: ["Tarama / rutin"],
  NM: ["Onkolojik/hipermetabolik araştırma"],
  CR: ["Genel/ön değerlendirme"],
  DX: ["Travma / akut ağrı"],
};

/**
 * Karşılaştırma anahtarı: büyük/küçük harf, Türkçe i/ı ve boşluk farkı
 * eşleşmeyi bozmaz. `toLocaleLowerCase("tr-TR")` tek başına yetmez: ASCII "I"
 * Türkçede "ı" olur ("ENDIKASYON" → "endıkasyon"), kullanıcının yazdığı
 * "endikasyon" ile eşleşmez. Bu yüzden İ/I/ı önce "i"ye katlanır.
 */
export function indicationKey(v: unknown): string {
  return String(v ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[İIı]/g, "i")
    .toLowerCase();
}

export type IndicationError = { ok: false; code: "cok-uzun"; error: string };
export type IndicationOk = { ok: true; value: string };

/** Endikasyonu normalize eder; **kırpma yok** — 120 karakteri aşan metin reddedilir. */
export function normalizeIndication(v: unknown): IndicationOk | IndicationError {
  const text = String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  if (text.length > INDICATION_MAX) {
    return { ok: false, code: "cok-uzun", error: `Endikasyon en fazla ${INDICATION_MAX} karakter olabilir.` };
  }
  return { ok: true, value: text };
}

/** Kurum kataloğundan gelen giriş (r-template yönetim ekranı). Yapısal tip: döngüsel import yok. */
export interface InstitutionPick {
  modality: string;
  bodyPart: string;
  label: string;
}

/**
 * Öneri listesi: bölgeye özel maddeler → modalite geneli → **kurum kataloğu**
 * (bölgeye özel olanlar önce, sonra modalite geneli; alfabetik) → veride geçen
 * özel metinler (alfabetik). Yinelenenler anahtara göre atılır, ilk yazım korunur.
 */
export function indicationPicks(
  rows: TemplateLike[],
  modality: string,
  bodyPart = "",
  institution: InstitutionPick[] = [],
): string[] {
  const mod = modality.trim().toUpperCase();
  const part = bodyPart.trim().toUpperCase();
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (v: string) => {
    const k = indicationKey(v);
    if (!k || seen.has(k)) return;
    seen.add(k);
    out.push(v);
  };
  for (const p of PICKS) {
    if (p.modality !== mod) continue;
    if (p.bodyParts && !p.bodyParts.includes(part)) continue;
    p.indications.forEach(push);
  }
  for (const g of GENERIC[mod] ?? []) push(g);
  // Kurum kataloğu: bölgeye özel girişler önce, sonra modalite geneli.
  institution
    .filter((e) => String(e.modality ?? "").toUpperCase() === mod)
    .filter((e) => !e.bodyPart || e.bodyPart.toUpperCase() === part)
    .sort((a, b) => {
      const sa = a.bodyPart ? 0 : 1;
      const sb = b.bodyPart ? 0 : 1;
      if (sa !== sb) return sa - sb;
      return a.label.localeCompare(b.label, "tr");
    })
    .forEach((e) => push(e.label));
  const extra = rows
    .filter((r) => (r.modality ?? "").toUpperCase() === mod)
    .map((r) => (r.indication ?? "").trim())
    .filter((v) => v.length > 0)
    .sort((a, b) => a.localeCompare(b, "tr"));
  extra.forEach(push);
  return out;
}

export interface TemplateFilter {
  modality?: string;
  bodyPart?: string;
  indication?: string;
  q?: string;
  /** Verilirse favoriler listenin başına alınır (göreli sıra korunur). */
  favorites?: readonly string[];
  /** Yalnız favoriler listelenir (favorites ile birlikte). */
  favoritesOnly?: boolean;
}

/** Şablon süzgeci (saf): modalite/bölge/endikasyon/arama. Boş alan = süzgeç yok. */
export function filterTemplates<T extends TemplateLike>(rows: T[], f: TemplateFilter): T[] {
  const mod = (f.modality ?? "").trim().toUpperCase();
  const part = (f.bodyPart ?? "").trim().toUpperCase();
  const ind = indicationKey(f.indication);
  const q = indicationKey(f.q);
  const favSet = f.favorites ? new Set(f.favorites.map((x) => String(x))) : null;
  const filtered = rows.filter((t) => {
    if (f.favoritesOnly && !(favSet && favSet.has(String(t.id)))) return false;
    if (mod && (t.modality ?? "").toUpperCase() !== mod) return false;
    if (part && (t.bodyPart ?? "").toUpperCase() !== part) return false;
    if (ind && indicationKey(t.indication) !== ind) return false;
    if (q) {
      const hay = [t.name, t.bodyPart, t.indication, t.protocol].join(" ");
      if (!indicationKey(hay).includes(q)) return false;
    }
    return true;
  });
  if (!favSet) return filtered;
  const favs: T[] = [];
  const rest: T[] = [];
  for (const t of filtered) (favSet.has(String(t.id)) ? favs : rest).push(t);
  return [...favs, ...rest];
}

export interface IndicationGroup {
  indication: string;
  count: number;
  ids: Array<number | string>;
}

export const NO_INDICATION_LABEL = "Endikasyon belirtilmemiş";

/**
 * Endikasyona göre gruplama: önerilen sıra → özel metinler alfabetik → adsızlar
 * en sonda. Sıfır satırlı gruplar döndürülmez (boş başlık gürültüsü yok).
 */
export function groupByIndication<T extends TemplateLike>(rows: T[], picks: string[] = []): IndicationGroup[] {
  const order: string[] = [];
  const seen = new Set<string>();
  for (const p of picks) {
    const k = indicationKey(p);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    order.push(k);
  }
  const map = new Map<string, { label: string; ids: Array<number | string> }>();
  for (const r of rows) {
    const k = indicationKey(r.indication);
    const cur = map.get(k);
    if (cur) cur.ids.push(r.id);
    else {
      const label = k ? String(r.indication ?? "").replace(/\s+/g, " ").trim() : NO_INDICATION_LABEL;
      map.set(k, { label, ids: [r.id] });
    }
  }
  const sortedKeys = [...map.keys()].sort((a, b) => {
    if (a === "") return 1;
    if (b === "") return -1;
    const ia = order.indexOf(a);
    const ib = order.indexOf(b);
    if (ia !== -1 || ib !== -1) {
      if (ia === -1) return 1;
      if (ib === -1) return -1;
      return ia - ib;
    }
    return (map.get(a)!.label).localeCompare(map.get(b)!.label, "tr");
  });
  return sortedKeys.map((k) => ({ indication: map.get(k)!.label, count: map.get(k)!.ids.length, ids: map.get(k)!.ids }));
}

/** Endikasyon seçim listesinin okunur özeti (panel/uyarı metni). */
export function indicationSummary(groups: IndicationGroup[]): string {
  const withInd = groups.filter((g) => g.indication !== NO_INDICATION_LABEL);
  const total = groups.reduce((a, g) => a + g.count, 0);
  const missing = groups.find((g) => g.indication === NO_INDICATION_LABEL)?.count ?? 0;
  if (total === 0) return "Şablon yok.";
  return `${total} şablon · ${withInd.length} endikasyon${missing ? ` · ${missing} endikasyonsuz` : ""}`;
}
