/**
 * DICOM de-identification politikası (w-deid) — PS3.15 Basic Profile'ın
 * **alt kümesi**, ürettiğimiz anonim seriler için.
 *
 * Yaklaşım "temizle" değil **"sıfırdan yaz"**: `dicomWrite.buildAnonymizedDicom`
 * orijinal DICOM dosyasındaki etiketleri doğrudan kopyalamaz; bazı değerler
 * görüntü verisi ve kullanıcı girdisinden yeniden yazılır.
 *
 * Kritik sınır: piksel verisine gömülü yazı ve serbest metindeki kimlik
 * temizlenmez veya doğrulanmaz. Bu yüzden üretici PatientIdentityRemoved=YES
 * ve BurnedInAnnotation=NO gibi doğrulanmamış beyanları yazmaz. Kurumun
 * yetkili incelemesi gereklidir; bu kod anonimlik kanıtı değildir.
 *
 * Kuruma özel etiketler (`DEID_CUSTOM_TAGS`) "taşınmayacaklar" listesidir:
 * zaten hiçbir orijinal etiket taşınmadığı için bunlar **doğrulama** listesidir;
 * çıktıda bulunurlarsa doğrulama başarısız olur.
 */
export type DeidAction = "sil" | "bosalt" | "degistir" | "uid" | "koru";

export interface DeidRule {
  /** DICOM etiketi `gggg,eeee` biçiminde. */
  tag: string;
  name: string;
  action: DeidAction;
  note: string;
}

/**
 * Üretilen seride geçerli etiket politikası. `sil` = hiç yazılmaz,
 * `bosalt` = boş değer, `degistir` = sabit/üretilen değer, `uid` = yeni UID,
 * `koru` = klinik olarak gerekli ve kimlik taşımayan alan.
 */
export const DEID_PROFILE: readonly DeidRule[] = [
  { tag: "0008,0020", name: "StudyDate", action: "bosalt", note: "tarih kimliklendirici olabilir; boş yazılır" },
  { tag: "0008,0050", name: "AccessionNumber", action: "sil", note: "kurum içi erişim numarası kimlik taşır" },
  { tag: "0008,0060", name: "Modality", action: "koru", note: "klinik anlam için gerekli, kimlik değil" },
  { tag: "0008,0080", name: "InstitutionName", action: "sil", note: "kurum kimliği paylaşımda taşınmaz" },
  { tag: "0008,0090", name: "ReferringPhysicianName", action: "sil", note: "hekim adı kişisel veri; paylaşımda taşınmaz" },
  { tag: "0008,1030", name: "StudyDescription", action: "degistir", note: "kullanıcı tarafından verilmezse sabit metin" },
  { tag: "0008,103E", name: "SeriesDescription", action: "degistir", note: "sabit: ANONIMLESTIRILMIS SERI" },
  { tag: "0010,0010", name: "PatientName", action: "sil", note: "kimlik: hiç yazılmaz (boş etiket bile yazılmaz)" },
  { tag: "0010,0020", name: "PatientID", action: "degistir", note: "ihracat başına rastgele ANON-XXXXXX" },
  { tag: "0010,0030", name: "PatientBirthDate", action: "sil", note: "doğum tarihi doğrudan kimliklendirici; hiç yazılmaz" },
  { tag: "0010,0040", name: "PatientSex", action: "sil", note: "kimlikle birleşince yeniden kimliklendirme riski" },
  { tag: "0018,0015", name: "BodyPartExamined", action: "degistir", note: "isteğe bağlı, kimlik taşımaz" },
  { tag: "0018,1030", name: "ProtocolName", action: "degistir", note: "isteğe bağlı; protokol adı kimlik içerebilir, kullanıcı sorumludur" },
  { tag: "0020,000D", name: "StudyInstanceUID", action: "uid", note: "yeni 2.25.* UID" },
  { tag: "0020,000E", name: "SeriesInstanceUID", action: "uid", note: "yeni 2.25.* UID" },
  { tag: "0008,0018", name: "SOPInstanceUID", action: "uid", note: "yeni 2.25.* UID" },
];

