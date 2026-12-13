/**
 * r-template — **lisans beyanlı şablon paketi** içe aktarma.
 *
 * ## Neden bu modül var
 *
 * `src/lib/templates.ts` içindeki 42 tohum şablon **bizim yazdığımız** başlangıç
 * metinleridir; RSNA RadReport veya ACR şablonu değildir. Gap tablosundaki kalan
 * iş «RSNA RadReport/ACR paketleri ve standart endikasyon sözlükleri ile
 * eşleştirme» idi. Bu paketlerin **içeriği lisanslıdır**: RSNA RadReport
 * şablonları RSNA kullanım koşullarına, ACR şablonları ACR lisansına bağlıdır ve
 * depoya **gömülemez**. Yazılım paketi dağıtmaz; kurum kendi lisanslı kopyasını
 * içe aktarır.
 *
 * ## Tasarım kararları (codeLicense.ts deseninin devamı)
 *
 *  1. **Beyan yoksa yükleme yapılmaz** (fail-closed). Paket `source`
 *     (`rsna-radreport` / `acr` / `institution`) taşır; RSNA/ACR ise geçerli bir
 *     lisans beyanı **zorunludur** ve beyan paketle birlikte saklanır.
 *  2. **Beyan metni sabittir** (seçilmiş lisans türü), serbest metin değil — kullanıcı
 *     lisans uydurmaz, tür seçer. `codeLicense.LICENSE_KINDS` yeniden kullanılır.
 *  3. **Gömülü paket yok**: depoda tek bir RSNA/ACR şablon metni bulunmaz; yalnız
 *     *doğrulayıcı* ve `tests/fixtures/` altında **kurgusal** bir örnek paket vardır.
 *  4. **Doğrulama katı**: ad, modalite, gövde bölgesi ve gövde (findings/impression)
 *     zorunlu; yer tutucu olmayan boş satır reddedilir; satır sınırı vardır ve
 *     **kırpma yapılmaz** (fazlası reddedilir, sessiz kayıp yok).
 *  5. **Tekilleştirme**: aynı `name` (Türkçe yerel büyük/küçük harf duyarsız) iki
 *     kez gelemez — kurum içi tohum şablonla çakışma da çağıranın `existingNames`
 *     kümesiyle yakalanır.
 *  6. **Köken izlenir**: her satır `source` + `licenseNote` taşır; rapor çıktısında
 *     atıf satırı üretilir (`packageAttribution`). Bu bir *beyandır*, sözleşme
 *     doğrulaması değildir — dürüst sınır olarak belgelenir.
 *
 * ## Dürüst sınırlar
 *
 * - Yazılım, kurumun lisans sözleşmesini **doğrulamaz**; beyan kaydedilir, sorumluluk
 *   kurumdadır. Beyan yanlışsa bunu tespit edecek bir mekanizma yoktur.
 * - RSNA RadReport'un **alan eşlemesi** (RadReport'un kendi şeması) birebir
 *   uygulanmaz; paket bu modülün satır şemasına (`name/modality/bodyPart/...`)
 *   dönüştürülmüş olarak gelmelidir. Otomatik şema dönüştürücü yoktur.
 * - İçe aktarma **onay akışına** (`catalogApproval`) tabi değildir; şablon kütüphanesi
 *   için ayrı onay akışı yoktur. Kurum isterse paketi onaydan geçmiş katalog olarak
 *   elle yükler.
 * - Paket içeriğinin **klinik doğruluğu** doğrulanmaz; şablonlar hekimin üzerinden
 *   geçireceği başlangıç metinleridir.
 */
import { LICENSE_KINDS, type LicenseClaim, type LicenseKind } from "./codeLicense";
import { indicationKey } from "./templateIndications";

/** Şablon paketinin kaynağı. RSNA/ACR lisanslıdır; `institution` kurumun kendi setidir. */
export type TemplateSource = "rsna-radreport" | "acr" | "institution";

export const TEMPLATE_SOURCES: { id: TemplateSource; label: string }[] = [
  { id: "rsna-radreport", label: "RSNA RadReport şablon paketi" },
  { id: "acr", label: "ACR şablon paketi" },
  { id: "institution", label: "Kurum içi şablon seti" },
];

/** Lisans gerektiren kaynaklar (beyan zorunlu). */
export const LICENSED_SOURCES: readonly TemplateSource[] = ["rsna-radreport", "acr"];

export function isTemplateSource(v: unknown): v is TemplateSource {
  return TEMPLATE_SOURCES.some((s) => s.id === v);
}

export function requiresTemplateLicense(source: TemplateSource): boolean {
  return LICENSED_SOURCES.includes(source);
}

/** Tek pakette en çok satır: liste UI'da taranabilir kalmalı (kırpma yok, red var). */
export const MAX_PACKAGE_ROWS = 500;
/** Bir satırın gövde alanı sınırı (API ile aynı: 2000 karakter). */
export const MAX_BODY_TEXT = 2000;

