/**
 * Ham DICOMweb yanıtlarında hasta kimliği maskelemesi (f-kimlik-rbac kalanı).
 *
 * Neden: `/api/pacs/studies` (QIDO-RS) ve `/api/pacs/metadata` (WADO-RS
 * metadata) yanıtları PACS'ten **ham** gelir; `PatientName`, `PatientID`,
 * doğum tarihi, accession, kurum ve hekim adları olduğu gibi istemciye
 * düşüyordu. Uygulamanın kendi çalışma satırları `fieldAccess.maskIdentifiers`
 * ile maskelenirken bu iki uç matrisi atlıyordu — yani teknisyen/araştırmacı
 * arayüzde maskeli adı görürken ham metadata'dan tam adı okuyabiliyordu.
 *
 * Kural: maskeleme **sunucuda** ve **tek kaynaktan** yapılır (`FIELD_RULES`).
 * Bu modül yeni bir politika tanımlamaz; DICOM etiketini `fieldAccess`'teki
 * alana eşler, aynı `maskValue` fonksiyonunu kullanır. Böylece iş listesinde
 * "A. Y." gören teknisyen metadata'da da "A. Y." görür.
 *
 * Sınırlar (dürüst):
 *  - Yalnız **bilinen kimlik etiketleri** maskelenir; serbest metin alanlarına
 *    (StudyDescription, ProtocolName) elle yazılmış kimlik geçebilir.
 *  - Piksel verisi (BulkDataURI) bu modülden geçmez; görüntüye gömülü yazı
 *    taranmaz (`dicomDeid.ts` sınırıyla aynı).
 *  - UID'ler **değiştirilmez** (görüntüleme zinciri kırılmasın); UID tek başına
 *    kimlik değildir, ancak PACS'ta orijinal dosyaya götürebilir — bu yüzden
 *    ham metadata erişimi izin (`pacs.retrieve`) ve denetim altındadır.
 */
import { FIELD_RULES, fieldVisible, initials, maskValue, normalizeRole, type FieldRole, type PatientField } from "./fieldAccess";

/** Tek bir DICOM etiketinin hangi alan kuralıyla maskeleneceği. */
export interface MaskedTagRule {
  tag: string;
  name: string;
  vr: string;
  /** `fieldAccess.PatientField` — maskeleme biçimi oradan gelir. */
  field: PatientField | "birthDate" | "physician" | "contact";
  rationale: string;
}

/**
 * Maskelenen etiketler. Liste **kapalı** tutulur: bilinmeyen etiket ellenmez,
 * ama testler bu tablodaki her etiketin yanıtta gerçekten maskelendiğini
 * doğrular (etiket listesi sessizce bayatlamasın).
 */
export const MASKED_DICOM_TAGS: readonly MaskedTagRule[] = [
  { tag: "00100010", name: "PatientName", vr: "PN", field: "patientName", rationale: "Hasta adı — kural matrisindeki baş harf/son 4 politikası." },
  { tag: "00100020", name: "PatientID", vr: "LO", field: "patientId", rationale: "Hasta numarası — eşleştirme için son dört hane yeter." },
  { tag: "00100030", name: "PatientBirthDate", vr: "DA", field: "birthDate", rationale: "Doğum tarihi güçlü kimliklendirici; tam görünüm yalnız hekim/yöneticide." },
  { tag: "00100032", name: "PatientBirthTime", vr: "TM", field: "birthDate", rationale: "Doğum saati doğum tarihini kesinleştirir; hiç gösterilmez." },
  { tag: "00101010", name: "PatientAge", vr: "AS", field: "patientAge", rationale: "Yaş tek başına kimliklendirici olabilir (fieldAccess kuralı)." },
  { tag: "00080050", name: "AccessionNumber", vr: "SH", field: "accession", rationale: "Accession numarası HIS'te hasta kaydına götürür." },
  { tag: "00080080", name: "InstitutionName", vr: "LO", field: "institution", rationale: "Kurum bilgisi iş akışı için görünür kalır (matris)." },
  { tag: "00080020", name: "StudyDate", vr: "DA", field: "studyDate", rationale: "Tarih iş akışı için gerekli; alt roller yıl görür." },
  { tag: "00080090", name: "ReferringPhysicianName", vr: "PN", field: "physician", rationale: "Hekim adı kişisel veridir; alt rollere hiç gösterilmez." },
  { tag: "00081050", name: "PerformingPhysicianName", vr: "PN", field: "physician", rationale: "İşlemi yapan hekimin adı — aynı politika." },
  { tag: "00081070", name: "OperatorsName", vr: "PN", field: "physician", rationale: "Operatör adı personel kimliğidir." },
  { tag: "00101000", name: "OtherPatientIDs", vr: "LO", field: "patientId", rationale: "Eski/alternatif hasta numaraları aynı kişiye götürür." },
  { tag: "00101001", name: "OtherPatientNames", vr: "PN", field: "patientName", rationale: "Eski/alternatif adlar maskelenmeli." },
  { tag: "00101040", name: "PatientAddress", vr: "LO", field: "contact", rationale: "Adres doğrudan kimliklendirici; hiç gösterilmez." },
  { tag: "00102154", name: "PatientTelephoneNumbers", vr: "SH", field: "contact", rationale: "Telefon numarası kimliklendirici; hiç gösterilmez." },
  { tag: "00101060", name: "PatientMotherBirthName", vr: "PN", field: "contact", rationale: "Anne kızlık soyadı güvenlik sorusu olarak kullanılır." },
  { tag: "00101020", name: "MedicalRecordLocator", vr: "LO", field: "patientId", rationale: "Kayıt bulucu hasta numarasıyla eşdeğerdir." },
];