/** Harici beyanlar incelenirken karşılaştırılan değerler; üretilen dosyaya yazılmaz. */
export const DEID_MARKERS = {
  /** (0012,0062) PatientIdentityRemoved */
  patientIdentityRemoved: "YES",
  /** (0012,0063) DeidentificationMethod */
  method: "ATIKVIEWER PS3.15 E.1-1 alt kumesi (sifirdan yazim)",
  /** (0028,0301) BurnedInAnnotation — tek başına piksel incelemesi kanıtı değil. */
  burnedInAnnotation: "NO",
} as const;

export const ANON_ID_PATTERN = /^ANON-[A-Z2-9]{6,12}$/;

/**
 * İhracat başına rastgele hasta numarası. `Math.random()` tahmin edilebilir
 * olduğu için **kriptografik** kaynak kullanılır; tekrar olasılığı ihmal edilir
 * ve aynı serideki tüm kesitler aynı kimliği taşır.
 */
export function anonymizedPatientId(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // karışabilen 0/O/1/I yok
  const bytes = new Uint8Array(8);
  // Web Crypto: hem tarayıcıda hem Node'da var; `Math.random()` kullanılmaz.
  crypto.getRandomValues(bytes);
  let s = "";
  for (let i = 0; i < 8; i++) s += alphabet[bytes[i] % alphabet.length];
  return `ANON-${s}`;
}

export interface DeidMetadata {
  studyDescription?: string;
  bodyPart?: string;
  protocolName?: string;
}

