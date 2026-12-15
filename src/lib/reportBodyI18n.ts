/**
 * Rapor gövdesinin çok dilli üretimi (i18n-report-body) — **makine çevirisi yok**.
 *
 * Neden: arayüz 83 dilde çevrili, hasta mektubu TR/EN/DE; ama raporun **gövdesi**
 * (teknik, bulgular, izlenim, öneri) hekimin yazdığı dilde kalıyordu. Yabancı
 * hastaya taburculuk mektubu ya da kurumlar arası paylaşımda bu bir engel.
 *
 * Yanlış çözüm: metni otomatik çevirmek. Radyoloji metninde tek bir yanlış
 * çeviri ("no" ↔ "no evidence of") klinik anlamı ters çevirir. Bu modül bu yüzden
 * **çeviri üretmez**, üç şeyi yapar:
 *
 *  1. **Yapısal çeviri** — bölüm başlıkları, tarih/sayı biçimi, "ek bilgi yok"
 *     gibi şablon metinleri (tıbbi içerik değil) seçilen dilde üretilir.
 *  2. **Kurum sözlüğü uygulaması** — kurum, hekim onaylı `kaynak = karşılık`
 *     cümle/terim tablosunu yükler; gövde metni bu tabloyla **birebir** değişir.
 *     Tabloda olmayan cümle çevrilmez, kaynak dilde kalır ve **işaretlenir**.
 *  3. **Kapsam raporu** — kaç cümlenin çevrildiği, kaçının kaynak dilde kaldığı
 *     ve belgenin "tam çeviri" sayılıp sayılmadığı yazılır. Kısmi çeviri
 *     **tam** gibi sunulmaz.
 *
 * Dürüstlük kuralları (testle kilitli):
 *  - Cümle tablosunda olmayan metin **hiç** değiştirilmez (kısmi cümle değişimi yok).
 *  - Kapsam %100 değilse belge `kismi` işaretlenir ve uyarı metni taşır.
 *  - Tablo satırları doğrulanır: boş taraf, çok kısa anahtar, yinelenen anahtar
 *    (son satır geçerli + uyarı), desteklenmeyen dil → satır numarasıyla hata.
 *  - Bu modül **ağ çağrısı yapmaz** ve hiçbir çeviri servisi kullanmaz.
 *  - Çıktı hekim onayı gerektirir; modül "onaylandı" demez.
 */

export const BODY_LANGS = ["tr", "en", "de", "fr", "es", "ar"] as const;
export type BodyLang = (typeof BODY_LANGS)[number];

export const BODY_LANG_LABELS: Record<BodyLang, string> = {
  tr: "Türkçe",
  en: "English",
  de: "Deutsch",
  fr: "Français",
  es: "Español",
  ar: "العربية",
};

/** Arapça sağdan sola yazılır; yazdırma/önizleme `dir` alanını kullanmalıdır. */
export const BODY_LANG_DIR: Record<BodyLang, "ltr" | "rtl"> = { tr: "ltr", en: "ltr", de: "ltr", fr: "ltr", es: "ltr", ar: "rtl" };

export interface BodyStrings {
  reportTitle: string;
  patientName: string;
  patientId: string;
  age: string;
  sex: string;
  studyDate: string;
  modality: string;
  bodyPart: string;
  institution: string;
  clinicalInfo: string;
  technique: string;
  findings: string;
  impression: string;
  recommendation: string;
  approved: string;
  notApproved: string;
  empty: string;
  researchNote: string;
}

/**
 * Bölüm başlıkları ve şablon metinleri — **tıbbi yorum değil**, arayüz dili.
 * Yazım için hekim onayı gerekmez; ancak kurum isterse kendi sözlüğüyle
 * değiştirebilir (bkz. `applyBodyOverrides`).
 */
