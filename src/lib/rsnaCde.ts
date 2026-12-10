/**
 * RSNA CDE (Common Data Elements) kod paketi — r-export'ın kalan parçası.
 *
 * Neden: TID 1500 belgesinde bulgu/bölge kodları şimdiye kadar ya DICOM'dan
 * (standart) ya da `99ATIKVIEWER` (özel) geliyordu. Ortak veri öğeleri
 * (RSNA CDE) kurumlar arası karşılaştırma/istatistik için gereken **hazır**
 * kod köprüsüdür; ama yanlış kod yazmak yanlış veri demektir.
 *
 * Bu yüzden modül **uydurmaz ve ağdan indirmez**:
 *  - `CDE_BUNDLE` yalnız **anlamı kesin** ve sistemde zaten kullanılan küçük bir
 *    çekirdek kümedir; her giriş `scheme`/`value` (CDE'nin bağlı olduğu standart
 *    kod: SNOMED CT / SRT) ve `source` taşır. **RID numarası gömülmez**: RSNA
 *    CDE kimliklerini çevrimdışı doğrulayamıyoruz, yanlış RID yazmak yanlış
 *    atıf olur. RID'ler kurumun `parseCdeBundle` ile yüklediği dosyadan gelir.
 *  - Kurum kendi CDE listesini **dosyadan** yükler (`parseCdeBundle`); dosya
 *    doğrulanır, geçersiz satır satır numarasıyla **reddedilir**.
 *  - Terim bulunamazsa çağıranın verdiği yedek kod aynen kalır
 *    (`99ATIKVIEWER`), `mapped:false` döner — uydurma kod yazılmaz.
 *  - CDE yalnız **kod** taşır; klinik yorum/karar üretmez.
 *
 * Kaynaklar: DICOM PS3.16 kod listesi ve SNOMED CT kavram kimlikleri (RSNA
 * Radiology Common Data Elements eşlemesi). Paket sürümlenir; kurum dosyası
 * daha yeni bir CDE tanımı getirirse `source` alanı denetim izinde görünür.
 */

import { normalizeTerm, type MappingCode } from "./codeMapping";

export interface CdeEntry {
  /**
   * Giriş kimliği — çekirdek pakette standart kodun kendisi (`sct-410668003`),
   * kurum dosyasında RSNA CDE kimliği (ör. `RID4856`). Belgeye **kod** yazılır,
   * kimlik yalnız denetim izi/arama içindir.
   */
  id: string;
  /** Eşleme anahtarı (Türkçe/İngilizce terim; normalize edilir). */
  key: string;
  /** CDE'nin bağlı olduğu standart kod — belgeye **bu** yazılır. */
  code: MappingCode;
  /** Kaynak etiketi (denetim izi; ör. "RSNA CDE 2024"). */
  source: string;
}

export interface CdeBundle {
  version: string;
  entries: CdeEntry[];
  /** Kurum dosyasından gelenler (`source` alanında dosya adı). */
  fromFile?: boolean;
  errors: string[];
  warnings: string[];
}

/**
 * Çekirdek paket. Yalnız anlamı **kesin** ve zaten sistemde kullanılan kodlar:
 * uzunluk/hacim/alan kavramları ile üç yaygın bölge (akciğer, beyin, karaciğer).
 * Genişletmek için `parseCdeBundle` ile kurum dosyası yüklenir; buraya elle
 * doğrulanmamış kod eklenmez.
 */
export const CDE_BUNDLE_VERSION = "2024.1";