/** İçe aktarılacak tek şablon satırı (API şemasıyla uyumlu). */
export interface TemplatePackageRow {
  name: string;
  modality: string;
  bodyPart: string;
  indication: string;
  protocol: string;
  technique: string;
  findings: string;
  impression: string;
  recommendation: string;
}

export interface TemplatePackage {
  /** Paket kimliği (ör. `RSNA-CHEST-CT-2024`). İzlenebilirlik için zorunlu. */
  id: string;
  source: TemplateSource;
  /** Paketin sürümü (kaynağın yayımladığı sürüm; serbest metin). */
  version: string;
  rows: TemplatePackageRow[];
}

export type TemplatePackageError =
  | "kaynak-gecersiz"
  | "kimlik-bos"
  | "surum-bos"
  | "satir-bos"
  | "satir-siniri"
  | "ad-bos"
  | "modalite-bos"
  | "bolge-bos"
  | "govde-bos"
  | "govde-uzun"
  | "yinelenen-ad"
  | "tohum-cakismasi"
  | "lisans-beyani-yok";

export const PACKAGE_ERROR_TEXT: Record<TemplatePackageError, string> = {
  "kaynak-gecersiz": "Paket kaynağı geçersiz (rsna-radreport / acr / institution).",
  "kimlik-bos": "Paket kimliği boş olamaz (izlenebilirlik için zorunlu).",
  "surum-bos": "Paket sürümü boş olamaz.",
  "satir-bos": "Pakette hiç şablon satırı yok.",
  "satir-siniri": `Bir pakette en çok ${MAX_PACKAGE_ROWS} satır olabilir (kırpma yapılmaz).`,
  "ad-bos": "Şablon adı boş olamaz.",
  "modalite-bos": "Modalite kodu boş olamaz.",
  "bolge-bos": "Gövde bölgesi boş olamaz.",
  "govde-bos": "Şablon gövdesi (bulgular veya izlenim) boş olamaz.",
  "govde-uzun": `Şablon gövdesi en fazla ${MAX_BODY_TEXT} karakter olabilir.`,
  "yinelenen-ad": "Aynı şablon adı paket içinde iki kez geçemez.",
  "tohum-cakismasi": "Bu ad kurumdaki mevcut bir şablonla çakışıyor.",
  "lisans-beyani-yok": "RSNA/ACR paketi için geçerli lisans beyanı zorunlu; beyan yoksa yükleme yapılmaz.",
};

export type PackageResult<T> = { ok: true; value: T } | { ok: false; code: TemplatePackageError; error: string; row?: number };

const fail = (code: TemplatePackageError, row?: number): PackageResult<never> => ({
  ok: false,
  code,
  error: PACKAGE_ERROR_TEXT[code],
  ...(row !== undefined ? { row } : {}),
});

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** Türkçe yerel küçük harf — «BT Beyin» ile «bt beyin» aynı sayılır. */
const nameKey = (v: string): string => v.toLocaleLowerCase("tr-TR").replace(/\s+/g, " ").trim();

/**
 * Ham paketi doğrular ve normalleştirir. **Hiçbir satır sessizce atılmaz veya
 * kırpılmaz**: ilk hata satır numarasıyla döner. `existingNames` verilirse kurumdaki
 * mevcut şablon adlarıyla çakışma da reddedilir.
 *
 * Lisans kapısı ayrıdır (`licenseGate`) — burada yalnız yapı doğrulanır.
 */
export function normalizePackage(
  raw: unknown,
  existingNames?: Iterable<string>,
): PackageResult<TemplatePackage> {
  if (!raw || typeof raw !== "object") return fail("satir-bos");
  const o = raw as Record<string, unknown>;
  const source = o.source;
  if (!isTemplateSource(source)) return fail("kaynak-gecersiz");
  const id = text(o.id);
  if (!id) return fail("kimlik-bos");
  const version = text(o.version);
  if (!version) return fail("surum-bos");
  if (!Array.isArray(o.rows)) return fail("satir-bos");
  if (o.rows.length === 0) return fail("satir-bos");
  if (o.rows.length > MAX_PACKAGE_ROWS) return fail("satir-siniri");

  const existing = new Set<string>();
  for (const n of existingNames ?? []) existing.add(nameKey(String(n)));

  const seen = new Set<string>();
  const rows: TemplatePackageRow[] = [];
  for (let i = 0; i < o.rows.length; i++) {
    const r = o.rows[i];
    if (!r || typeof r !== "object") return fail("satir-bos", i + 1);
    const ro = r as Record<string, unknown>;
    const row: TemplatePackageRow = {
      name: text(ro.name),
      modality: text(ro.modality).toUpperCase(),
      bodyPart: text(ro.bodyPart).toUpperCase(),
      indication: text(ro.indication),
      protocol: text(ro.protocol),
      technique: text(ro.technique),
      findings: text(ro.findings),
      impression: text(ro.impression),
      recommendation: text(ro.recommendation),
    };
    if (!row.name) return fail("ad-bos", i + 1);
    if (!row.modality) return fail("modalite-bos", i + 1);
    if (!row.bodyPart) return fail("bolge-bos", i + 1);
    // Gövde: en az biri dolu olmalı (boş şablon kütüphaneyi kirletir).
    if (!row.findings && !row.impression) return fail("govde-bos", i + 1);
    for (const k of ["findings", "impression", "recommendation", "technique", "protocol"] as const) {
      if (row[k].length > MAX_BODY_TEXT) return fail("govde-uzun", i + 1);
    }
    const key = nameKey(row.name);
    if (seen.has(key)) return fail("yinelenen-ad", i + 1);
    if (existing.has(key)) return fail("tohum-cakismasi", i + 1);
    seen.add(key);
    rows.push(row);
  }
  return { ok: true, value: { id, source, version, rows } };
}