const S: Record<BodyLang, BodyStrings> = {
  tr: {
    reportTitle: "Radyoloji raporu", patientName: "Hasta adı", patientId: "Hasta ID", age: "Yaş", sex: "Cinsiyet",
    studyDate: "Çalışma tarihi", modality: "Modalite", bodyPart: "Vücut bölgesi", institution: "Kurum",
    clinicalInfo: "Klinik bilgi", technique: "Teknik", findings: "Kesit bazlı bulgular", impression: "Sonuç/İzlenim",
    recommendation: "Öneri", approved: "Radyolog tarafından onaylanmıştır", notApproved: "Bu rapor henüz onaylanmamıştır; tanı amaçlı kullanılamaz.",
    empty: "Bu bölüm için ek bilgi yazılmamış.", researchNote: "Araştırma amaçlı çalışma istasyonu; tıbbi cihaz değildir.",
  },
  en: {
    reportTitle: "Radiology report", patientName: "Patient name", patientId: "Patient ID", age: "Age", sex: "Sex",
    studyDate: "Study date", modality: "Modality", bodyPart: "Body part", institution: "Institution",
    clinicalInfo: "Clinical information", technique: "Technique", findings: "Section-level findings", impression: "Impression",
    recommendation: "Recommendation", approved: "Approved by the radiologist", notApproved: "This report has not been approved yet and must not be used for diagnosis.",
    empty: "No additional information was entered for this section.", researchNote: "Research workstation; not a medical device.",
  },
  de: {
    reportTitle: "Radiologischer Befund", patientName: "Patientenname", patientId: "Patienten-ID", age: "Alter", sex: "Geschlecht",
    studyDate: "Untersuchungsdatum", modality: "Modalität", bodyPart: "Körperregion", institution: "Einrichtung",
    clinicalInfo: "Klinische Angaben", technique: "Technik", findings: "Schichtbezogene Befunde", impression: "Beurteilung",
    recommendation: "Empfehlung", approved: "Vom Radiologen freigegeben", notApproved: "Dieser Befund ist noch nicht freigegeben und darf nicht zur Diagnose verwendet werden.",
    empty: "Für diesen Abschnitt wurden keine zusätzlichen Angaben gemacht.", researchNote: "Forschungsarbeitsplatz; kein Medizinprodukt.",
  },
  fr: {
    reportTitle: "Compte rendu de radiologie", patientName: "Nom du patient", patientId: "Identifiant patient", age: "Âge", sex: "Sexe",
    studyDate: "Date de l'examen", modality: "Modalité", bodyPart: "Région anatomique", institution: "Établissement",
    clinicalInfo: "Renseignements cliniques", technique: "Technique", findings: "Constations par coupe", impression: "Conclusion",
    recommendation: "Recommandation", approved: "Approuvé par le radiologue", notApproved: "Ce compte rendu n'est pas encore approuvé et ne doit pas être utilisé à des fins diagnostiques.",
    empty: "Aucune information supplémentaire n'a été saisie pour cette section.", researchNote: "Station de travail de recherche ; dispositif non médical.",
  },
  es: {
    reportTitle: "Informe de radiología", patientName: "Nombre del paciente", patientId: "ID del paciente", age: "Edad", sex: "Sexo",
    studyDate: "Fecha del estudio", modality: "Modalidad", bodyPart: "Región anatómica", institution: "Institución",
    clinicalInfo: "Información clínica", technique: "Técnica", findings: "Hallazgos por corte", impression: "Conclusión",
    recommendation: "Recomendación", approved: "Aprobado por el radiólogo", notApproved: "Este informe aún no ha sido aprobado y no debe usarse con fines diagnósticos.",
    empty: "No se ingresó información adicional para esta sección.", researchNote: "Estación de trabajo de investigación; no es un dispositivo médico.",
  },
  ar: {
    reportTitle: "تقرير الأشعة", patientName: "اسم المريض", patientId: "رقم المريض", age: "العمر", sex: "الجنس",
    studyDate: "تاريخ الفحص", modality: "طريقة التصوير", bodyPart: "منطقة الجسم", institution: "المؤسسة",
    clinicalInfo: "المعلومات السريرية", technique: "التقنية", findings: "النتائج حسب المقطع", impression: "الخلاصة",
    recommendation: "التوصية", approved: "معتمد من أخصائي الأشعة", notApproved: "لم يُعتمد هذا التقرير بعد، ولا يجوز استخدامه لأغراض التشخيص.",
    empty: "لم تُدخل معلومات إضافية لهذا القسم.", researchNote: "محطة عمل بحثية؛ ليست جهازًا طبيًا.",
  },
};

