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