export type LicenseGate =
  | { ok: true; claimed: boolean; note: string }
  | { ok: false; code: "lisans-beyani-yok"; error: string };

/**
 * Lisans kapısı: lisanslı kaynakta **geçerli beyan** yoksa paket yüklenmez.
 *
 * `claim.kind` seçilmiş lisans türüdür (`codeLicense.LICENSE_KINDS`). `lisans-gerekmez`
 * beyanı **burada geçersizdir**: lisanslı bir paketi "lisans gerekmez" diyerek
 * yüklemek çelişkidir (sessizce kabul etmek beyanı anlamsızlaştırırdı).
 */
export function packageLicenseGate(source: TemplateSource, claim: LicenseClaim | null | undefined): LicenseGate {
  if (!requiresTemplateLicense(source)) {
    return { ok: true, claimed: false, note: "Kurum içi şablon seti — lisans beyanı gerekmez." };
  }
  if (!claim || claim.kind === "lisans-gerekmez") return fail("lisans-beyani-yok") as LicenseGate;
  // Beyan türü kaynakla uyumlu olmalı: RSNA → RadLex/RSNA ya da her ikisi.
  const kind: LicenseKind = claim.kind;
  const compatible = kind === "radlex-rsna" || kind === "her-ikisi";
  if (!compatible) {
    return {
      ok: false,
      code: "lisans-beyani-yok",
      error: "RSNA/ACR paketi için RadLex-RSNA (veya «her ikisi») beyanı gerekir; SNOMED-only beyan bu paketi kapsamaz.",
    };
  }
  const label = LICENSE_KINDS.find((k) => k.id === kind)?.label ?? kind;
  return { ok: true, claimed: true, note: `${label} — ${claim.by}` };
}

/** Rapor/arşiv dipnotu: paket kimliği + kaynak + sürüm + beyan. */
export function packageAttribution(pkg: TemplatePackage, claim: LicenseClaim | null | undefined): string {
  const src = TEMPLATE_SOURCES.find((s) => s.id === pkg.source)?.label ?? pkg.source;
  const gate = packageLicenseGate(pkg.source, claim);
  const claimPart = gate.ok && gate.claimed ? ` · lisans beyanı: ${gate.note}` : "";
  return `${src} "${pkg.id}" sürüm ${pkg.version} (${pkg.rows.length} şablon)${claimPart}`;
}

/**
 * Paketin kütüphanedeki **tohum olmayan** satırlarla karşılaştırılması: hangi
 * şablonlar zaten var, hangileri yeni? (Yeniden içe aktarmada görünürlük.)
 */
export function comparePackage(
  pkg: TemplatePackage,
  existing: Iterable<{ name: string }>,
): { fresh: TemplatePackageRow[]; alreadyPresent: TemplatePackageRow[] } {
  const have = new Set<string>();
  for (const e of existing) have.add(nameKey(String(e.name)));
  const fresh: TemplatePackageRow[] = [];
  const alreadyPresent: TemplatePackageRow[] = [];
  for (const r of pkg.rows) (have.has(nameKey(r.name)) ? alreadyPresent : fresh).push(r);
  return { fresh, alreadyPresent };
}

/** Paket özeti (UI/uyarı): kaç satır, kaç modalite, kaç bölge. */
export function packageSummary(pkg: TemplatePackage): string {
  const mods = new Set(pkg.rows.map((r) => r.modality)).size;
  const parts = new Set(pkg.rows.map((r) => r.bodyPart)).size;
  const inds = new Set(pkg.rows.map((r) => indicationKey(r.indication)).filter(Boolean)).size;
  return `${pkg.rows.length} şablon · ${mods} modalite · ${parts} bölge · ${inds} endikasyon`;
}