export function bodyStrings(lang: BodyLang): BodyStrings {
  return S[lang] ?? S.tr;
}

/** Raporun çevrilecek bölümleri. */
export type BodySectionId = "clinicalInfo" | "technique" | "findingsText" | "impression" | "recommendation";

export const BODY_SECTIONS: { id: BodySectionId; labelKey: keyof BodyStrings }[] = [
  { id: "clinicalInfo", labelKey: "clinicalInfo" },
  { id: "technique", labelKey: "technique" },
  { id: "findingsText", labelKey: "findings" },
  { id: "impression", labelKey: "impression" },
  { id: "recommendation", labelKey: "recommendation" },
];

/** Kurumun sağladığı cümle tablosu; onayı yazılım doğrulamaz. */
export interface PhraseTable {
  /** Tablonun kaynağı (dosya adı) — denetim izi. */
  source: string;
  lang: BodyLang | null;
  /** Normalize edilmiş kaynak cümle → hedef cümle. */
  entries: Map<string, string>;
  errors: string[];
  warnings: string[];
  accepted: number;
}

/** Cümle eşleştirmede kullanılan normalizasyon (boşluk/noktalama duyarsız). */
export function normalizePhrase(s: string): string {
  return (s ?? "").replace(/\s+/g, " ").replace(/^[\s"'«“]+|[\s"'»”]+$/g, "").trim();
}

/**
 * Cümle tablosunu okur. Biçim: satır başına `kaynak = hedef` (`=>`, `->`, `:`
 * de kabul edilir). `#` yorum, boş satır atlanır.
 *
 * Reddedilen satırlar **satır numarasıyla** `errors` içinde döner:
 * hedef boş, kaynak 8 karakterden kısa, aynı kaynak ikinci kez (son satır
 * geçerli + uyarı). Kaynak ve hedef aynıysa satır yine kabul edilir ama uyarı
 * üretilir (çevrilmemiş satır sessizce "çevrildi" sayılmasın).
 */
export function parsePhraseTable(text: string, opts: { source?: string; lang?: BodyLang } = {}): PhraseTable {
  const table: PhraseTable = {
    source: opts.source ?? "kurum cümle tablosu",
    lang: opts.lang ?? null,
    entries: new Map(),
    errors: [],
    warnings: [],
    accepted: 0,
  };
  const lines = (text ?? "").replace(/^\uFEFF/, "").split(/\r?\n/);
  lines.forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith("#")) return;
    const lineNo = i + 1;
    const m = line.match(/^(.+?)\s*(?:=>|->|=|:)\s*(.*)$/);
    if (!m) { table.errors.push(`satır ${lineNo}: «kaynak = hedef» biçimi bekleniyordu`); return; }
    const from = normalizePhrase(m[1]);
    const to = normalizePhrase(m[2]);
    if (!from) { table.errors.push(`satır ${lineNo}: kaynak metin boş`); return; }
    if (from.length < 8) { table.errors.push(`satır ${lineNo}: kaynak metin çok kısa (${from.length} karakter) — yanlış eşleşme riski`); return; }
    if (!to) { table.errors.push(`satır ${lineNo}: hedef metin boş`); return; }
    if (table.entries.has(from)) table.warnings.push(`satır ${lineNo}: kaynak yinelendi — son satır geçerli`);
    if (from === to) table.warnings.push(`satır ${lineNo}: kaynak ve hedef aynı — bu satır çeviri sayılmaz`);
    table.entries.set(from, to);
    table.accepted++;
  });
  if (table.accepted === 0 && table.errors.length === 0) table.errors.push("geçerli cümle satırı yok");
  return table;
}

export type TranslationState = "tam" | "kismi" | "yok";

export interface SectionResult {
  id: BodySectionId;
  /** Bölüm başlığı (seçilen dilde). */
  heading: string;
  /** Ekranda/belgede gösterilecek metin (çevrilebilen kısımlar çevrilmiş). */
  text: string;
  /** Metnin hangi dilde olduğu: hedef dilde tamamen mi, kaynak dilde mi. */
  state: "cevrilmis" | "kaynak-dil" | "bos";
  /** Çevrilemeyen (kaynak dilde kalan) parçalar — kullanıcıya gösterilir. */
  untranslated: string[];
  /** Toplam parça ve çevrilen parça (kapsam hesabı için). */
  pieces: number;
  translatedPieces: number;
}