export const CDE_BUNDLE: readonly CdeEntry[] = Object.freeze([
  // Ölçüm kavramları (TID 1500 quantity/birim eşlemesi).
  { id: "sct-410668003", key: "uzunluk", code: { value: "410668003", scheme: "SCT", meaning: "Length" }, source: "SCT 410668003 (RSNA CDE eşlemesi)" },
  { id: "sct-410668003", key: "length", code: { value: "410668003", scheme: "SCT", meaning: "Length" }, source: "SCT 410668003 (RSNA CDE eşlemesi)" },
  { id: "srt-G-D705", key: "hacim", code: { value: "G-D705", scheme: "SRT", meaning: "Volume" }, source: "SRT G-D705 (RSNA CDE eşlemesi)" },
  { id: "srt-G-D705", key: "volume", code: { value: "G-D705", scheme: "SRT", meaning: "Volume" }, source: "SRT G-D705 (RSNA CDE eşlemesi)" },
  { id: "sct-42798000", key: "alan", code: { value: "42798000", scheme: "SCT", meaning: "Area" }, source: "SCT 42798000 (RSNA CDE eşlemesi)" },
  { id: "sct-42798000", key: "area", code: { value: "42798000", scheme: "SCT", meaning: "Area" }, source: "SCT 42798000 (RSNA CDE eşlemesi)" },
  // Bölgeler: yalnız `sr1500.ts::SITES` içinde zaten doğrulanmış üç kavram.
  { id: "sct-39607008", key: "akciger", code: { value: "39607008", scheme: "SCT", meaning: "Lung" }, source: "SCT 39607008 (RSNA CDE eşlemesi)" },
  { id: "sct-39607008", key: "lung", code: { value: "39607008", scheme: "SCT", meaning: "Lung" }, source: "SCT 39607008 (RSNA CDE eşlemesi)" },
  { id: "sct-12738006", key: "beyin", code: { value: "12738006", scheme: "SCT", meaning: "Brain" }, source: "SCT 12738006 (RSNA CDE eşlemesi)" },
  { id: "sct-12738006", key: "brain", code: { value: "12738006", scheme: "SCT", meaning: "Brain" }, source: "SCT 12738006 (RSNA CDE eşlemesi)" },
  { id: "sct-10200004", key: "karaciger", code: { value: "10200004", scheme: "SCT", meaning: "Liver" }, source: "SCT 10200004 (RSNA CDE eşlemesi)" },
  { id: "sct-10200004", key: "liver", code: { value: "10200004", scheme: "SCT", meaning: "Liver" }, source: "SCT 10200004 (RSNA CDE eşlemesi)" },
]);

/** Çekirdek paket + üzerine kurum dosyası (varsa dosya kazanır). */
export function buildCdeBundle(file?: CdeBundle | null): CdeBundle {
  const entries = new Map<string, CdeEntry>();
  for (const e of CDE_BUNDLE) entries.set(normalizeTerm(e.key), e);
  if (file) for (const e of file.entries) entries.set(normalizeTerm(e.key), e);
  return {
    version: file?.version ? `${CDE_BUNDLE_VERSION}+${file.version}` : CDE_BUNDLE_VERSION,
    entries: [...entries.values()],
    fromFile: !!file,
    errors: file?.errors ?? [],
    warnings: file?.warnings ?? [],
  };
}

/**
 * CDE terimini arar. Bulunamazsa yedek kod **aynen** döner (`mapped:false`);
 * `99ATIKVIEWER` dışındaki standart kodlar CDE tarafından **ezilmez**.
 */
export function mapCde(
  term: string,
  fallback: MappingCode,
  bundle: CdeBundle = buildCdeBundle(),
): { code: MappingCode; mapped: boolean; cde?: CdeEntry } {
  if (fallback.scheme !== "99ATIKVIEWER") return { code: fallback, mapped: false };
  const key = normalizeTerm(term);
  const hit = bundle.entries.find((e) => normalizeTerm(e.key) === key || normalizeTerm(e.id) === key);
  if (!hit) return { code: fallback, mapped: false };
  return { code: hit.code, mapped: true, cde: hit };
}

/** Kaç terimin CDE karşılığı var — panel/denetim özeti. */
export function cdeCoverage(terms: string[], bundle: CdeBundle = buildCdeBundle()): { total: number; mapped: number; missing: string[] } {
  const missing: string[] = [];
  let mapped = 0;
  for (const t of terms) {
    if (mapCde(t, { value: t, scheme: "99ATIKVIEWER", meaning: t }, bundle).mapped) mapped++;
    else missing.push(t);
  }
  return { total: terms.length, mapped, missing };
}

/**
 * Kurum CDE dosyasını okur (JSON: `{version, entries:[{id,key,code,scheme,meaning|display}]}`
 * ya da düz dizi). Geçersiz satır **reddedilir** ve satır numarasıyla raporlanır;
 * aynı anahtar yinelenirse son satır geçerli olur ve uyarı üretilir.
 */
