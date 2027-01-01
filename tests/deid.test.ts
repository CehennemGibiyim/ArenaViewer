/**
 * DICOM de-identification (w-deid) — profil, işaretler ve **gerçek bayt** doğrulaması.
 *
 * Kapsam: `dicomWrite.buildAnonymizedDicom` çıktısı küçük bir Explicit VR LE
 * çözücüyle okunur ve doğrulanmamış PS3.15 beyanlarının yokluğu, UID
 * yeniden üretimi, etiket sırası, rastgele hasta numarası ve kuruma özel etiket
 * denetimi sınanır. Ayrıca metin/etiket politikası saf fonksiyonlarla test edilir.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  ANON_ID_PATTERN, DEID_MARKERS, DEID_PROFILE, anonymizedPatientId, customDeidTags, deidSummary, deidWarnings,
  normalizeTag, sanitizeDeidMetadata, verifyAnonymizedDicomBytes, verifyDeidTags, type DeidTagValue,
} from "../src/lib/dicomDeid";
import { buildAnonymizedDicom, concat, el, enc, str, uidEl, zipAnonymized } from "../src/lib/dicomWrite";
import type { SeriesData } from "../src/lib/types";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};
const eq = (a: unknown, b: unknown, msg: string) =>
  ok(JSON.stringify(a) === JSON.stringify(b), `${msg} (beklenen ${JSON.stringify(b)}, gelen ${JSON.stringify(a)})`);

const root = join(__dirname, "..");
const read = (p: string) => {
  const abs = join(root, p);
  return readFileSync(abs, "utf8");
};

// ── Küçük DICOM çözücü (Explicit VR Little Endian) ─────────────────────────
interface ParsedTag { tag: string; vr: string; value: string }
const LONG_VR = new Set(["OB", "OW", "OF", "SQ", "UT", "UN"]);
const hex4 = (n: number) => n.toString(16).toUpperCase().padStart(4, "0");

function parseDicom(bytes: Uint8Array): ParsedTag[] {
  const dec = new TextDecoder("latin1");
  const magic = dec.decode(bytes.slice(128, 132));
  if (magic !== "DICM") throw new Error("DICM imzası yok");
  const out: ParsedTag[] = [];
  let p = 132;
  while (p + 8 <= bytes.length) {
    const group = bytes[p] | (bytes[p + 1] << 8);
    const elem = bytes[p + 2] | (bytes[p + 3] << 8);
    const vr = dec.decode(bytes.slice(p + 4, p + 6));
    let len: number;
    let start: number;
    if (LONG_VR.has(vr)) {
      len = bytes[p + 8] | (bytes[p + 9] << 8) | (bytes[p + 10] << 16) | (bytes[p + 11] << 24);
      start = p + 12;
    } else {
      len = bytes[p + 6] | (bytes[p + 7] << 8);
      start = p + 8;
    }
    const raw = bytes.slice(start, start + len);
    const tag = `${hex4(group)},${hex4(elem)}`;
    if (vr === "OW" || vr === "OB") out.push({ tag, vr, value: `<${len} bayt>` });
    else out.push({ tag, vr, value: dec.decode(raw).replace(/[\s\0]+$/g, "") });
    p = start + len;
  }
  return out;
}

const img = (v: number) => Array.from({ length: 4 * 4 }, () => v);
const series = {
  modality: "CT",
  description: "Toraks BT",
  patientName: "Ayşe Kaya",
  patientId: "TR-000123",
  studyUid: "1.2.840.113619.2.55.3.1",
  seriesUid: "1.2.840.113619.2.55.3.2",
  width: 4, height: 4,
  slices: [img(0), img(120), img(240)],
  sliceThickness: 2.5,
  sliceSpacing: 2.5,
  slicePositions: [0, 2.5, 5],
  defaultWL: 40, defaultWW: 400, pixelSpacing: 0.7,
  sopUids: ["1.2.840.113619.2.55.3.3", "1.2.840.113619.2.55.3.4", "1.2.840.113619.2.55.3.5"],
} as unknown as SeriesData;

// ── Profil ve metin politikası ─────────────────────────────────────────────
ok(DEID_PROFILE.length >= 12, "profil yeterli sayıda etiket kuralı taşır");
ok(DEID_PROFILE.every((r) => /^[0-9A-F]{4},[0-9A-F]{4}$/.test(r.tag)), "profil etiketleri gggg,eeee biçiminde");
ok(DEID_PROFILE.every((r) => r.note.trim().length >= 10), "her kuralın gerekçesi var");
eq(new Set(DEID_PROFILE.map((r) => r.tag)).size, DEID_PROFILE.length, "profilde yinelenen etiket yok");
ok(DEID_PROFILE.some((r) => r.name === "PatientName" && r.action === "sil"), "hasta adı politikası: sil");
ok(DEID_PROFILE.some((r) => r.name === "PatientBirthDate" && r.action === "sil"), "doğum tarihi politikası: sil");
ok(DEID_PROFILE.some((r) => r.name === "AccessionNumber" && r.action === "sil"), "accession politikası: sil");
ok(DEID_PROFILE.filter((r) => r.action === "uid").length >= 3, "en az üç UID yeniden üretilir");
eq(DEID_MARKERS.patientIdentityRemoved, "YES", "harici kimlik çıkarma beyanı değeri (üretim değil)");
eq(DEID_MARKERS.burnedInAnnotation, "NO", "harici piksel beyanı değeri (üretim değil)");

eq(normalizeTag("0018,1030"), "00181030", "etiket virgüllü biçimden normalize edilir");
eq(normalizeTag("(0018,1030)"), "00181030", "parantezli biçim kabul edilir");
eq(normalizeTag("0018-1030"), "00181030", "ayırıcı karakterler atılır");
eq(normalizeTag("0018"), null, "kısa etiket reddedilir");
eq(normalizeTag("zzzzzzzz"), null, "hex olmayan etiket reddedilir");

const cleanMeta = sanitizeDeidMetadata({ studyDescription: "  Toraks   BT \u0000 ", bodyPart: "chest", protocolName: "x".repeat(200) });
eq(cleanMeta.studyDescription, "Toraks BT", "açıklama kırpılır, kontrol karakteri atılır, boşluk sadeleşir");
eq(cleanMeta.bodyPart, "CHEST", "bölge büyük harfe çevrilir (DICOM CS)");
eq(cleanMeta.protocolName?.length, 64, "protokol adı 64 karaktere kırpılır");
eq(sanitizeDeidMetadata({ studyDescription: "   " }).studyDescription, undefined, "boş açıklama yazılmaz");
eq(sanitizeDeidMetadata(null), { studyDescription: undefined, bodyPart: undefined, protocolName: undefined }, "boş girdi güvenli");

const custom = customDeidTags({ DEID_CUSTOM_TAGS: "0018,1030; 00181030 ; 0010,0010 ,bozuk" });
eq(custom.tags, ["00181030", "00100010"], "kurum etiketleri normalize edilip tekilleştirilir");
eq(custom.invalid, ["bozuk"], "bozuk etiket sessizce yutulmaz");
eq(customDeidTags({}).tags, [], "ortam değişkeni yoksa liste boş");

// ── Gerçek baytlar ─────────────────────────────────────────────────────────
const anonId = anonymizedPatientId();
ok(ANON_ID_PATTERN.test(anonId), "üretilen hasta numarası ANON-* biçiminde");
ok(anonymizedPatientId() !== anonId, "her ihracat farklı hasta numarası üretir");

// Piksel değerleri yeniden yazılır, taranmaz; kimlik içeren örüntüler kalabilir.
const pixelSample = buildAnonymizedDicom({ ...series, slices: [new Int16Array(16).fill(777)] } as SeriesData)[0].bytes;
const pixelStart = (() => {
  for (let p = 132; p + 12 < pixelSample.length; p++) {
    if (pixelSample[p] === 0xe0 && pixelSample[p + 1] === 0x7f && pixelSample[p + 2] === 0x10 && pixelSample[p + 3] === 0 && pixelSample[p + 4] === 0x4f && pixelSample[p + 5] === 0x57) return p + 12;
  }
  throw new Error("PixelData etiketi bulunamadı");
})();
eq(new DataView(pixelSample.buffer, pixelSample.byteOffset + pixelStart, 2).getInt16(0, true), 777, "piksel değeri korunur; temizlendiği varsayılamaz");

const files = buildAnonymizedDicom(series);
eq(files.length, 3, "her kesit için bir dosya üretilir");
const tags = parseDicom(files[0].bytes);
const byTag = new Map(tags.map((t) => [t.tag, t.value]));

ok(!byTag.has("0012,0062"), "doğrulanmamış PatientIdentityRemoved beyanı yazılmaz");
ok(!byTag.has("0012,0063"), "doğrulanmamış deidentification yöntem beyanı yazılmaz");
ok(!byTag.has("0028,0301"), "gömülü yazı taranmadan BurnedInAnnotation=NO yazılmaz");
ok(files.every((f) => parseDicom(f.bytes).every((t) => !["0012,0062", "0012,0063", "0028,0301"].includes(t.tag))), "doğrulanmamış beyan hiçbir kesitte yazılmaz");
eq(byTag.get("0008,1030"), "ANONIMLESTIRILMIS CALISMA", "varsayılan çalışma açıklaması");
eq(byTag.get("0008,103E"), "ANONIMLESTIRILMIS SERI", "seri açıklaması sabit");
ok(!tags.some((t) => t.tag === "0010,0010"), "hasta adı etiketi hiç yazılmaz");
ok(ANON_ID_PATTERN.test(byTag.get("0010,0020") ?? ""), "hasta numarası anonim biçimde");
ok(!tags.some((t) => ["0010,0030", "0010,0040", "0008,0050", "0008,0080", "0008,0090"].includes(t.tag)),
  "doğum tarihi/cinsiyet/accession/kurum/hekim etiketleri yok");
ok((byTag.get("0020,000D") ?? "").startsWith("2.25."), "çalışma UID yeniden üretilir");
ok((byTag.get("0020,000E") ?? "").startsWith("2.25."), "seri UID yeniden üretilir");
ok((byTag.get("0008,0018") ?? "").startsWith("2.25."), "SOP UID yeniden üretilir");
ok(!tags.some((t) => /1\.2\.840\.113619/.test(t.value)), "orijinal UID'lerden hiçbiri taşınmaz");
eq(byTag.get("0008,0020"), "", "çalışma tarihi boş yazılır");

// Etiketler artan sırada olmalı (DICOM çözücüleri bekler).
const keys = tags.map((t) => `${t.tag.slice(0, 4)}${t.tag.slice(5)}`);
ok(keys.every((k, i) => i === 0 || keys[i - 1] <= k), "etiketler artan sırada yazılır");

const values: DeidTagValue[] = tags.map((t) => ({ tag: t.tag, value: t.value }));
const verdict = verifyDeidTags(values, []);
ok(!verdict.ok && verdict.findings.some((f) => f.name === "PikselVeSerbestMetin"), "yalnız etiketler anonimliği doğrulayamaz");
ok(verdict.checked >= 15, "doğrulama etiketleri sayar");

// Etiket düzenleyici girdileri dosyaya yansır.
const withMeta = parseDicom(buildAnonymizedDicom(series, "ANON-TESTAB", { studyDescription: "Arastirma serisi 7", bodyPart: "chest", protocolName: "PROT-1" })[0].bytes);
const metaMap = new Map(withMeta.map((t) => [t.tag, t.value]));
eq(metaMap.get("0008,1030"), "Arastirma serisi 7", "kullanıcı çalışma açıklaması yazılır");
eq(metaMap.get("0018,0015"), "CHEST", "kullanıcı bölgesi CS olarak yazılır");
eq(metaMap.get("0018,1030"), "PROT-1", "kullanıcı protokol adı yazılır");
eq(metaMap.get("0010,0020"), "ANON-TESTAB", "verilen anonim kimlik korunur");
const possibleName = parseDicom(buildAnonymizedDicom(series, "ANON-TESTAB", { studyDescription: "EXAMPLE NAME" })[0].bytes);
ok(possibleName.some((tag) => tag.tag === "0008,1030" && tag.value === "EXAMPLE NAME"), "serbest metin ad içerebilir ve otomatik temizlenmez");
eq(deidWarnings({ studyDescription: "EXAMPLE NAME" }), [], "kalıp uyarısı isimleri algıladığını iddia edemez");

// ── Doğrulayıcı gerçekten yakalıyor mu? ────────────────────────────────────
const tampered: DeidTagValue[] = [
  ...values,
  { tag: "0010,0010", value: "Ayşe Kaya" },
  { tag: "0010,0020", value: "TR-000123" },
  { tag: "0020,000D", value: "1.2.840.113619.2.55.3.1" },
  { tag: "0018,1030", value: "PROT-X" },
];
const bad = verifyDeidTags(tampered, ["0018,1030"]);
ok(!bad.ok, "bozulmuş çıktı doğrulamadan geçmez");
const badNames = bad.findings.map((f) => f.name).join(",");
ok(badNames.includes("PatientName"), "hasta adı bulgusu");
ok(badNames.includes("PatientID"), "anonim olmayan hasta no bulgusu");
ok(badNames.includes("StudyInstanceUID"), "orijinal UID bulgusu");
ok(badNames.includes("kuruma-ozel"), "kuruma özel etiket bulgusu");
ok(!JSON.stringify(bad).includes("Ayşe"), "bulgular açık kimlik taşımaz");
const declared = [...values, { tag: "0012,0062", value: "YES" }, { tag: "0012,0063", value: "bildirim" }, { tag: "0028,0301", value: "NO" }];
ok(!verifyDeidTags(declared).ok, "etiket beyanları piksel veya serbest metin incelemesinin yerini almaz");

// ── Bayt doğrulama kapısı: gerçek çıktı geçer, bozulmuş çıktı durur ──────
{
  const goodBytes = buildAnonymizedDicom(series)[0].bytes;
  const good = verifyAnonymizedDicomBytes(goodBytes, {
    forbiddenValues: [series.patientName, series.patientId, series.studyUid, series.seriesUid ?? "", ...(series.sopUids ?? [])],
  });
  ok(good.ok && good.hardFindings.length === 0, "kapı: gerçek yazıcı çıktısı geçer");
  ok(good.findings[0]?.name === "PikselVeSerbestMetin", "kapı: piksel sınırı her sonuçta yazılı");
  ok(good.checked >= 15, "kapı: başlık etiketleri sayılır");
  ok(!JSON.stringify(good).includes("Ayşe"), "kapı: bulgular kimlik değeri taşımaz");

  const noMagic = new Uint8Array(goodBytes);
  noMagic[128] = 0x58;
  ok(!verifyAnonymizedDicomBytes(noMagic).ok, "kapı: DICM imzası bozuksa durur");
  ok(!verifyAnonymizedDicomBytes(goodBytes.slice(0, 100)).ok, "kapı: kesik dosya durur");

  // El yapımı bozulmuş başlık: hasta adı + orijinal UID + hasta no + kurum etiketi + metinde orijinal no.
  const metaBody = concat([
    el(0x0002, 0x0001, "OB", new Uint8Array([0, 1])),
    uidEl(0x0002, 0x0003, "1.2.3.4"),
  ]);
  const glen = new Uint8Array(4);
  new DataView(glen.buffer).setUint32(0, metaBody.length, true);
  const badBytes = concat([
    new Uint8Array(128), enc.encode("DICM"),
    el(0x0002, 0x0000, "UL", glen), metaBody,
    uidEl(0x0008, 0x0018, "1.2.840.113619.2.55.3.3"),
    str(0x0008, 0x1030, "LO", `KONTROL ${series.patientId}`),
    str(0x0010, 0x0010, "PN", series.patientName),
    str(0x0010, 0x0020, "LO", series.patientId),
    str(0x0018, 0x1030, "LO", "PROT-X"),
    uidEl(0x0020, 0x000d, series.studyUid),
    uidEl(0x0020, 0x000e, series.seriesUid ?? ""),
    el(0x7fe0, 0x0010, "OW", new Uint8Array([1, 2])),
  ]);
  const badV = verifyAnonymizedDicomBytes(badBytes, {
    forbiddenValues: [series.patientName, series.patientId, series.studyUid],
    customTags: ["00181030"],
  });
  const names = badV.hardFindings.map((f) => f.name).join(",");
  ok(!badV.ok, "kapı: bozulmuş başlık geçmez");
  ok(names.includes("PatientName"), "kapı: hasta adı etiketi yakalanır");
  ok(names.includes("PatientID"), "kapı: anonim olmayan hasta no yakalanır");
  ok(names.includes("StudyInstanceUID") && names.includes("SOPInstanceUID"), "kapı: yenilenmemiş UID'ler yakalanır");
  ok(names.includes("kuruma-ozel"), "kapı: kurum etiketi yakalanır");
  ok(names.includes("StudyDescription"), "kapı: serbest metindeki orijinal değer yakalanır");
  ok(!JSON.stringify(badV).includes("Ayşe") && !JSON.stringify(badV).includes("TR-000123"), "kapı: bulgular değer sızdırmaz");

  // Yazıcı kapısı: kullanıcı metnine orijinal ad yazılırsa üretim hata ile durur.
  let threw = "";
  try {
    buildAnonymizedDicom(series, "ANON-TESTAB", { studyDescription: series.patientName });
  } catch (e) { threw = e instanceof Error ? e.message : String(e); }
  ok(threw.includes("doğrulaması başarısız") && threw.includes("StudyDescription"), "kapı: yazıcı, metindeki orijinal adı durdurur");
  ok(!threw.includes("Ayşe"), "kapı: hata iletisi kimlik değeri taşımaz");
}

// ── Kaynak değişmezleri ────────────────────────────────────────────────────
const writer = read("src/lib/dicomWrite.ts");
ok(!writer.includes("DEID_MARKERS") && writer.includes("anonymizedPatientId"), "yazıcı doğrulanmamış işaretleri üretmez");
ok(writer.includes("verifyAnonymizedDicomBytes"), "yazıcı bayt doğrulama kapısını çağırır");
ok(!writer.includes("Math.random"), "rastgele kimlik Math.random ile üretilmez");
const menu = read("src/components/ExportMenu.tsx");
ok(menu.includes("🧬 Anonim DICOM") && menu.includes("zipAnonymized"), "dışa aktarma menüsü anonim DICOM sunar");
ok(menu.includes("sanitizeDeidMetadata") && menu.includes("serbest açıklamalara kimlik yazılabilir"), "etiket düzenleyici kimlik alanlarını açmaz");
ok(deidSummary().includes("köşe yazısı üçlemesi") && deidSummary().includes("piksel temizlenmez"), "özet piksel sınırını ve köşe üçlemesini yazar");
ok(menu.includes("anonimlik doğrulanmaz") && menu.includes("serbest açıklamalara kimlik yazılabilir"), "menü piksel ve metin sınırını belirtir");
ok(read("src/components/Workstation.tsx").includes("Piksellerde ve metinde kimlik kalabilir"), "hızlı indirme onayı piksel ve metin sınırını belirtir");
const zip = zipAnonymized(series);
ok(zip.length > 100 && zip[0] === 0x50 && zip[1] === 0x4b, "ZIP (PK) üretilir");

// ── Serbest metin uyarıları: risk görünür, blok yok ─────────────────────────
{
  eq(deidWarnings({ studyDescription: "CHEST PORTABLE", bodyPart: "chest", protocolName: "TORAKS 3" }), [],
    "kimlik işareti taşımayan serbest metinde uyarı yok");

  const date = deidWarnings({ studyDescription: "KONTROL 2024-01-15" });
  eq(date.length, 1, "tarih kalıbı uyarı üretir");
  ok(date[0]?.includes("tarih") === true, `tarih uyarısı nedenini söyler (${date[0]})`);

  const tckn = deidWarnings({ protocolName: "HASTA 12345678901" });
  eq(tckn.length, 1, "11 haneli sayı uyarı üretir");
  ok(tckn[0]?.includes("11 haneli") === true, `11 hane uyarısı nedenini söyler (${tckn[0]})`);

  eq(deidWarnings({ bodyPart: "TORAKS 1234" }).length, 1, "4+ haneli sayı dizisi uyarı üretir");
  eq(deidWarnings({ studyDescription: "2024-01-15", protocolName: "12345678901" }).length, 2,
    "birden çok alan ayrı ayrı uyarılır");
  eq(deidWarnings(null), [], "boş metadata uyarı üretmez");

  // Uyarı yalnız neden döner: serbest metin geri yansıtılmaz (rapora kimlik sızmaz).
  const leak = deidWarnings({ studyDescription: "AHMET YILMAZ 2024-01-15" }).join(" ");
  ok(!leak.includes("AHMET"), "uyarı metni serbest metni geri yansıtmaz");
}

if (failed > 0) { console.error(`\n${failed} deid testi başarısız`); process.exit(1); }
console.log("\nTüm de-identification testleri geçti");