export interface LocalizedReport {
  lang: BodyLang;
  dir: "ltr" | "rtl";
  strings: BodyStrings;
  sections: SectionResult[];
  /** 0–100 arası cümle kapsamı. */
  coverage: number;
  state: TranslationState;
  /** Ekranda gösterilecek dürüst uyarı (tam çeviri değilse boş değildir). */
  notice: string;
  /** Tablo doğrulama hataları/uyarıları (arayüz gösterir). */
  tableErrors: string[];
  tableWarnings: string[];
}

/** Metni cümlelere böler; boş parçalar atılır. Noktalama sınırları korunur. */
export function splitSentences(text: string): string[] {
  const t = (text ?? "").replace(/\s+/g, " ").trim();
  if (!t) return [];
  const out: string[] = [];
  let buf = "";
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    const next = t[i + 1] ?? " ";
    buf += ch;
    // Cümle sonu yalnız nokta/ünlem/soru işaretiyle biter; iki nokta üst üste ve
    // noktalı virgül cümle İÇİ ayırıcıdır ("...saptandı; kontrol önerilir.").
    if ((ch === "." || ch === "!" || ch === "?") && /\s/.test(next)) {
      out.push(buf.trim());
      buf = "";
    }
  }
  if (buf.trim()) out.push(buf.trim());
  // Cümle sınırı bulunamayan uzun blokları satır bazında böl (tablo satırları için).
  return out.flatMap((s) => (s.length > 400 ? s.split(/\n+/).map((x) => x.trim()).filter(Boolean) : [s]));
}

/**
 * Raporu hedef dilde üretir.
 *
 * Kurallar:
 *  - Her cümle tabloda **birebir** aranır; bulunursa değişir, bulunmazsa
 *    cümle **olduğu gibi** kalır ve `untranslated` listesine girer.
 *  - Yarı çeviri yapılmaz: bir cümlenin yarısı çevrilip yarısı bırakılmaz.
 *  - Hedef dil `tr` ise metin zaten kaynak dildedir; tablo uygulanmaz, kapsam %100.
 *  - Kapsam %100 değilse `state` `kismi`, hiç çeviri yoksa `yok` olur ve `notice`
 *    bunu açıkça yazar ("tam çeviri değil").
 */
export function localizeReport(
  report: { clinicalInfo?: string; technique?: string; findingsText?: string; impression?: string; recommendation?: string },
  opts: { lang: BodyLang; table?: PhraseTable | null; sourceLang?: BodyLang },
): LocalizedReport {
  const lang: BodyLang = BODY_LANGS.includes(opts.lang) ? opts.lang : "tr";
  const sourceLang: BodyLang = opts.sourceLang && BODY_LANGS.includes(opts.sourceLang) ? opts.sourceLang : "tr";
  const T = bodyStrings(lang);
  const languageMismatch = !!opts.table?.lang && opts.table.lang !== lang;
  const table = opts.table && opts.table.accepted > 0 && !languageMismatch ? opts.table : null;

  let pieces = 0;
  let translated = 0;
  const sections: SectionResult[] = BODY_SECTIONS.map((sec) => {
    const raw = (report[sec.id] ?? "").trim();
    const heading = T[sec.labelKey];
    if (!raw) {
      return { id: sec.id, heading, text: T.empty, state: "bos", untranslated: [], pieces: 0, translatedPieces: 0 };
    }
    const sentences = splitSentences(raw);
    const untranslated: string[] = [];
    let done = 0;
    const out = sentences.map((s) => {
      const hit = !table || lang === sourceLang ? undefined : table.entries.get(normalizePhrase(s));
      if (hit && normalizePhrase(hit) !== normalizePhrase(s)) { done++; return hit; }
      if (lang !== sourceLang) untranslated.push(s);
      return s;
    });
    const total = lang === sourceLang ? 0 : sentences.length;
    pieces += total;
    translated += lang === sourceLang ? 0 : done;
    return {
      id: sec.id,
      heading,
      text: out.join(" "),
      state: lang === sourceLang || (total > 0 && done === total) ? "cevrilmis" : done > 0 ? "kaynak-dil" : "kaynak-dil",
      untranslated,
      pieces: total,
      translatedPieces: lang === sourceLang ? 0 : done,
    };
  });

  const coverage = lang === sourceLang || pieces === 0 ? 100 : translated === pieces ? 100 : Math.floor((translated / pieces) * 100);
  const state: TranslationState = lang === sourceLang || pieces === 0 || translated === pieces ? "tam" : translated === 0 ? "yok" : "kismi";
  const notice = buildNotice(state, lang, sourceLang, coverage, translated, pieces, table);

  return {
    lang,
    dir: BODY_LANG_DIR[lang],
    strings: T,
    sections,
    coverage,
    state,
    notice,
    tableErrors: opts.table?.errors ?? [],
    tableWarnings: [...(opts.table?.warnings ?? []), ...(languageMismatch ? ["Tablonun hedef dili seçilen dille uyuşmuyor; tablo uygulanmadı."] : [])],
  };
}

