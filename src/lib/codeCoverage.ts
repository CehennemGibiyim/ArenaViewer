/**
 * Kod eşleme **kapsam raporu** (c-sr-tid1500) — son ölçüm.
 *
 * Neden: TID 1500 belgesinde kod uydurulmaz. `codeMapping.ts` kurumun lisanslı
 * RadLex/SNOMED CT tablosunu okuyup doğrular ve eşlenen terimleri standart kodla
 * yazar; eşlenmeyenler `99ATIKVIEWER` özel şemasında kalır. Ama bugüne kadar
 * hekim **hangi** terimlerin özel kodla çıktığını göremiyordu — yani "PACS'e
 * giden raporda ne kadar standart kod var?" sorusunun cevabı yoktu. Bu modül o
 * cevabı üretir: belge bazında **kod kapsamı**, eşlenmeyen terim listesi ve
 * kurum tablosunun eksik kalan parçaları için **taslak eşleme şablonu**.
 *
 * Dürüstlük kuralları (testle kilitli):
 *  - Kapsam **sayıyla** yazılır; %100 değilse "%100" denmez ve kalan terim adı
 *    adına listelenir (sessiz yuvarlama yok).
 *  - Standart kodlar (DCM/SCT/LN/UCUM/SRT) zaten standarttır; bunlar tablo
 *    gerektirmez ve kapsam paydasına **çevrilebilir** terim olarak girmez —
 *    aksi hâlde tablo hiç yüklenmeden "%60 kapsam" gibi yanıltıcı sayı çıkardı.
 *  - Özel (99ATIKVIEWER) kod kapsam **açığını** temsil eder; eşlendiyse
 *    kazanç, eşlenmediyse eksik olarak raporlanır.
 *  - Taslak şablon yalnız **boş kod kolonlu** satır üretir; kod tahmini/uydurma
 *    yoktur (`RID___` gibi doldurulmuş değer yazılmaz).
 *  - Rapor klinik iddia taşımaz: "standart kod kapsamı" teknik bir olgudur,
 *    kodun doğru kavramı gösterdiğinin kanıtı değildir — bunu açıkça yazar.
 */
import { mapCodeObject, normalizeTerm, type CodeTable, type MappingCode } from "./codeMapping";

/** Kapsam satırının durumu. */
export type CoverageState = "standart" | "eslendi" | "ozel-kaldi" | "bos";

export interface CoverageRow {
  /** Kodun yazıldığı yer: bulgu / bölge / ölçüm türü / birim / başlık. */
  slot: string;
  /** Kodun anlamı (şablondaki Türkçe/İngilizce etiket). */
  meaning: string;
  /** Ölçümde kullanılan kod. */
  scheme: string;
  value: string;
  state: CoverageState;
  /** Kurum tablosunda bulunduysa eşlendiği kod. */
  mappedTo?: string;
  /** Kaç ölçümde geçtiği (ölçüm başına çoklu sayım). */
  occurrences: number;
}

export interface CoverageReport {
  /** Kurum tablosu yüklü mü. */
  tableLoaded: boolean;
  tableSource: string;
  tableAccepted: number;
  tableErrors: string[];
  tableWarnings: string[];
  rows: CoverageRow[];
  /** Tablo gerektiren (özel şemalı) tekil terimler. */
  customTerms: number;
  /** Bunlardan tabloda karşılığı olanlar. */
  mappedTerms: number;
  /** Kapsam yüzdesi — özel terim yoksa 100 (tablo gerekmiyor). */
  coverage: number;
  /** Tek cümlelik dürüst özet (arayüz/toast). */
  summary: string;
  /** Eşlenmeyen özel terimler (adıyla) — kuruma gönderilecek liste. */
  missing: string[];
  /** Kapsam %100 değilse `true`; arayüz uyarı rengini buna göre seçer. */
  partial: boolean;
}

