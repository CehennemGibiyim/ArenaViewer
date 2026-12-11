/**
 * e-fhir-in — ImagingStudy → WADO-RS seri eşlemesi testleri.
 *
 * Neden test: bu eşleme "hangi görüntü nereden çekilecek" kararını verir. Yanlış
 * çalışırsa (a) uydurulmuş bir UID ile yanlış seri istenir, (b) ImagingStudy
 * içeriğinden gelen güvenilmeyen bir adres sunucuya istek attırır, (c) eksik
 * sayı "0 örnek" gibi gösterilip seri boş sanılır. Test bu üçünü kilitler.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  FHIR_SERIES_NOTE, imagingStudySeriesMap, imagingStudyUidOf, indexBundleResources, isDicomUid,
  selectFetchableSeries, validateEndpointAddress, wadoSeriesUrl,
} from "../src/lib/fhirSeries";

let pass = 0;
const ok = (c: boolean, m: string) => { if (c) { pass++; console.log(`PASS ${m}`); } else { console.error(`FAIL ${m}`); process.exitCode = 1; } };

const STUDY_UID = "1.2.840.113619.2.55.3.1234567890.111";
const SERIES_1 = "1.2.840.113619.2.55.3.1234567890.111.1";
const SERIES_2 = "1.2.840.113619.2.55.3.1234567890.111.2";

const IMG = {
  resourceType: "ImagingStudy",
  id: "img-1",
  identifier: [{ system: "urn:dicom:uid", value: `urn:oid:${STUDY_UID}` }],
  endpoint: [{ reference: "Endpoint/wado-1" }],
  series: [
    {
      uid: SERIES_1, number: 1, modality: [{ system: "http://dicom.nema.org/resources/ontology/DCM", code: "CT" }],
      description: "Toraks 1mm", numberOfInstances: 2,
      instance: [{ uid: "1.2.3.4.1" }, { uid: "1.2.3.4.2" }],
    },
    { uid: SERIES_2, number: 2, modality: [{ code: "MR" }], numberOfInstances: 40 },
    { number: 3, modality: [{ code: "CT" }], description: "UID'siz seri" },
  ],
};

// ── 1. UID doğrulama ──
ok(isDicomUid(STUDY_UID) && isDicomUid("1.2.3"), "geçerli UID");
ok(!isDicomUid("") && !isDicomUid("abc") && !isDicomUid("1..2") && !isDicomUid("1.2."), "geçersiz UID reddedilir");
ok(!isDicomUid("1".repeat(65)), "64 karakterden uzun UID reddedilir");
ok(imagingStudyUidOf(IMG) === STUDY_UID, `urn:oid: öneki kırpılır (${imagingStudyUidOf(IMG)})`);
ok(imagingStudyUidOf({ imagingStudyUid: "1.2.3" }) === "1.2.3", "imagingStudyUid alanı da kabul");
ok(imagingStudyUidOf({ imagingStudyUid: "uydurma" }) === "", "geçersiz UID boş döner (tahmin yok)");
ok(imagingStudyUidOf({ identifier: [{ system: "urn:dicom:uid", value: "urn:oid:1.2.3.4" }] }) === "1.2.3.4", "identifier'dan UID");

// ── 2. Endpoint doğrulama (güvenlik) ──
ok(validateEndpointAddress("https://pacs.kurum/dicom-web/").ok, "https adres kabul");
ok(validateEndpointAddress("https://pacs.kurum/dicom-web/").ok && (validateEndpointAddress("https://pacs.kurum/dicom-web/") as { root: string }).root === "https://pacs.kurum/dicom-web", "sondaki / atılır");
ok(!validateEndpointAddress("/dicom-web").ok, "göreli adres reddedilir");
ok(!validateEndpointAddress("ftp://pacs.kurum/x").ok, "http(s) dışı şema reddedilir");
ok(!validateEndpointAddress("https://user:pass@pacs.kurum/x").ok, "kullanıcı bilgisi taşıyan adres reddedilir");
ok(!validateEndpointAddress("https://pacs.kurum/x#frag").ok, "fragment reddedilir");
ok(!validateEndpointAddress("").ok, "boş adres reddedilir");
ok((validateEndpointAddress("http://127.0.0.1:8042/dicom-web") as { root: string }).root === "http://127.0.0.1:8042/dicom-web", "yerel PACS adresi kabul");

// ── 3. Bundle indeksi ve endpoint referansı çözümü ──
const BUNDLE = {
  resourceType: "Bundle",
  entry: [
    { resource: IMG },
    { resource: { resourceType: "Endpoint", id: "wado-1", address: "https://pacs.kurum/dicom-web", connectionType: [{ code: "dicom-wado-rs" }] } },
  ],
};
const idx = indexBundleResources(BUNDLE);
ok(idx.has("Endpoint/wado-1") && idx.has("wado-1"), "bundle indeksi hem Type/id hem id ile çözer");
ok(idx.has("ImagingStudy/img-1"), "ImagingStudy indekste");

const map = imagingStudySeriesMap(IMG, idx);
ok(map.studyUid === STUDY_UID, `çalışma UID'si (${map.studyUid})`);
ok(map.wadoRoot === "https://pacs.kurum/dicom-web", `endpoint çözüldü (${map.wadoRoot})`);
ok(map.total === 3 && map.fetchable === 2, `3 seri, 2 çekilebilir (${map.fetchable}/${map.total})`);

// ── 4. Seri alanları: UID uydurulmaz, sayı uydurulmaz ──
const s1 = map.series[0];
ok(s1.seriesUid === SERIES_1 && s1.modality === "CT", "ilk seri UID + modalite");
ok(s1.number === 1 && s1.instanceCount === 2, "seri numarası ve örnek sayısı");
ok(s1.instanceUids.length === 2 && s1.fetchable, "örnek UID'leri okundu, çekilebilir");
ok(s1.description === "Toraks 1mm", "açıklama korunur");
const s3 = map.series[2];
ok(s3.seriesUid === "" && !s3.fetchable, "UID'siz seri çekilemez olarak işaretlenir");
ok(s3.warnings.some((w) => w.includes("uydurulmaz")), `UID'siz seri gerekçe taşır (${s3.warnings[0]})`);
ok(s3.instanceCount === null, "numberOfInstances yoksa null (0 uydurulmaz)");
ok(map.series[1].instanceUids.length === 0 && map.series[1].instanceCount === 40, "örnek listesi yoksa sayı yine okunur");

// ── 5. Sayı tutarsızlığı uyarı üretir ──
const mismatch = imagingStudySeriesMap({
  resourceType: "ImagingStudy", id: "m", identifier: [{ system: "urn:dicom:uid", value: `urn:oid:${STUDY_UID}` }],
  series: [{ uid: SERIES_1, numberOfInstances: 5, instance: [{ uid: "1.2.3.4.1" }] }],
});
ok(mismatch.series[0].warnings.some((w) => w.includes("5") && w.includes("1")), `sayı/UID tutarsızlığı uyarır (${mismatch.series[0].warnings[0]})`);
const badInst = imagingStudySeriesMap({
  resourceType: "ImagingStudy", id: "b", identifier: [{ system: "urn:dicom:uid", value: `urn:oid:${STUDY_UID}` }],
  series: [{ uid: SERIES_1, instance: [{ uid: "bozuk-uid" }] }],
});
ok(badInst.series[0].instanceUids.length === 0 && badInst.series[0].warnings.some((w) => w.includes("geçersiz")), "geçersiz örnek UID atlanır + uyarı");

// ── 6. Seriye özel endpoint çalışma düzeyini geçersiz kılar ──
const perSeries = imagingStudySeriesMap({
  resourceType: "ImagingStudy", id: "p", identifier: [{ system: "urn:dicom:uid", value: `urn:oid:${STUDY_UID}` }],
  endpoint: [{ address: "https://ana-pacs/dicom-web" }],
  series: [{ uid: SERIES_1, endpoint: [{ address: "https://arsiv-pacs/dicom-web/" }] }],
});
ok(perSeries.wadoRoot === "https://arsiv-pacs/dicom-web", `seri endpoint'i öncelikli (${perSeries.wadoRoot})`);
ok(perSeries.series[0].endpointRoot === "https://arsiv-pacs/dicom-web", "seri kökü ayrıca taşınır");
const rejected = imagingStudySeriesMap({
  resourceType: "ImagingStudy", id: "r", identifier: [{ system: "urn:dicom:uid", value: `urn:oid:${STUDY_UID}` }],
  endpoint: [{ address: "https://user:pw@kotu/x" }], series: [{ uid: SERIES_1 }],
});
ok(rejected.studyRoot === "" && rejected.warnings.some((w) => w.includes("reddedildi")), "güvenilmeyen endpoint reddedilir, kök boş kalır");
ok(rejected.wadoRoot === "" && rejected.warnings.some((w) => w.includes("PACS kökü")), "endpoint yoksa yapılandırılmış PACS köküne düşüleceği yazılır");

// ── 7. Seçim: yalnız çekilebilir seriler, modalite süzgeci ──
const all = selectFetchableSeries(map);
ok(all.series.length === 2 && !all.series.some((s) => !s.fetchable), `yalnız çekilebilirler (${all.series.length})`);
const ct = selectFetchableSeries(map, "CT");
ok(ct.series.length === 1 && ct.series[0].seriesUid === SERIES_1, "CT süzgeci");
const pt = selectFetchableSeries(map, "PT");
ok(pt.series.length === 0 && /PT modalitesinde çekilebilir seri yok/.test(pt.reason), `eşleşmeyen modalite boş + gerekçe (${pt.reason})`);
ok(selectFetchableSeries(imagingStudySeriesMap({ resourceType: "ImagingStudy" })).series.length === 0, "seri yoksa seçim boş");

// ── 8. WADO adresi ──
ok(wadoSeriesUrl("https://pacs.kurum/dicom-web/", STUDY_UID, SERIES_1) === `https://pacs.kurum/dicom-web/studies/${STUDY_UID}/series/${SERIES_1}`, "WADO seri adresi");
ok(wadoSeriesUrl("https://p/x", "1.2", "3.4").startsWith("https://p/x/studies/1.2/series/3.4"), "sondaki / tekrarlanmaz");

// ── 9. Özet ve dürüst not ──
ok(map.summary.includes("2/3") && map.summary.includes("UID eksik"), `özet kısmi durumu yazar (${map.summary})`);
ok(imagingStudySeriesMap(BUNDLE.entry[0].resource, idx).summary.includes("tamamı") === false, "seri endpoint ref çözülmeden tam sayılmaz (URI yoksa)")
ok(FHIR_SERIES_NOTE.includes("kanıtlamaz") && FHIR_SERIES_NOTE.includes("uydurulmaz"), "not sınırı abartmaz");

// ── 10. Saf modül: ağ çağrısı yok ──
const src = readFileSync(new URL("../src/lib/fhirSeries.ts", import.meta.url), "utf8");
ok(!/fetch\(|https?:\/\/["'`]/.test(src), "modül ağ çağrısı yapmaz");

assert.equal(imagingStudySeriesMap(IMG, idx).total, 3);
console.log(`\nFHIR seri eşlemesi testleri geçti (${pass} doğrulama).`);
