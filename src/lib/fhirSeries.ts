/**
 * ImagingStudy → DICOMweb (WADO-RS) seri eşlemesi (e-fhir-in, kalan madde).
 *
 * Neden: `fhirIn.ts` bir ImagingStudy'den **çalışma düzeyinde** sipariş üretiyor
 * (StudyInstanceUID, hasta, modalite, erişim numarası). Ama FHIR ImagingStudy
 * ayrıca **serileri ve örnekleri** taşır (`series[].uid`, `series[].modality`,
 * `series[].numberOfInstances`, `series[].instance[].uid`) ve
 * `endpoint`/`series.endpoint` ile görüntünün **nereden** çekileceğini söyler.
 * Görüntüleyici bir PACS kökü yapılandırılmamışsa FHIR'in verdiği bu adresle
 * WADO-RS'yi doğrudan konuşabilir.
 *
 * Bu modül **saf**tır: ağ çağrısı yapmaz, karar üretir. Sunucu katmanı bu
 * kararı WADO-RS çağrısına çevirir; ayrıştırma böylece test edilebilir kalır.
 *
 * Dürüstlük kuralları (testle kilitli):
 *  - **UID uydurulmaz.** `series[].uid` geçerli bir DICOM UID değilse seri
 *    reddedilir ve gerekçesi yazılır; sıra numarasından UID türetilmez.
 *  - **Seri numarası ≠ UID** karıştırılmaz: `series.number` yalnız görüntüleme
 *    sırasıdır.
 *  - **Endpoint güvenliği:** yalnız mutlak `http(s)` adresler kabul edilir;
 *    kullanıcı bilgisi (`user:pass@`), fragment ve DICOMweb dışı şema reddedilir.
 *    Kök adres FHIR'in kendi (güvenilen) FHIR kökünden **bağımsız** doğrulanır —
 *    ImagingStudy içeriği dış kaynaklı veridir, körü körüne izlenmez.
 *  - **Eksik sayı uydurulmaz:** `numberOfInstances` yoksa `null` döner; 0
 *    yazılmaz (0 "boş seri" demek olurdu).
 *  - **Kısmi bilgi kısmi kalır:** UID'si olmayan seri listelenir ama
 *    `fetchable:false` ile işaretlenir; çağıran "bu seri WADO ile çekilemez"i
 *    bilir, sessizce atlamaz.
 */

export type FhirResource = Record<string, unknown>;

const asObj = (v: unknown): FhirResource => (v && typeof v === "object" ? (v as FhirResource) : {});
const asArr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const asStr = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** DICOM UID biçimi: nokta ayrımlı rakamlar, ≤64 karakter (PS3.5). */
export function isDicomUid(v: string): boolean {
  const s = (v ?? "").trim();
  return /^[0-9]+(\.[0-9]+)*$/.test(s) && s.length <= 64;
}

/** ImagingStudy UE (endpoint) kaynağından DICOMweb kökü. */
export interface SeriesEndpoint {
  /** `Endpoint.address` (doğrulanmış, sondaki `/` atılmış). */
  root: string;
  /** `Endpoint.connectionType` (varsa) — yalnız bilgi. */
  connectionType: string;
  /** Bu adres FHIR'in `series.endpoint`'inden mi geldi (yoksa ImagingStudy.endpoint). */
  scope: "series" | "study";
  /** Doğrulama uyarıları (ör. adres yoksa). */
  warnings: string[];
}

/**
 * Endpoint adresini doğrular.
 *
 * Reddedilen: göreli adres, `ftp:`/`file:`/`urn:` şeması, kullanıcı bilgisi
 * (`user:pass@host` — sır sızıntısı), fragment (`#...`). Kabul edilen: mutlak
 * `http`/`https`.
 */