/** Tablo gerektirmeyen standart şemalar. `99ATIKVIEWER` dışındaki her şema standarttır. */
export function isStandardScheme(scheme: string): boolean {
  const s = (scheme ?? "").trim().toUpperCase();
  return s !== "" && s !== "99ATIKVIEWER";
}

interface TermOcc { slot: string; occurrences: number; code: MappingCode; seenAt: Set<string> }

/**
 * Ölçüm listesindeki kodları kapsam raporuna çevirir.
 *
 * Her terim **bir kez** satır olur (yinelenen satır yok); `occurrences` kaç
 * ölçümde kullanıldığını sayar. Eşleme kararı `mapCodeObject` ile verilir —
 * yani **belgede gerçekten yazılan** kodla aynı kural: yalnız özel kodlar
 * değişir, standart kodlar ezilmez.
 */
export function buildCoverageReport(
  measurements: Array<{ finding?: MappingCode; site?: MappingCode; quantity: MappingCode; unit?: string }>,
  table?: CodeTable | null,
): CoverageReport {
  const byKey = new Map<string, TermOcc>();

  const add = (slot: string, code: MappingCode | undefined) => {
    if (!code || !code.value) return;
    // Anahtar **anlamı** da içerir: özel kodlar `atikCode("FINDING", "Nodül")`
    // gibi genel bir `value` + anlam taşır; yalnız value'ya bakmak farklı
    // terimleri tek satıra çökertir (kapsam yanlış hesaplanır).
    const key = `${slot}|${code.scheme}|${code.value}|${code.meaning}`;
    const cur = byKey.get(key);
    if (cur) { cur.occurrences++; return; }
    byKey.set(key, { slot, occurrences: 1, code, seenAt: new Set([normalizeTerm(code.value)]) });
  };

  for (const m of measurements) {
    add("bulgu", m.finding);
    add("bölge", m.site);
    add("ölçüm türü", m.quantity);
  }

  const rows: CoverageRow[] = [];
  const missing: string[] = [];
  let customTerms = 0;
  let mappedTerms = 0;

  for (const occ of byKey.values()) {
    const { code } = occ;
    if (isStandardScheme(code.scheme)) {
      rows.push({ slot: occ.slot, meaning: code.meaning, scheme: code.scheme, value: code.value, state: "standart", occurrences: occ.occurrences });
      continue;
    }
    customTerms++;
    const res = mapCodeObject(code, table ?? null);
    if (res.mapped) {
      mappedTerms++;
      rows.push({
        slot: occ.slot, meaning: code.meaning, scheme: res.code.scheme, value: res.code.value,
        state: "eslendi", mappedTo: `${res.code.scheme}:${res.code.value}`, occurrences: occ.occurrences,
      });
    } else {
      missing.push(code.meaning || code.value);
      rows.push({ slot: occ.slot, meaning: code.meaning, scheme: code.scheme, value: code.value, state: "ozel-kaldi", occurrences: occ.occurrences });
    }
  }

  // Sıra: eşlenmeyen önce (hekimin eyleme geçeceği satırlar), sonra eşlenen, sonra standart.
  const order: Record<CoverageState, number> = { "ozel-kaldi": 0, eslendi: 1, standart: 2, bos: 3 };
  rows.sort((a, b) => order[a.state] - order[b.state] || a.meaning.localeCompare(b.meaning, "tr"));

  const coverage = customTerms === 0 ? 100 : Math.round((mappedTerms / customTerms) * 100);
  const partial = customTerms > 0 && mappedTerms < customTerms;
  const summary = buildSummary({ coverage, customTerms, mappedTerms, table: table ?? null, missing, rows });

  return {
    tableLoaded: Boolean(table && table.accepted > 0),
    tableSource: table?.source ?? "",
    tableAccepted: table?.accepted ?? 0,
    tableErrors: table?.errors ?? [],
    tableWarnings: table?.warnings ?? [],
    rows,
    customTerms,
    mappedTerms,
    coverage,
    summary,
    missing,
    partial,
  };
}

