/**
 * Ham DICOMweb yanıtlarında kimlik maskelemesi (f-kimlik-rbac kalanı) testi.
 *
 * Neden: `/api/pacs/studies` ve `/api/pacs/metadata` PACS'ten **ham** etiket
 * döndürür. Bu uçlar `fieldAccess` matrisini atlarsa arayüzde "A. Y." gören
 * teknisyen ham yanıttan "AHMET YILMAZ"ı okuyabilir — sessiz bir yetki aşımı.
 * Test, maskelemenin (a) rol matrisine uyduğunu, (b) yapıyı/UID'leri
 * bozmadığını, (c) girdiyi değiştirmediğini ve (d) denetim özetine ham değer
 * sızdırmadığını doğrular.
 */
import {
  MASKED_DICOM_TAGS, MASKED_PLACEHOLDER, maskDicomJson, maskQidoStudies, maskSummary, roleSeesFullIdentity,
} from "../src/lib/dicomwebMask";
import { maskValue } from "../src/lib/fieldAccess";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};
const eq = (a: unknown, b: unknown, msg: string) => ok(JSON.stringify(a) === JSON.stringify(b), `${msg}${JSON.stringify(a) === JSON.stringify(b) ? "" : ` (beklenen ${JSON.stringify(b)}, gelen ${JSON.stringify(a)})`}`);

/** Gerçek WADO-RS metadata'sına benzeyen küçük bir veri kümesi. */
const dataset = () => ({
  "00080016": { vr: "UI", Value: ["1.2.840.10008.5.1.4.1.1.2"] },
  "00080018": { vr: "UI", Value: ["1.2.3.4.5.6.7.8.9"] },
  "00080020": { vr: "DA", Value: ["2026-05-05"] },
  "00080050": { vr: "SH", Value: ["ACC-00012345"] },
  "00080080": { vr: "LO", Value: ["Trabzon Eğitim Araştırma"] },
  "00080090": { vr: "PN", Value: [{ Alphabetic: "AYSE^KAYA", Ideographic: "", Phonetic: "" }] },
  "00081050": { vr: "PN", Value: [{ Alphabetic: "MEHMET^DEMIR" }] },
  "00100010": { vr: "PN", Value: [{ Alphabetic: "AHMET^YILMAZ", Ideographic: "", Phonetic: "" }] },
  "00100020": { vr: "LO", Value: ["TR-00012345"] },
  "00100030": { vr: "DA", Value: ["1980-03-12"] },
  "00101010": { vr: "AS", Value: ["046Y"] },
  "00100040": { vr: "CS", Value: ["M"] },
  "0020000D": { vr: "UI", Value: ["1.2.840.113619.2.55.3.1"] },
  "00280010": { vr: "US", Value: [512] },
});

// ── Etiket tablosu tutarlılığı ──────────────────────────────────────────────
{
  const bad = MASKED_DICOM_TAGS.filter((r) => !/^[0-9A-F]{8}$/.test(r.tag));
  eq(bad.map((b) => b.tag), [], "tüm maskelenen etiketler 8 haneli büyük harf hex");
  const dup = MASKED_DICOM_TAGS.map((r) => r.tag).filter((t, i, a) => a.indexOf(t) !== i);
  eq(dup, [], "etiket listesinde tekrar yok");
  const vr = new Set(["PN", "LO", "DA", "TM", "AS", "SH"]);
  eq(MASKED_DICOM_TAGS.filter((r) => !vr.has(r.vr)).map((r) => r.name), [], "VR değerleri bilinen kümede");
  ok(MASKED_DICOM_TAGS.every((r) => r.rationale.trim().length >= 15), "her etiket kuralının gerekçesi dolu");
}