export function validateEndpointAddress(address: string): { ok: true; root: string } | { ok: false; reason: string } {
  const raw = asStr(address);
  if (!raw) return { ok: false, reason: "adres boş" };
  if (!/^https?:\/\//i.test(raw)) return { ok: false, reason: "mutlak http(s) adresi olmalı" };
  let u: URL;
  try { u = new URL(raw); } catch { return { ok: false, reason: "adres ayrıştırılamadı" }; }
  if (u.username || u.password) return { ok: false, reason: "adres kullanıcı bilgisi taşıyor (reddedildi)" };
  if (u.hash) return { ok: false, reason: "adres fragment taşıyor (reddedildi)" };
  if (u.protocol !== "http:" && u.protocol !== "https:") return { ok: false, reason: `desteklenmeyen şema: ${u.protocol}` };
  return { ok: true, root: `${u.origin}${u.pathname}`.replace(/\/+$/, "") };
}

/** `Endpoint` kaynağını çözer: ya satır içi nesne ya da `{reference}` (Bundle'dan çözülür). */
function resolveEndpoint(ref: unknown, bundleIndex: Map<string, FhirResource>): FhirResource | null {
  // FHIR'de `endpoint` 0..* olduğu için gelen değer **dizi** olur; ilk geçerli
  // endpoint kullanılır (çoklu endpoint seçimi kurum politikasıdır, burada
  // "ilk bildirilen" kuralı açıkça belgelenmiştir).
  const first = Array.isArray(ref) ? ref[0] : ref;
  if (!first || typeof first !== "object") return null;
  const o = asObj(first);
  if (asStr(o.resourceType) === "Endpoint" || asStr(o.address)) return o;
  const r = asStr(o.reference);
  if (!r) return null;
  return bundleIndex.get(r) ?? bundleIndex.get(r.split("/").pop() ?? "") ?? null;
}

/** FHIR Bundle'daki kaynakları `Type/id` ve yalın `id` ile indeksler (referans çözümü için). */
export function indexBundleResources(body: unknown): Map<string, FhirResource> {
  const idx = new Map<string, FhirResource>();
  const b = asObj(body);
  if (asStr(b.resourceType) !== "Bundle") {
    const id = asStr(b.id);
    if (id) idx.set(`${asStr(b.resourceType)}/${id}`, b);
    return idx;
  }
  for (const e of asArr(b.entry)) {
    const r = asObj(asObj(e).resource);
    const id = asStr(r.id);
    if (!id) continue;
    idx.set(`${asStr(r.resourceType)}/${id}`, r);
    if (!idx.has(id)) idx.set(id, r);
  }
  return idx;
}

export interface ImagingSeriesRef {
  /** Satır kimliği: `Series/<id>` ya da `uid` — ekranda gösterilir. */
  id: string;
  /** Seri UID'si — yoksa boş ve `fetchable:false`. */
  seriesUid: string;
  /** DICOM seri numarası (`series.number`) — **UID değildir**. */
  number: number | null;
  modality: string;
  description: string;
  bodySite: string;
  /** `numberOfInstances` — yoksa null (0 yazılmaz). */
  instanceCount: number | null;
  /** Örnek UID'leri (verilmişse) — WADO ile tek tek çekim için. */
  instanceUids: string[];
  /** WADO-RS ile çekilebilir mi (geçerli seriesUid var mı). */
  fetchable: boolean;
  /** Seriye özel endpoint (varsa) — WADO kökü bu olur. */
  endpointRoot: string;
  warnings: string[];
}

export interface ImagingStudySeriesMap {
  studyUid: string;
  /** Çalışma düzeyi endpoint kökü (seriye özel yoksa kullanılır). */
  studyRoot: string;
  series: ImagingSeriesRef[];
  /** WADO-RS ile çekilebilir seri sayısı / toplam. */
  fetchable: number;
  total: number;
  /** Çekim için kullanılacak kök; boşsa çağıran yapılandırılmış PACS köküne düşer. */
  wadoRoot: string;
  warnings: string[];
  /** Tek cümlelik dürüst özet (arayüz/toast). */
  summary: string;
}

const DICOM_UID_SYSTEM = "urn:dicom:uid";

/** ImagingStudy'nin StudyInstanceUID'si (`identifier[urn:dicom:uid]`, `urn:oid:` öneki kırpılır). */
export function imagingStudyUidOf(img: FhirResource): string {
  for (const id of asArr(img.identifier)) {
    const o = asObj(id);
    if (asStr(o.system).replace(/\/$/, "") === DICOM_UID_SYSTEM) {
      const v = asStr(o.value).replace(/^urn:oid:/i, "");
      if (isDicomUid(v)) return v;
    }
  }
  const direct = asStr(img.imagingStudyUid).replace(/^urn:oid:/i, "");
  return isDicomUid(direct) ? direct : "";
}

/** `code.coding[].code` ya da doğrudan `series.modality.code` — DICOM modalite kısaltması. */
function seriesModality(series: FhirResource): string {
  const raw = asArr(series.modality)[0];
  const code = asStr(asObj(raw).code) || asStr(series.modality);
  // DICOM modalite kodları 2–4 büyük harf/rakam (CT, MR, PT, US, DX, CR, MG, OT…).
  return /^[A-Z0-9]{2,4}$/.test(code) ? code : "";
}

/**
 * ImagingStudy → seri eşlemesi.
 *
 * `bundleIndex` verilirse `series.endpoint`/`endpoint` referansları Bundle'dan
 * çözülür; verilmezse yalnız satır içi Endpoint nesneleri kullanılır.
 */
export function imagingStudySeriesMap(img: FhirResource, bundleIndex?: Map<string, FhirResource>): ImagingStudySeriesMap {
  const warnings: string[] = [];
  const idx = bundleIndex ?? new Map<string, FhirResource>();
  const studyUid = imagingStudyUidOf(img);
  if (!studyUid) warnings.push("ImagingStudy çalışma UID'si yok/geçersiz — WADO yolu kurulamaz.");

  const studyEp = resolveEndpoint(img.endpoint, idx);
  let studyRoot = "";
  let connectionType = "";
  if (studyEp) {
    const v = validateEndpointAddress(asStr(studyEp.address));
    if (v.ok) { studyRoot = v.root; connectionType = asStr(asObj(asArr(studyEp.connectionType)[0]).code) || asStr(studyEp.connectionType); }
    else warnings.push(`ImagingStudy.endpoint reddedildi: ${v.reason}`);
  }

  const series: ImagingSeriesRef[] = asArr(img.series).map((raw, i) => {
    const s = asObj(raw);
    const sWarnings: string[] = [];
    const uidRaw = asStr(s.uid).replace(/^urn:oid:/i, "");
    const seriesUid = isDicomUid(uidRaw) ? uidRaw : "";
    if (!seriesUid) sWarnings.push("series.uid yok/geçersiz — WADO ile çekilemez (UID uydurulmaz).");

    const numberRaw = s.number;
    const number = typeof numberRaw === "number" && Number.isFinite(numberRaw) ? numberRaw
      : typeof numberRaw === "string" && numberRaw.trim() && Number.isFinite(Number(numberRaw)) ? Number(numberRaw)
      : null;

    const countRaw = s.numberOfInstances;
    const count = typeof countRaw === "number" && Number.isFinite(countRaw) && countRaw >= 0 ? Math.floor(countRaw)
      : typeof countRaw === "string" && countRaw.trim() && Number.isFinite(Number(countRaw)) ? Math.floor(Number(countRaw))
      : null;

    const instanceUids: string[] = [];
    for (const inst of asArr(s.instance)) {
      const u = asStr(asObj(inst).uid).replace(/^urn:oid:/i, "");
      if (isDicomUid(u)) instanceUids.push(u);
      else sWarnings.push(`series[${i}].instance uid geçersiz — atlandı.`);
    }
    if (count !== null && instanceUids.length > 0 && instanceUids.length !== count) {
      sWarnings.push(`series[${i}]: numberOfInstances ${count} ama ${instanceUids.length} örnek UID'si var.`);
    }

    let endpointRoot = "";
    const ep = resolveEndpoint(s.endpoint, idx);
    if (ep) {
      const v = validateEndpointAddress(asStr(ep.address));
      if (v.ok) endpointRoot = v.root;
      else sWarnings.push(`series[${i}].endpoint reddedildi: ${v.reason}`);
    }

    const bodySite = asStr(asObj(asArr(s.bodySite)[0]).text);
    return {
      id: asStr(s.id) ? `Series/${asStr(s.id)}` : seriesUid || `series-${i + 1}`,
      seriesUid,
      number,
      modality: seriesModality(s),
      description: asStr(s.description),
      bodySite,
      instanceCount: count,
      instanceUids,
      fetchable: Boolean(studyUid && seriesUid),
      endpointRoot,
      warnings: sWarnings,
    };
  });

  // Seriye özel endpoint varsa WADO kökü o olur; yoksa çalışma düzeyi kök.
  const firstSeriesRoot = series.find((s) => s.endpointRoot)?.endpointRoot ?? "";
  const wadoRoot = firstSeriesRoot || studyRoot;
  if (!wadoRoot && series.length > 0) {
    warnings.push("ImagingStudy endpoint taşımıyor — WADO için yapılandırılmış PACS kökü kullanılacak.");
  }
  if (series.length === 0) warnings.push("ImagingStudy içinde seri yok.");

  const fetchable = series.filter((s) => s.fetchable).length;
  const total = series.length;
  const summary = total === 0
    ? "ImagingStudy içinde seri yok; WADO eşlemesi kurulamadı."
    : fetchable === total
      ? `${total} serinin tamamı WADO-RS ile çekilebilir${wadoRoot ? ` (köken: ${wadoRoot})` : " (PACS kökü kullanılacak)"}.`
      : `${fetchable}/${total} seri WADO-RS ile çekilebilir; ${total - fetchable} seride UID eksik.`;

  return { studyUid, studyRoot, series, fetchable, total, wadoRoot, warnings, summary };
}

/** WADO-RS seri adresi (DICOMweb: `/studies/{study}/series/{series}`). */
export function wadoSeriesUrl(root: string, studyUid: string, seriesUid: string): string {
  const base = (root ?? "").replace(/\/+$/, "");
  return `${base}/studies/${encodeURIComponent(studyUid)}/series/${encodeURIComponent(seriesUid)}`;
}

/**
 * Seri seçimi: yalnız **çekilebilir** seriler döner. `modality` verilirse o
 * modaliteye süzülür; hiç eşleşme yoksa boş dizi + gerekçe (uydurma seçim yok).
 */
export function selectFetchableSeries(map: ImagingStudySeriesMap, modality?: string): { series: ImagingSeriesRef[]; reason: string } {
  const base = map.series.filter((s) => s.fetchable);
  if (!base.length) return { series: [], reason: "Çekilebilir seri yok (UID eksik ya da seri listesi boş)." };
  const m = (modality ?? "").trim().toUpperCase();
  if (!m) return { series: base, reason: `${base.length} çekilebilir seri.` };
  const hit = base.filter((s) => s.modality === m);
  return hit.length
    ? { series: hit, reason: `${hit.length} seri ${m} modalitesinde.` }
    : { series: [], reason: `${m} modalitesinde çekilebilir seri yok (mevcut: ${[...new Set(base.map((s) => s.modality).filter(Boolean))].join(", ") || "bilinmiyor"}).` };
}

/** Arayüzdeki dürüst sınır notu. */
export const FHIR_SERIES_NOTE =
  "Seri listesi FHIR ImagingStudy kaynağından okunur; UID'si geçersiz seri çekilmez ve sayı uydurulmaz. WADO-RS adresi ImagingStudy.endpoint'inden gelir, güvenilmeyen adres reddedilir; endpoint yoksa yapılandırılmış PACS kökü kullanılır. Bu eşleme görüntünün **nereden** çekileceğini söyler, görüntünün doğru hasta olduğunu kanıtlamaz.";
