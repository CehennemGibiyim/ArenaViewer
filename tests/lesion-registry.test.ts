/**
 * Nodül/lezyon kayıt defteri — saf testler (a-track).
 *
 *   npx tsx tests/lesion-registry.test.ts
 *
 * Sunucu uçları burada değil `tests/lesion-registry.integration.ts` içinde
 * gerçek PostgreSQL ile sınanır; burada yalnız saf sözleşme vardır.
 */
import {
  LESION_LIMITS,
  appendLesionMeasurements,
  cleanText,
  isStaleWrite,
  lesionMeasurementsBlock,
  lesionSummary,
  normalizeLesion,
  normalizePatientKey,
  normalizePoint,
  pendingLocalImports,
  type LesionRecord,
} from "../src/lib/lesionRegistry";

let passed = 0;
const ok = (name: string, cond: boolean) => { if (!cond) throw new Error(`FAIL: ${name}`); passed++; };
const rejects = (name: string, r: { ok: boolean; code?: string }, code: string) => {
  ok(name, r.ok === false && r.code === code);
};

// ── hasta anahtarı
ok("geçerli hasta anahtarı", normalizePatientKey(" H-1024 ").ok === true);
rejects("boş hasta anahtarı", normalizePatientKey("   "), "hasta-anahtari");
rejects("uzun hasta anahtarı", normalizePatientKey("x".repeat(65)), "hasta-anahtari");
const pk = normalizePatientKey("H-1\u0000");
ok("kontrol karakteri temizlenir", pk.ok === true && pk.value === "H-1");

// ── ölçüm noktası
const p = normalizePoint({ date: "2026-02-30", diameterMm: 8 });
rejects("geçersiz takvim tarihi (30 Şubat)", p, "tarih");
rejects("tarih biçimi", normalizePoint({ date: "01.02.2026", diameterMm: 8 }), "tarih");
rejects("sıfır çap", normalizePoint({ date: "2026-01-05", diameterMm: 0 }), "cap");
rejects("aşırı çap", normalizePoint({ date: "2026-01-05", diameterMm: 201 }), "cap");
ok("virgüllü çap", normalizePoint({ date: "2026-01-05", diameterMm: "8,25" as unknown as number }).ok === true);
const solid = normalizePoint({ date: "2026-01-05", diameterMm: 8, solidMm: 9 });
rejects("solid bileşen çaptan büyük", solid, "solid");
const note = normalizePoint({ date: "2026-01-05", diameterMm: 8, note: "x".repeat(201) });
rejects("uzun not", note, "not");
const np = normalizePoint({ date: "2026-01-05", diameterMm: 8.04, solidMm: 3.96, note: "  kenar  " });
ok("nokta yuvarlanır", np.ok === true && np.value.diameterMm === 8 && np.value.solidMm === 4);
ok("not temizlenir", np.ok === true && np.value.note === "kenar");

// ── lezyon kaydı
const rec = (over: Partial<LesionRecord> = {}) => ({
  clientId: "abc123",
  label: "N1",
  location: "SÜL",
  kind: "solid" as const,
  points: [{ date: "2026-01-05", diameterMm: 8 }],
  ...over,
});
ok("geçerli kayıt", normalizeLesion(rec()).ok === true);
rejects("boş kimlik", normalizeLesion(rec({ clientId: " " })), "kimlik");
rejects("kimlikte boşluk", normalizeLesion(rec({ clientId: "a b" })), "kimlik");
rejects("boş etiket", normalizeLesion(rec({ label: "" })), "etiket");
rejects("uzun etiket", normalizeLesion(rec({ label: "e".repeat(41) })), "etiket");
rejects("uzun konum", normalizeLesion(rec({ location: "k".repeat(61) })), "konum");
rejects("geçersiz tür", normalizeLesion(rec({ kind: "kist" as never })), "tur");
rejects(
  "yinelenen tarih",
  normalizeLesion(rec({ points: [{ date: "2026-01-05", diameterMm: 8 }, { date: "2026-01-05", diameterMm: 9 }] })),
  "yinelenen-tarih",
);
const many = normalizeLesion(rec({ points: Array.from({ length: 201 }, (_, i) => ({ date: `2026-01-01`, diameterMm: 5 })) }));
rejects("nokta sınırı", many, "nokta-sayisi");
const sorted = normalizeLesion(rec({ points: [{ date: "2026-03-01", diameterMm: 9 }, { date: "2025-12-01", diameterMm: 7 }] }));
ok("noktalar tarihe göre sıralanır", sorted.ok === true && sorted.value.points[0].date === "2025-12-01");
rejects("geçersiz sürüm", normalizeLesion(rec({ updatedAt: "dün" })), "surum");
ok("sınır sabiti", LESION_LIMITS.points === 200);

// ── eşzamanlı yazım
ok("eski sürüm çakışır", isStaleWrite("2026-01-01T10:00:00.000Z", "2026-01-01T10:00:01.000Z") === true);
ok("aynı sürüm çakışmaz", isStaleWrite("2026-01-01T10:00:01.000Z", "2026-01-01T10:00:01.000Z") === false);
ok("sürüm yoksa çakışma yok (ilk kayıt)", isStaleWrite(undefined, "2026-01-01T10:00:00.000Z") === false);

// ── içe aktarma
const serverRec = normalizeLesion(rec({ clientId: "s1" }));
const localRec = normalizeLesion(rec({ clientId: "l1" }));
ok("yalnız sunucuda olmayan yerel kayıtlar aktarılır",
  serverRec.ok && localRec.ok && pendingLocalImports([serverRec.value], [serverRec.value, localRec.value]).map((r) => r.clientId).join(",") === "l1");

// ── özet + rapor metni
const records: LesionRecord[] = [
  { clientId: "a", label: "N1", location: "SÜL", kind: "solid", points: [{ date: "2026-03-01", diameterMm: 9 }, { date: "2026-01-05", diameterMm: 8 }] },
  { clientId: "b", label: "N2", location: "", kind: "ggn", points: [{ date: "2026-02-02", diameterMm: 5.5 }] },
  { clientId: "c", label: "N3", location: "", kind: "solid", points: [] },
];
ok("özet son ölçümü yazar", lesionSummary(records[0]).includes("son 9.0 mm (2026-03-01)"));
ok("ölçümsüz kayıt özeti", lesionSummary(records[2]).includes("ölçüm yok"));
const block = lesionMeasurementsBlock(records);
ok("blok başlığı", block.startsWith("Lezyon ölçümleri (sunucu kaydı)"));
ok("blok en yeni ölçümü kullanır", block.includes("N1") && block.includes("9.0 mm") && !block.includes("8.0 mm"));
ok("blok ölçümsüz lezyonu atlar", !block.split("\n").some((l) => l.startsWith("- N3")));
ok("blok hasta kimliği taşımaz", !block.includes("H-1024"));
ok("boş liste boş blok", lesionMeasurementsBlock([]) === "");
const first = appendLesionMeasurements("Kesit 3 · Uzunluk: 12 mm", block);
ok("blok eklenir", first.added === true && first.text.startsWith("Kesit 3"));
const second = appendLesionMeasurements(first.text, block);
ok("aynı blok ikinci kez eklenmez", second.added === false && second.text === first.text);
ok("boş blok metni değiştirmez", appendLesionMeasurements("abc", "").text === "abc");
ok("boş rapora blok", appendLesionMeasurements("", block).text === block);

// ── metin temizleme
ok("çoklu boşluk toparlanır", cleanText("  a  \n b ") === "a b");

console.log(`lesion-registry: ${passed} assert OK`);