// ── radyolog: tam görünüm, maskeleme yok ────────────────────────────────────
{
  const before = dataset();
  const out = maskDicomJson(before, "radyolog");
  eq(out.masked, [], "radyolog için maskeleme gerekmez");
  eq(out.data, before, "radyolog yanıtı değişmez");
  ok(JSON.stringify(out.data).includes("AHMET^YILMAZ"), "radyolog tam hasta adını görür (klinik akış bozulmaz)");
}

// ── teknisyen: matris ile aynı sonuç ────────────────────────────────────────
{
  const src = dataset();
  const out = maskDicomJson(src, "teknisyen");
  const ds = out.data as Record<string, { vr?: string; Value: unknown[] }>;
  eq(ds["00100010"]?.Value[0], { Alphabetic: maskValue("teknisyen", "patientName", "AHMET YILMAZ"), Ideographic: "", Phonetic: "" },
    "teknisyen adı iş listesiyle aynı biçimde maskelenir (PN bileşenleri korunur)");
  eq(ds["00100020"]?.Value[0], maskValue("teknisyen", "patientId", "TR-00012345"), "hasta no son 4 hane kuralıyla maskelenir");
  eq(ds["00100030"]?.Value[0], "1980", "teknisyen doğum tarihinin yalnız yılını görür");
  eq(ds["00101010"]?.Value[0], MASKED_PLACEHOLDER, "yaş teknisyende gizlenir (matris)");
  eq(ds["00080090"]?.Value[0], { Alphabetic: "A. K.", Ideographic: "", Phonetic: "" }, "hekim adı alt rolde baş harfe iner");
  eq(ds["00081050"]?.Value[0], { Alphabetic: "M. D." }, "işlemi yapan hekimin adı da aynı politikada");
  eq(ds["00080020"]?.Value[0], maskValue("teknisyen", "studyDate", "2026-05-05"), "tetkik tarihi matrisle aynı");

  ok(JSON.stringify(out.data).includes("Trabzon"), "kurum bilgisi görünür kalır (kimlik değil)");
  eq(ds["00080050"]?.Value[0], maskValue("teknisyen", "accession", "ACC-00012345"), "accession numarası son 4 haneye iner");
  ok(out.masked.includes("PatientName") && out.masked.includes("PatientID"), "maskelenen etiketler adlarıyla raporlanır");

  // Yapı ve görüntüleme zinciri korunur
  eq(ds["00080018"]?.Value[0], "1.2.3.4.5.6.7.8.9", "SOPInstanceUID değişmez");
  eq(ds["0020000D"]?.Value[0], "1.2.840.113619.2.55.3.1", "StudyInstanceUID değişmez");
  eq(ds["00280010"], { vr: "US", Value: [512] }, "sayısal etiket (Rows) aynen korunur");
  eq(ds["00080016"]?.vr, "UI", "VR alanı korunur");
  eq(ds["00100040"], { vr: "CS", Value: ["M"] }, "cinsiyet (0008,0040 değil 0010,0040) maskelenmez — kural listesinde yok");
}

// ── arator: hiç kimlik yok ──────────────────────────────────────────────────
{
  const out = maskDicomJson(dataset(), "arator");
  const ds = out.data as Record<string, { vr?: string; Value: unknown[] }>;
  eq(ds["00100010"]?.Value[0], { Alphabetic: maskValue("arator", "patientName", "AHMET YILMAZ"), Ideographic: "", Phonetic: "" },
    "araştırmacı adı matristeki baş harf biçimini görür");
  eq(ds["00100020"]?.Value[0], maskValue("arator", "patientId", "TR-00012345"), "araştırmacı hasta nosunu matristeki son-4 biçiminde görür");
  eq(ds["00100030"]?.Value[0], MASKED_PLACEHOLDER, "araştırmacı doğum yılını da görmez");
  eq(ds["00080090"]?.Value[0], { Alphabetic: MASKED_PLACEHOLDER, Ideographic: "", Phonetic: "" }, "araştırmacı hekim adını görmez (boş bileşenler boş kalır)");

  const json = JSON.stringify(out.data);
  for (const s of ["AHMET", "YILMAZ", "TR-00012345", "AYSE", "MEHMET", "1980"]) {
    ok(!json.includes(s), `araştırmacı yanıtında "${s}" yok`);
  }
}