function buildNotice(
  state: TranslationState, lang: BodyLang, sourceLang: BodyLang, coverage: number, translated: number, pieces: number, table: PhraseTable | null,
): string {
  if (lang === sourceLang) return "";
  if (pieces === 0) return "Eşleştirilecek gövde metni yok; çeviri doğrulanmadı.";
  const L = BODY_LANG_LABELS;
  if (state === "tam") {
    return `Cümle eşleşme kapsamı tam: ${translated}/${pieces}. Tablo (${table?.source ?? "tablo"}) veya çeviri onayı doğrulanmadı; anlam ve belge uzman incelemesi gerektirir.`;
  }
  if (state === "yok") {
    return `Gövde ${L[lang]} diline ÇEVRİLMEDİ (${pieces} cümle, 0 eşleşme): metin ${L[sourceLang]} dilinde görünüyor. Otomatik çeviri yapılmaz; kurum cümle tablosu gerekir.`;
  }
  return `KISMİ çeviri: ${translated}/${pieces} cümle ${L[lang]} diline çevrildi (%${coverage}); kalan cümleler ${L[sourceLang]} dilinde. Bu belge tam çeviri değildir.`;
}

/**
 * Kurumun bölüm başlıklarını değiştirmesi (ör. "Sonuç/İzlenim" yerine kurumun
 * standardı). Yalnız **şablon metni** değişir; gövde metnine dokunmaz.
 */
export function applyBodyOverrides(base: BodyStrings, overrides: Partial<Record<keyof BodyStrings, string>>): BodyStrings {
  const out = { ...base };
  for (const k of Object.keys(overrides) as (keyof BodyStrings)[]) {
    const v = (overrides[k] ?? "").trim();
    if (v) out[k] = v;
  }
  return out;
}

/**
 * Düz metin çıktı (panoya kopyalama, e-posta gövdesi, PDF metni). Çeviri
 * durumu **belgenin başında** yazılır; okuyan kişi kısmi çeviriyi fark etmeden
 * kullanmasın.
 */
export function localizedReportToText(r: LocalizedReport, meta: { patientName?: string; studyDate?: string; modality?: string; approved?: boolean } = {}): string {
  const lines: string[] = [r.strings.reportTitle];
  const head: string[] = [];
  if (meta.patientName) head.push(`${r.strings.patientName}: ${meta.patientName}`);
  if (meta.studyDate) head.push(`${r.strings.studyDate}: ${meta.studyDate}`);
  if (meta.modality) head.push(`${r.strings.modality}: ${meta.modality}`);
  if (head.length) lines.push(head.join(" · "));
  lines.push(meta.approved ? `Kaynak rapor durumu: ${r.strings.approved}` : `Kaynak rapor durumu: ${r.strings.notApproved}`);
  lines.push("Çeviri önizlemesi; çeviri ve tablo onayı doğrulanmadı. Uzman incelemesi gereklidir.");
  if (r.notice) lines.push("", r.notice);
  for (const s of r.sections) {
    lines.push("", `${s.heading}:`, s.text);
  }
  lines.push("", r.strings.researchNote);
  return lines.join("\n");
}