function buildSummary(a: {
  coverage: number; customTerms: number; mappedTerms: number; table: CodeTable | null; missing: string[]; rows: CoverageRow[];
}): string {
  const total = a.rows.reduce((n, r) => n + r.occurrences, 0);
  if (total === 0) return "Belgede kodlanacak terim yok.";
  if (a.customTerms === 0) {
    return `Tüm kodlar standart (${a.rows.length} terim, ${total} kullanım): kurum tablosu gerekmiyor.`;
  }
  if (!a.table || a.table.accepted === 0) {
    return `${a.customTerms} özel (99ATIKVIEWER) terim var, kurum tablosu yüklenmemiş — kapsam %0. Bu terimler standart kod olarak yazılmadı.`;
  }
  if (a.missing.length === 0) {
    return `Kod kapsamı %100: ${a.customTerms} özel terimin tamamı kurum tablosuyla standart koda çevrildi (${a.table.source}).`;
  }
  return `Kod kapsamı %${a.coverage}: ${a.mappedTerms}/${a.customTerms} özel terim eşlendi, ${a.missing.length} terim 99ATIKVIEWER olarak kaldı (${a.table.source}).`;
}

/**
 * Eşlenmeyen terimler için **taslak** kurum eşleme şablonu (CSV).
 *
 * Kod kolonu **boş** bırakılır: kurum kendi lisanslı sözlüğünden doğru kodu
 * yazıp geri yükler. Şablon `parseCodeTable` biçimine uyar (başlık satırı
 * `#` ile yorumlanır), böylece doldurulup doğrudan içe aktarılabilir.
 * Kod **tahmin edilmez**.
 */
export function coverageTemplate(report: CoverageReport): string {
  const head = [
    "# AtıkViewer kurum kod eşleme şablonu",
    "# Kaynak: TID 1500 kapsam raporu; kod kolonu kurumun lisanslı sözlüğünden doldurulur.",
    "# Biçim: anahtar;şema;kod;anlam  (şema: RID | SCT | LN | DCM | UCUM)",
  ];
  if (report.missing.length === 0) {
    head.push("# Eşlenmeyen terim yok — doldurulacak satır bulunmuyor.");
    return head.join("\n");
  }
  const rows = report.missing.map((m) => `${m};;;`); // kod BOŞ — tahmin yok
  return [...head, ...rows].join("\n");
}

/** Raporun CSV çıktısı (denetim/dosya eki). Excel'de Türkçe ayırıcı `;`. */
export function coverageCsv(report: CoverageReport): string {
  const esc = (s: string) => `"${(s ?? "").replace(/"/g, '""')}"`;
  const lines = [
    ["terim", "yer", "durum", "yazılan kod", "şema", "eşlendiği kod", "kullanım"].map(esc).join(";"),
    ...report.rows.map((r) => [
      r.meaning, r.slot,
      r.state === "standart" ? "standart" : r.state === "eslendi" ? "eşlendi" : "özel kaldı",
      r.value, r.scheme, r.mappedTo ?? "", String(r.occurrences),
    ].map(esc).join(";")),
    "",
    esc("kapsam"), esc(`%${report.coverage}`), esc(`${report.mappedTerms}/${report.customTerms} özel terim`),
  ];
  return lines.join("\n");
}

/**
 * Kapsam raporunun **dürüst sınır** notu — arayüzde raporun altında gösterilir.
 * Kapsam yüksek olsa da "kod doğru kavram" iddiası yoktur.
 */
export const COVERAGE_NOTE =
  "Kapsam yalnız “özel kod yerine standart kod yazıldı mı” sorusunu ölçer; yazılan kodun doğru kavramı gösterdiğinin kanıtı değildir. Eşlemenin tıbbi doğruluğu kurumun lisanslı sözlüğüne ve hekim onayına bağlıdır.";