/** Maskeleme sonrası yer tutucu — `fieldAccess.maskValue` ile aynı sözleşme. */
export const MASKED_PLACEHOLDER = "—";

export interface MaskOutcome<T> {
  /** Maskelenmiş kopya (girdi değiştirilmez). */
  data: T;
  /** Maskelenen etiketlerin **adları** (değer değil — denetim kaydına sızmasın). */
  masked: string[];
}

/**
 * Hekim/personel adı: kimlik matrisinde hasta alanı olarak yeri yok, bu yüzden
 * kural burada tanımlı — ama aynı maskeleme ilkelleri kullanılır. Tam görünüm
 * yalnız klinik rollere; teknisyen baş harf; araştırmacı hiç görmez.
 */
function maskPhysicianName(role: string | null | undefined, value: string): string {
  const r = normalizeRole(role);
  if (r === "yonetici" || r === "radyolog") return value;
  if (r === "arator" || r === "misafir") return MASKED_PLACEHOLDER;
  return initials(value.replace(/\^/g, " "));
}

/** Etiket kuralını `maskValue` çağrısına çevirir (tek politika kaynağı). */
function maskTagValue(role: string | null | undefined, rule: MaskedTagRule, value: string): string {
  if (rule.field === "birthDate") {
    // Doğum tarihi: tam görünüm `patientAge` kuralına sahip rollerde. Yaşı hiç
    // görmeyen roller (arator/misafir) doğum yılını da görmez — yıl, yaştan
    // daha güçlü kimliklendiricidir; diğer alt roller yalnız yılı görür.
    if (fieldVisible(role, "patientAge")) return value;
    const r = normalizeRole(role);
    if (r === "arator" || r === "misafir") return MASKED_PLACEHOLDER;
    const yil = String(value).slice(0, 4);
    return /^\d{4}$/.test(yil) ? yil : MASKED_PLACEHOLDER;
  }
  // Adres/telefon/anne adı hiçbir rolde klinik akış için gerekmez.
  if (rule.field === "contact") return MASKED_PLACEHOLDER;
  if (rule.field === "physician") return maskPhysicianName(role, value);
  // Tam yetkili rolde değer **biçimiyle** korunur (PN ayırıcıları bozulmaz).
  if (fieldVisible(role, rule.field)) return value;
  // DICOM PN'de ad bileşenleri `^` ile ayrılır; baş harf kuralı boşlukla çalışır.
  return maskValue(role, rule.field, value.replace(/\^/g, " "));
}