// ── Girdi değişmez + idempotent + dizi desteği ──────────────────────────────
{
  const src = dataset();
  const snapshot = JSON.stringify(src);
  const once = maskDicomJson(src, "arator");
  eq(JSON.stringify(src), snapshot, "girdi veri kümesi değiştirilmez (kopya)");

  const twice = maskDicomJson(once.data, "arator");
  eq(twice.data, once.data, "maskeleme idempotent");
  eq(twice.masked, [], "ikinci turda değişen etiket yok");

  const arr = maskDicomJson([dataset(), dataset()], "teknisyen");
  ok(Array.isArray(arr.data) && arr.data.length === 2, "veri kümesi dizisi desteklenir");
  const arrJson = JSON.stringify(arr.data);
  ok(!arrJson.includes("AHMET^YILMAZ") && arrJson.includes("A. Y."), "dizideki tüm kesitler maskelenir");
}

// ── QIDO çalışma listesi ────────────────────────────────────────────────────
{
  const rows = [
    { studyUid: "1.2.3", patientName: "AHMET YILMAZ", patientId: "TR-00012345", studyDate: "2026-05-05", modalities: "CT", description: "TORAKS", instances: 120 },
    { studyUid: "1.2.4", patientName: "", patientId: "", studyDate: "", modalities: "MR", description: "", instances: 3 },
  ];
  const src = JSON.stringify(rows);
  const out = maskQidoStudies(rows, "teknisyen");
  eq(JSON.stringify(rows), src, "QIDO satırları yerinde değiştirilmez");
  ok(out.data[0]?.patientName === maskValue("teknisyen", "patientName", "AHMET YILMAZ"), "QIDO hasta adı maskelenir");
  ok(out.data[0]?.patientId === maskValue("teknisyen", "patientId", "TR-00012345"), "QIDO hasta no maskelenir");
  eq(out.data[0]?.studyUid, "1.2.3", "QIDO çalışma UID'si korunur (retrieve çalışsın)");
  eq(out.data[0]?.instances, 120, "QIDO sayısal alan korunur");
  eq(out.data[1]?.patientName, "", "boş alan olduğu gibi kalır (uydurma değer yazılmaz)");

  const rad = maskQidoStudies(rows, "radyolog");
  eq(rad.masked, [], "radyolog QIDO listesinde maskeleme görmez");
  eq(rad.data[0]?.patientName, "AHMET YILMAZ", "radyolog tam adı görür");
}

// ── Yardımcılar ─────────────────────────────────────────────────────────────
{
  ok(roleSeesFullIdentity("radyolog") && roleSeesFullIdentity("yonetici"), "hekim/yönetici tam kimlik görür");
  ok(!roleSeesFullIdentity("teknisyen") && !roleSeesFullIdentity("arator") && !roleSeesFullIdentity("bilinmeyen"), "diğer/bilinmeyen roller tam kimlik görmez");

  const out = maskDicomJson(dataset(), "arator");
  const summary = maskSummary(out);
  ok(summary.includes("PatientName") && summary.endsWith(`(${out.masked.length})`), `özet etiket sayısı verir (${summary})`);
  ok(!summary.includes("YILMAZ") && !summary.includes("TR-00012345"), "özet ham değer taşımaz (denetim kaydı güvenli)");
  eq(maskSummary({ data: null, masked: [] }), "maskeleme gerekmedi", "maskeleme yoksa açıkça söylenir");
}

if (failed > 0) { console.error(`\n${failed} DICOMweb maskeleme testi başarısız`); process.exit(1); }
console.log("\nTüm DICOMweb maskeleme testleri geçti");