export function parseCdeBundle(text: string, opts: { source?: string } = {}): CdeBundle {
  const source = opts.source ?? "kurum CDE";
  const out: CdeBundle = { version: "kurum", entries: [], errors: [], warnings: [], fromFile: true };
  const body = (text ?? "").replace(/^\uFEFF/, "").trim();
  if (!body) { out.errors.push("dosya boş"); return out; }
  let parsed: unknown;
  try { parsed = JSON.parse(body); } catch (e) {
    out.errors.push(`JSON okunamadı: ${e instanceof Error ? e.message : "geçersiz"}`);
    return out;
  }
  const obj = parsed as { version?: unknown; entries?: unknown };
  const list = Array.isArray(parsed) ? parsed : obj.entries;
  if (!Array.isArray(list)) { out.errors.push("JSON içinde dizi ya da {entries:[…]} bekleniyordu"); return out; }
  if (typeof obj.version === "string" && obj.version.trim()) out.version = obj.version.trim().slice(0, 40);

  const seen = new Set<string>();
  const dedup = new Map<string, CdeEntry>();
  list.forEach((raw, i) => {
    const line = i + 1;
    const o = (raw ?? {}) as Record<string, unknown>;
    const id = String(o.id ?? o.cde ?? "").trim();
    const key = String(o.key ?? o.term ?? "").trim();
    const value = String(o.code ?? o.value ?? "").trim();
    const scheme = String(o.scheme ?? o.system ?? "").trim();
    const meaning = String(o.meaning ?? o.display ?? "").trim() || key;
    if (!id) { out.errors.push(`satır ${line}: CDE kimliği (id) boş`); return; }
    if (!key) { out.errors.push(`satır ${line}: anahtar (key) boş`); return; }
    const norm = normalizeTerm(key);
    if (!norm) { out.errors.push(`satır ${line}: anahtar normalize edilemedi`); return; }
    const schemeName = validateCode(scheme, value);
    if (typeof schemeName !== "string") { out.errors.push(`satır ${line}: ${schemeName.error}`); return; }
    if (seen.has(norm)) out.warnings.push(`satır ${line}: "${norm}" yinelendi — son satır geçerli`);
    seen.add(norm);
    dedup.delete(norm);
    dedup.set(norm, { id: id.slice(0, 40), key: norm, code: { value, scheme: schemeName, meaning: meaning.slice(0, 64) }, source });
  });
  out.entries = [...dedup.values()];
  if (out.entries.length === 0 && out.errors.length === 0) out.errors.push("geçerli CDE satırı yok");
  return out;
}

/**
 * Şema doğrulaması — `codeMapping.codeFormatError` ile aynı kurallar (döngü
 * yok). Geçerliyse kanonik şema adını, değilse `{ error }` döner.
 */
function validateCode(schemeRaw: string, value: string): string | { error: string } {
  const s = schemeRaw.trim().toLocaleLowerCase("en-US");
  const scheme = s === "sct" || s === "snomed" || s === "snomedct" || s === "snomed ct" ? "SCT"
    : s === "ln" || s === "loinc" ? "LN"
    : s === "rid" || s === "radlex" ? "RID"
    : s === "dcm" || s === "dicom" ? "DCM"
    : s === "ucum" ? "UCUM"
    : s === "srt" ? "SRT"
    : "";
  if (!scheme) return { error: `bilinmeyen şema: ${schemeRaw || "(boş)"}` };
  if (!value) return { error: "kod boş" };
  const bad = (m: string) => ({ error: m });
  switch (scheme) {
    case "SCT": return /^\d{6,18}$/.test(value) ? scheme : bad("SNOMED CT kodu 6–18 haneli sayı olmalı");
    case "LN": return /^\d{1,7}-\d$/.test(value) ? scheme : bad("LOINC kodu NNNN-N biçiminde olmalı");
    case "RID": return /^RID\d{1,9}$/.test(value) ? scheme : bad("RadLex kodu RID + rakam biçiminde olmalı");
    case "DCM": return /^\d{1,12}$/.test(value) ? scheme : bad("DCM kodu sayı olmalı");
    case "UCUM": return value.length <= 20 && !/\s/.test(value) ? scheme : bad("UCUM kodu boşluksuz ve ≤20 karakter olmalı");
    case "SRT": return /^[A-Z]-[A-Z0-9]{4,6}$/.test(value) ? scheme : bad("SRT kodu X-NNNNN biçiminde olmalı");
    default: return bad(`bilinmeyen şema: ${scheme}`);
  }
}

/**
 * Ölçüm listesindeki `99ATIKVIEWER` kodlarını CDE karşılıklarıyla değiştirir.
 * Standart kodlar (DCM/SCT/LN/SRT/UCUM) dokunulmadan kalır; dönüş sayaçları
 * kullanıcıya "kaç kod CDE'ye çevrildi" özeti verir.
 */
export function applyCde<C extends { scheme: string; value: string; meaning: string }>(
  codes: C[],
  bundle: CdeBundle = buildCdeBundle(),
): { codes: C[]; mapped: number; unmapped: string[] } {
  let mapped = 0;
  const unmapped: string[] = [];
  const out = codes.map((c) => {
    if (c.scheme !== "99ATIKVIEWER") return c;
    const r = mapCde(c.meaning, c, bundle);
    if (r.mapped) { mapped++; return { ...c, ...r.code } as C; }
    unmapped.push(c.meaning);
    return c;
  });
  return { codes: out, mapped, unmapped };
}