/** PN (PersonName) değeri `{ Alphabetic: "..." }` ya da düz metin olabilir. */
function maskPersonName(role: string | null | undefined, rule: MaskedTagRule, value: unknown): unknown {
  if (typeof value === "string") return value === "" ? "" : maskTagValue(role, rule, value);
  if (!value || typeof value !== "object") return value;
  const pn = value as Record<string, unknown>;
  const out: Record<string, unknown> = { ...pn };
  for (const k of ["Alphabetic", "Ideographic", "Phonetic"]) {
    const v = pn[k];
    // Boş bileşen boş kalır: yer tutucu yazmak ikinci maskelemede "—." gibi
    // sahte değer üretiyordu (idempotentlik testi bunu yakaladı).
    if (typeof v === "string" && v !== "") out[k] = maskTagValue(role, rule, v);
  }
  return out;
}

/**
 * DICOM+JSON veri kümesini (ya da veri kümesi dizisini) rol için maskeler.
 * Bilinmeyen alanlar, `vr` ve UID'ler korunur; dizi/nesne yapısı bozulmaz.
 */
export function maskDicomJson<T>(input: T, role: string | null | undefined): MaskOutcome<T> {
  const masked = new Set<string>();

  const maskDataset = (dataset: Record<string, unknown>): Record<string, unknown> => {
    const out: Record<string, unknown> = { ...dataset };
    for (const rule of MASKED_DICOM_TAGS) {
      const el = out[rule.tag];
      if (!el || typeof el !== "object") continue;
      const element = el as Record<string, unknown>;
      const values = element.Value;
      if (!Array.isArray(values) || values.length === 0) continue;
      const next = values.map((v) => (rule.vr === "PN" ? maskPersonName(role, rule, v) : typeof v === "string" ? maskTagValue(role, rule, v) : v));
      if (JSON.stringify(next) !== JSON.stringify(values)) {
        out[rule.tag] = { ...element, Value: next };
        masked.add(rule.name);
      }
    }
    return out;
  };

  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(walk);
    if (node && typeof node === "object") {
      const obj = node as Record<string, unknown>;
      // Veri kümesi mi (anahtarları 8 haneli etiket), yoksa iç içe kapsayıcı mı?
      const keys = Object.keys(obj);
      const isDataset = keys.some((k) => /^[0-9A-Fa-f]{8}$/.test(k));
      if (isDataset && !keys.every((k) => /^[0-9A-Fa-f]{8}$/.test(k))) {
        // Karışık: etiket olmayan anahtarları da koru.
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(obj)) out[k] = /^[0-9A-Fa-f]{8}$/.test(k) ? v : walk(v);
        return maskDataset(out);
      }
      if (isDataset) return maskDataset(obj);
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(obj)) out[k] = walk(v);
      return out;
    }
    return node;
  };

  const data = walk(input) as T;
  return { data, masked: [...masked] };
}

/** QIDO-RS çalışma listesi satırları (`pacs.ts::qidoStudies` çıktısı). */
export interface QidoStudyLike {
  studyUid?: string;
  patientName?: string;
  patientId?: string;
  studyDate?: string;
  modalities?: string;
  description?: string;
  instances?: number;
}

/**
 * QIDO çalışma listesini maskeler. Alan adları `fieldAccess` sözleşmesiyle
 * aynıdır (`patientName`, `patientId`, `studyDate`) — tek politika kaynağı.
 */
export function maskQidoStudies<T extends QidoStudyLike>(rows: readonly T[], role: string | null | undefined): MaskOutcome<T[]> {
  const masked = new Set<string>();
  const data = rows.map((row) => {
    const out: QidoStudyLike = { ...row } as QidoStudyLike;
    for (const key of ["patientName", "patientId", "studyDate"] as const) {
      const v = out[key];
      if (typeof v !== "string" || v === "") continue;
      const next = maskValue(role, key, v);
      if (next !== v) {
        out[key] = next;
        masked.add(key);
      }
    }
    return out as T;
  });
  return { data, masked: [...masked] };
}

/** Rolün bu uçta maskeleme görüp görmediği (arayüz/denetim metni için). */
export function roleSeesFullIdentity(role: string | null | undefined): boolean {
  const r: FieldRole = normalizeRole(role);
  return FIELD_RULES.filter((x) => x.field === "patientName").every((x) => x.fullRoles.includes(r));
}

/** Denetim/yanıt başlığı için kısa özet: "PatientName, PatientID (2)". */
export function maskSummary(outcome: MaskOutcome<unknown>): string {
  return outcome.masked.length ? `${outcome.masked.join(", ")} (${outcome.masked.length})` : "maskeleme gerekmedi";
}