/** Etiket düzenleyici alanları: uzunluk sınırı, kontrol karakteri temizliği. */
export function sanitizeDeidMetadata(input: DeidMetadata | null | undefined): DeidMetadata {
  const clean = (v: unknown, max: number): string | undefined => {
    if (typeof v !== "string") return undefined;
    const t = v.replace(/[\u0000-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim().slice(0, max);
    return t ? t : undefined;
  };
  return {
    studyDescription: clean(input?.studyDescription, 64),
    bodyPart: clean(input?.bodyPart, 16)?.toLocaleUpperCase("en-US"),
    protocolName: clean(input?.protocolName, 64),
  };
}

/** Etiket metnini `00181030` biçimine çevirir; geçersizse null. */
export function normalizeTag(raw: unknown): string | null {
  const s = String(raw ?? "").trim();
  const hex = s.replace(/[^0-9a-fA-F]/g, "");
  if (hex.length !== 8) return null;
  return hex.toUpperCase();
}

export interface CustomTagPolicy {
  /** Çıktıda **bulunmaması** gereken etiketler (8 hex). */
  tags: string[];
  /** Ayrıştırılamayan girdiler — sessizce yutulmaz, raporlanır. */
  invalid: string[];
}

/**
 * `DEID_CUSTOM_TAGS` (virgül veya noktalı virgülle ayrılmış `0018,1030` /
 * `00181030`) — kurumun paylaşımda istemediği ek etiketler. Zaten hiçbir
 * orijinal etiket taşınmadığı için bu liste **doğrulama** içindir.
 */
export function customDeidTags(env: Record<string, string | undefined> = process.env): CustomTagPolicy {
  // Etiketler `0018,1030` (virgüllü) ya da `00181030` yazılabilir; bu yüzden
  // ayırıcı **virgül değil** `;`/boşluktur. Tanınan desenler ayıklanır, kalan
  // parçalar "geçersiz" olarak raporlanır (sessiz yutma yok).
  const raw = String(env.DEID_CUSTOM_TAGS ?? "");
  const pattern = /\(?([0-9a-fA-F]{4})\s*[,;:/-]?\s*([0-9a-fA-F]{4})\)?/g;
  const tags: string[] = [];
  for (const m of raw.matchAll(pattern)) tags.push(`${(m[1] ?? "").toUpperCase()}${(m[2] ?? "").toUpperCase()}`);
  const leftovers = raw.replace(pattern, " ").split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean);
  return { tags: [...new Set(tags.filter((t) => t.length === 8))], invalid: leftovers.map((x) => x.slice(0, 24)) };
}

export interface DeidTagValue {
  /** `gggg,eeee` ya da `ggggggeeee`. */
  tag: string;
  value: string;
}

export interface DeidFinding {
  tag: string;
  name: string;
  reason: string;
}

export interface DeidVerification {
  /** Yalnız etiket incelemesi hiçbir zaman tam anonimliği doğrulamaz. */
  ok: false;
  findings: DeidFinding[];
  checked: number;
}

const IDENTITY_MUST_NOT_EXIST: readonly { tag: string; name: string }[] = [
  { tag: "00100010", name: "PatientName" },
  { tag: "00100030", name: "PatientBirthDate" },
  { tag: "00100040", name: "PatientSex" },
  { tag: "00080050", name: "AccessionNumber" },
  { tag: "00080080", name: "InstitutionName" },
  { tag: "00080090", name: "ReferringPhysicianName" },
];

const UID_TAGS: readonly { tag: string; name: string }[] = [
  { tag: "0020000D", name: "StudyInstanceUID" },
  { tag: "0020000E", name: "SeriesInstanceUID" },
  { tag: "00080018", name: "SOPInstanceUID" },
];

/**
 * Üretilen etiket kümesini denetler: kimlik etiketleri yok, hasta numarası
 * `ANON-*` biçiminde, UID'ler `2.25.*`, PS3.15 işaretleri yerinde ve kuruma özel
 * etiketler taşınmamış olmalı. Piksel veya serbest metin doğrulanamadığı için
 * bu fonksiyon anonimliği onaylayamaz ve ok her zaman false döner. Bulgular
 * açık kimlik içermez (yalnız etiket adı).
 */
export function verifyDeidTags(tags: readonly DeidTagValue[], custom: readonly string[] = []): DeidVerification {
  const map = new Map<string, string>();
  for (const t of tags) {
    const n = normalizeTag(t.tag);
    if (n) map.set(n, String(t.value ?? ""));
  }
  const findings: DeidFinding[] = [{ tag: "", name: "PikselVeSerbestMetin", reason: "Piksel ve serbest metin incelemesi yapılmadı; anonimlik doğrulanamaz" }];
  for (const { tag, name } of IDENTITY_MUST_NOT_EXIST) {
    const v = map.get(tag);
    if (v !== undefined && v !== "") findings.push({ tag, name, reason: "kimlik etiketi değer taşıyor" });
  }
  const pid = map.get("00100020") ?? "";
  if (!ANON_ID_PATTERN.test(pid)) findings.push({ tag: "00100020", name: "PatientID", reason: `anonim kimlik biçimi değil (${pid ? "ANON-*" : "yok"})` });
  for (const { tag, name } of UID_TAGS) {
    const v = map.get(tag) ?? "";
    if (!v.startsWith("2.25.")) findings.push({ tag, name, reason: "UID yeniden üretilmemiş (2.25.* değil)" });
  }
  if (map.get("00120062") !== DEID_MARKERS.patientIdentityRemoved) {
    findings.push({ tag: "00120062", name: "PatientIdentityRemoved", reason: "işaret eksik/yanlış" });
  }
  if (!(map.get("00120063") ?? "").trim()) {
    findings.push({ tag: "00120063", name: "DeidentificationMethod", reason: "yöntem beyanı eksik" });
  }
  if (map.get("00280301") !== DEID_MARKERS.burnedInAnnotation) {
    findings.push({ tag: "00280301", name: "BurnedInAnnotation", reason: "beyan eksik/yanlış" });
  }
  for (const raw of custom) {
    const n = normalizeTag(raw);
    if (!n) continue;
    const v = map.get(n);
    if (v !== undefined && v !== "") findings.push({ tag: n, name: "kuruma-ozel", reason: "kurum listesinde yasaklı etiket taşınıyor" });
  }
  return { ok: false, findings, checked: map.size };
}

// ── Bayt düzeyi doğrulama kapısı ──────────────────────────────────────────

export interface AnonymizedByteVerification {
  /** Sert (engelleyici) bulgu yoksa true; anonimlik ONAYI değildir (piksel/metin her zaman açık kalır). */
  ok: boolean;
  /** Tüm bulgular; ilk öğe her zaman "piksel ve serbest metin incelenmedi" bilgisidir. */
  findings: DeidFinding[];
  /** Dışa aktarımı durduran bulgular (değer içermez; yalnız etiket adı/gerekçe). */
  hardFindings: DeidFinding[];
  checked: number;
}

export interface AnonymizedVerifyOptions {
  /** Orijinal kayıttan gelen kimlik değerleri (ad/no/UID/kurum); başlıkta bulunursa sert bulgu. Değerin kendisi bulguya yazılmaz. */
  forbiddenValues?: readonly string[];
  /** Kurumun yasaklı saydığı ek etiketler (`customDeidTags`). */
  customTags?: readonly string[];
}

const BYTE_IDENTITY_MUST_NOT_EXIST: readonly { tag: string; name: string }[] = [
  ...IDENTITY_MUST_NOT_EXIST,
  { tag: "00101000", name: "OtherPatientIDs" },
  { tag: "00101010", name: "PatientAge" },
  { tag: "00101030", name: "OtherPatientNames" },
];

const BYTE_TAG_NAMES: Readonly<Record<string, string>> = {
  "00080016": "SOPClassUID", "00080018": "SOPInstanceUID", "00080020": "StudyDate",
  "00080050": "AccessionNumber", "00080060": "Modality", "00080080": "InstitutionName",
  "00080090": "ReferringPhysicianName", "00081030": "StudyDescription", "0008103E": "SeriesDescription",
  "00100010": "PatientName", "00100020": "PatientID", "00100030": "PatientBirthDate", "00100040": "PatientSex",
  "00181030": "ProtocolName", "0020000D": "StudyInstanceUID", "0020000E": "SeriesInstanceUID",
  "00020002": "MediaStorageSOPClassUID", "00020003": "MediaStorageSOPInstanceUID",
};

const HEADER_LONG_VRS = new Set(["OB", "OW", "OF", "SQ", "UC", "UR", "UT", "UN"]);
const HEADER_TEXT_VRS = new Set(["PN", "LO", "SH", "LT", "ST", "LA", "UC", "UT", "CS", "UI", "DA"]);

interface ParsedHeader {
  values: Map<string, { vr: string; text: string; alt: string }>;
  error: string | null;
}

/**
 * Explicit VR Little Endian başlığı ayrıştırır; PixelData'da durur (pikseller
 * okunmaz). Denetim yalnız yazıcının ürettiği biçimi hedefler; tanımsız
 * uzunluk/kesik öğe hata döndürür, sessizce geçilmez.
 */
function parseExplicitVrLeHeader(bytes: Uint8Array): ParsedHeader {
  const values = new Map<string, { vr: string; text: string; alt: string }>();
  if (bytes.length < 132) return { values, error: "dosya çok küçük" };
  const magic = String.fromCharCode(bytes[128] ?? 0, bytes[129] ?? 0, bytes[130] ?? 0, bytes[131] ?? 0);
  if (magic !== "DICM") return { values, error: "DICM ön eki yok" };
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const textOf = (start: number, len: number): string => {
    let s = "";
    for (let i = start; i < start + len; i++) s += String.fromCharCode(bytes[i] ?? 0);
    return s.replace(/[\0 ]+$/, "");
  };
  // Yazıcı metni UTF-8 yazar; DICOM varsayılanı latin1'dir. Tarama her iki çözümü de dener.
  const utf8Decoder = new TextDecoder("utf-8");
  let p = 132;
  while (p + 8 <= bytes.length) {
    const group = dv.getUint16(p, true);
    const elem = dv.getUint16(p + 2, true);
    if (group === 0x7fe0 && elem === 0x0010) break; // başlık bitti; piksel okunmaz
    const vr = textOf(p + 4, 2);
    const long = HEADER_LONG_VRS.has(vr);
    const len = long ? dv.getUint32(p + 8, true) : dv.getUint16(p + 6, true);
    const start = p + (long ? 12 : 8);
    if (len === 0xffffffff) return { values, error: "tanımsız uzunluklu öğe" };
    if (start + len > bytes.length) return { values, error: "kesik öğe" };
    const tag = `${group.toString(16).toUpperCase().padStart(4, "0")}${elem.toString(16).toUpperCase().padStart(4, "0")}`;
    if (!values.has(tag)) {
      const text = HEADER_TEXT_VRS.has(vr) ? textOf(start, len) : "";
      const alt = text ? utf8Decoder.decode(bytes.slice(start, start + len)).replace(/[\0 ]+$/, "") : "";
      values.set(tag, { vr, text, alt: alt !== text ? alt : "" });
    }
    p = start + len;
  }
  return { values, error: null };
}

/**
 * Üretilen anonim DICOM baytlarını GERİ ayrıştırıp başlık sözleşmesini denetler:
 * kimlik etiketleri boş/yok, PatientID `ANON-*` deseninde, UID'ler `2.25.*`,
 * orijinal kayıt değerleri ve kurumun yasaklı etiketleri başlıkta yok.
 * Sert bulgu dışa aktarımı durdurmalıdır. Bulgular değer içermez.
 *
 * Sınır: piksel ve serbest metin doğrulanamaz; sonuç anonimliği onaylamaz ve
 * bu sınır her sonuçta bulgu olarak yazılır. Serbest metin alanları ancak
 * bilinen orijinal değerle eşleşirse yakalanır — bilinmeyen kimlik metni
 * (ör. hastane dışı not) bu kapıdan geçebilir.
 */
export function verifyAnonymizedDicomBytes(
  bytes: Uint8Array,
  opts: AnonymizedVerifyOptions = {},
): AnonymizedByteVerification {
  const inherent: DeidFinding = {
    tag: "", name: "PikselVeSerbestMetin",
    reason: "Piksel ve serbest metin incelenmedi; bu doğrulama anonimliği onaylamaz",
  };
  const hard: DeidFinding[] = [];
  const { values, error } = parseExplicitVrLeHeader(bytes);
  if (error) hard.push({ tag: "", name: "Ayrıştırma", reason: error });
  const text = (tag: string): string => values.get(tag)?.text ?? "";

  for (const { tag, name } of BYTE_IDENTITY_MUST_NOT_EXIST) {
    if (text(tag).trim()) hard.push({ tag, name, reason: "kimlik etiketi değer taşıyor" });
  }
  const pid = text("00100020");
  if (!ANON_ID_PATTERN.test(pid)) {
    hard.push({ tag: "00100020", name: "PatientID", reason: pid ? "anonim kimlik biçimi değil" : "hasta numarası yok" });
  }
  for (const [tag, name] of [
    ["00080018", "SOPInstanceUID"], ["0020000D", "StudyInstanceUID"],
    ["0020000E", "SeriesInstanceUID"], ["00020003", "MediaStorageSOPInstanceUID"],
  ] as const) {
    if (!text(tag).startsWith("2.25.")) {
      hard.push({ tag, name, reason: "UID yeniden üretilmemiş (2.25.* değil)" });
    }
  }

  const forbiddens = [...new Set((opts.forbiddenValues ?? []).map((v) => String(v ?? "").trim()).filter((v) => v.length >= 4))];
  if (forbiddens.length) {
    const needles = forbiddens.map((v) => v.toUpperCase());
    for (const [tag, entry] of values) {
      if (!entry.text || tag === "00100020") continue; // PatientID ayrıca desenle denetlenir
      const haystacks = [entry.text, entry.alt].filter(Boolean).map((s) => s.toUpperCase());
      const hit = needles.some((n, i) => {
        // Kısa sayılar rastgele 2.25 UID'sinin içinde tesadüfen geçebilir; UID alanında yalnız uzun değerler aranır.
        if (entry.vr === "UI" && (forbiddens[i]?.length ?? 0) < 10) return false;
        return haystacks.some((h) => h.includes(n));
      });
      if (hit) hard.push({ tag, name: BYTE_TAG_NAMES[tag] ?? tag, reason: "orijinal kayıt değeri başlıkta bulundu" });
    }
  }

  for (const raw of opts.customTags ?? []) {
    const n = normalizeTag(raw);
    if (!n) continue;
    if (text(n).trim()) hard.push({ tag: n, name: "kuruma-ozel", reason: "kurum listesinde yasaklı etiket taşınıyor" });
  }

  return { ok: hard.length === 0, findings: [inherent, ...hard], hardFindings: hard, checked: values.size };
}

/** Kullanıcıya/denetime gösterilecek, kimlik içermeyen özet. */
/**
 * Etiket düzenleyicisine yazılan serbest metinde kimlik işareti arar.
 *
 * Neden bloklamıyoruz: "TORAKS 3" gibi meşru metinleri reddetmek kullanıcıyı
 * kuralları atlatmaya iter. Bu yüzden risk **görünür** kılınır, karar kullanıcıda
 * kalır; hiçbir durumda "temiz" garantisi verilmez.
 */
export function deidWarnings(input: DeidMetadata | null | undefined): string[] {
  const clean = sanitizeDeidMetadata(input);
  const fields: [string, string | undefined][] = [
    ["Çalışma açıklaması", clean.studyDescription],
    ["Bölge", clean.bodyPart],
    ["Protokol adı", clean.protocolName],
  ];
  const out: string[] = [];
  for (const [label, v] of fields) {
    if (!v) continue;
    if (/\d{1,2}[./-]\d{1,2}[./-]\d{2,4}/.test(v)) out.push(`${label}: tarih kalıbı (doğum/tetkik tarihi olabilir)`);
    else if (/\d{11}/.test(v)) out.push(`${label}: 11 haneli sayı (TCKN/hasta no olabilir)`);
    else if (/\d{4,}/.test(v)) out.push(`${label}: uzun sayı dizisi (tarih veya kimlik olabilir)`);
  }
  return out;
}

/** Kimlik değeri taraması için kaynak (orijinal seri künyesinin ilgili alanları). */
export interface DeidIdentitySource {
  patientName?: string;
  patientId?: string;
  tags?: readonly { tag: string; value: string }[];
}

/** Metni karşılaştırma biçimine indirger: Türkçe küçük harf, alfanümerik dışı boşluk. */
function normalizeIdentityText(s: string): string {
  return s
    .toLocaleLowerCase("tr-TR")
    .normalize("NFC")
    .replace(/[^a-z0-9çğıöşü]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Hastaya ait bilinen kimlik değerlerini (kimlik no, ad parçaları, erişim
 * numarası) kullanıcı serbest metinlerinde arar. Buluntu **değeri geri
 * yazmaz** (uyarı ekranında kimlik görünmez); alan adı + genel gerekçe
 * verir. Karar engelleme değildir — mevcut desen uyarılarıyla aynı
 * felsefe: görünür kıl, kullanıcıyı atlatmaya zorlama.
 *
 * Ad parçaları tam sözcük eşlemesiyle aranır (çok kısa parçalar atlanır ki
 * "AL" gibi parçalar sıradan sözcüklerin içinde yanlış alarm vermesin);
 * numara/accession alt dizgi olarak aranır.
 */
export function deidIdentityWarnings(source: DeidIdentitySource, input: DeidMetadata | null | undefined): string[] {
  const clean = sanitizeDeidMetadata(input);
  const fields: [string, string | undefined][] = [
    ["Çalışma açıklaması", clean.studyDescription],
    ["Bölge", clean.bodyPart],
    ["Protokol adı", clean.protocolName],
  ];
  const idNeedleRaw = (source.patientId ?? "").trim();
  const idNeedle = idNeedleRaw.length >= 4 ? normalizeIdentityText(idNeedleRaw) : "";
  const accessionRaw = (source.tags ?? []).find((t) => normalizeTag(t.tag) === "00080050")?.value ?? "";
  const accessionNeedle = accessionRaw.trim().length >= 4 ? normalizeIdentityText(accessionRaw) : "";
  const nameTokens = new Set(
    normalizeIdentityText(source.patientName ?? "")
      .split(" ")
      .filter((t) => t.length >= 3),
  );
  if (!idNeedle && !accessionNeedle && nameTokens.size === 0) return [];
  const out: string[] = [];
  for (const [label, v] of fields) {
    if (!v) continue;
    const norm = normalizeIdentityText(v);
    if (!norm) continue;
    const hits: string[] = [];
    if (idNeedle && norm.includes(idNeedle)) hits.push("kimlik numarası");
    if (accessionNeedle && norm.includes(accessionNeedle)) hits.push("erişim numarası");
    if (nameTokens.size > 0 && norm.split(" ").some((t) => nameTokens.has(t))) hits.push("hasta adı parçası");
    if (hits.length) out.push(`${label}: hastaya ait değer metinde geçiyor olabilir (${hits.join(", ")})`);
  }
  return out;
}

export function deidSummary(metadata: DeidMetadata = {}): string {
  const parts = ["Belirli kimlik etiketleri yazılmadı", "UID'ler yeniden üretildi", "anonimlik doğrulanmadı"];
  if (metadata.studyDescription) parts.push("açıklama: kullanıcı girdisi");
  if (metadata.bodyPart) parts.push("bölge: kullanıcı girdisi");
  parts.push("köşe yazısı üçlemesi var, piksel temizlenmez");
  return parts.join(" · ") + ".";
}
