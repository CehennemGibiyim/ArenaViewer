/**
 * Alan düzeyi rol matrisi ve hasta kimliği maskeleme — t-privacy / f-kimlik-rbac.
 *
 * Kapsam: kural tablosunun bütünlüğü, rol→alan görünürlüğü, maske biçimleri,
 * değişmezlik (girdi kopyalanır), eksik alan eklenmemesi, matris özeti ve
 * **maskelemenin sunucuda** uygulandığına dair uç değişmezleri.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  FIELD_RULES, accessMatrixSummary, displayIdentifiers, fieldVisible, initials, keepLast,
  maskIdentifiers, maskValue, normalizeRole, yearOf,
} from "../src/lib/fieldAccess";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};
const eq = (a: unknown, b: unknown, msg: string) =>
  ok(JSON.stringify(a) === JSON.stringify(b), `${msg} (beklenen ${JSON.stringify(b)}, gelen ${JSON.stringify(a)})`);

const root = join(__dirname, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

// ── Kural tablosu ──────────────────────────────────────────────────────────
eq(FIELD_RULES.map((r) => r.field), ["patientName", "patientId", "patientAge", "accession", "institution", "studyDate"], "alan sırası sabit");
ok(FIELD_RULES.every((r) => r.label.trim().length > 2), "her alanın Türkçe etiketi var");
ok(FIELD_RULES.every((r) => r.rationale.trim().length >= 20), "her kuralın gerekçesi açıklanmış");
ok(FIELD_RULES.every((r) => ["bas-harf", "son-4", "gizli", "yil"].includes(r.mask)), "maske biçimleri beyaz listede");
eq(new Set(FIELD_RULES.map((r) => r.field)).size, FIELD_RULES.length, "alanlar tekrar etmez");

// ── Rol görünürlüğü ────────────────────────────────────────────────────────
for (const role of ["yonetici", "radyolog"]) {
  ok(FIELD_RULES.every((r) => fieldVisible(role, r.field)), `${role} tüm kimlik alanlarını tam görür`);
}
ok(!fieldVisible("teknisyen", "patientName") && !fieldVisible("teknisyen", "patientId"), "teknisyen hasta adı/numarasını tam görmez");
ok(!fieldVisible("teknisyen", "patientAge"), "teknisyen yaşı görmez");
ok(fieldVisible("teknisyen", "institution") && fieldVisible("teknisyen", "studyDate"), "teknisyen kurum/tarihi görür (iş akışı)");
ok(fieldVisible("misafir", "institution"), "misafir kurumu görür");
ok(!fieldVisible("misafir", "patientName"), "misafir hasta adını görmez");
for (const f of ["patientName", "patientId", "patientAge", "accession"] as const) {
  ok(!fieldVisible("arator", f), `araştırmacı ${f} alanını tam görmez (veri minimizasyonu)`);
}
ok(fieldVisible("arator", "institution"), "araştırmacı kurumu görür");
ok(!fieldVisible("arator", "studyDate"), "araştırmacı tetkik tarihini tam görmez (yalnız yıl)");
eq(normalizeRole("ARATOR"), "arator", "araştırmacı rolü tanınır (büyük harf duyarsız)");

eq(normalizeRole("RADYOLOG"), "radyolog", "rol normalizasyonu büyük harf duyarsız");
eq(normalizeRole(""), "misafir", "boş rol misafire düşer");
eq(normalizeRole("hacker"), "misafir", "bilinmeyen rol misafire düşer");
eq(normalizeRole(null), "misafir", "null rol misafire düşer");

// ── Maske biçimleri ────────────────────────────────────────────────────────
eq(initials("Ayşe Kaya"), "A. K.", "ad baş harflere indirgenir");
eq(initials("  "), "—", "boş ad tire döner");
eq(keepLast("TR-00012345"), "•••••••2345", "hasta no son 4 hane görünür");
eq(keepLast("123"), "•••", "kısa değer tamamen maskelenir");
eq(keepLast(""), "—", "boş değer tire döner");
eq(yearOf("2026-05-05"), "2026", "tarihten yıl çıkarılır");
eq(yearOf("bilinmiyor"), "—", "geçersiz tarih tire döner");

eq(maskValue("radyolog", "patientName", "Ayşe Kaya"), "Ayşe Kaya", "radyolog tam adı görür");
eq(maskValue("teknisyen", "patientName", "Ayşe Kaya"), "A. K.", "teknisyen baş harf görür");
eq(maskValue("teknisyen", "patientId", "TR-00012345"), "•••••••2345", "teknisyen son 4 haneyi görür");
eq(maskValue("teknisyen", "patientAge", "45"), "—", "teknisyen yaş için tire görür");
eq(maskValue("arator", "patientName", "Ayşe Kaya"), "A. K.", "araştırmacı hasta adını baş harf görür");
eq(maskValue("arator", "patientId", "TR-00012345"), "•••••••2345", "araştırmacı hasta no son 4 haneyi görür");
eq(maskValue("arator", "studyDate", "2026-05-05"), "2026", "araştırmacı tarihi yıl olarak görür");
eq(maskValue("misafir", "studyDate", "2026-05-05"), "2026", "misafir yalnız yılı görür");
eq(maskValue("teknisyen", "studyDate", "2026-05-05"), "2026-05-05", "teknisyen tarihi tam görür");
eq(maskValue("teknisyen", "institution", "Trabzon EAH"), "Trabzon EAH", "kurum maskelenmez");

// ── Satır maskeleme sözleşmesi ─────────────────────────────────────────────
const row = {
  patientName: "Ayşe Kaya", patientId: "TR-00012345", patientAge: "45", accession: "ACC-77881234",
  institution: "Trabzon EAH", studyDate: "2026-05-05", modality: "CT", seriesDescription: "Toraks",
};
const snapshot = JSON.parse(JSON.stringify(row));
const masked = maskIdentifiers("teknisyen", row);
eq(row, snapshot, "maskIdentifiers girdiyi değiştirmez");
eq(masked.patientName, "A. K.", "satırda ad maskelenir");
eq(masked.patientId, "•••••••2345", "satırda hasta no maskelenir");
eq(masked.patientAge, "—", "satırda yaş gizlenir");
eq(masked.modality, "CT", "klinik alanlar korunur");
eq(masked.seriesDescription, "Toraks", "seri açıklaması korunur");
ok(maskIdentifiers("teknisyen", row) !== row, "kopya döner (referans aynı değil)");

const partial = maskIdentifiers("misafir", { patientName: "Ayşe Kaya" });
eq(Object.keys(partial), ["patientName"], "eksik alanlar eklenmez");
eq(partial.patientName, "A. K.", "eksik satırda yalnız var olan alan maskelenir");

eq(displayIdentifiers("teknisyen", row), "A. K. · •••••••2345", "kimlik satırı maskeli");
eq(displayIdentifiers("radyolog", row), "Ayşe Kaya · TR-00012345", "radyolog için kimlik satırı tam");

// ── Matris özeti ───────────────────────────────────────────────────────────
const matrix = accessMatrixSummary();
eq(matrix.length, 6, "matris altı alanı kapsar");
eq(Object.keys(matrix[0].roles), ["yonetici", "radyolog", "teknisyen", "arator", "misafir"], "matris beş rolü listeler");
ok(matrix.filter((m) => ["patientName", "patientId", "patientAge", "accession"].includes(m.field)).every((m) => m.roles.arator !== "tam"),
  "araştırmacı hiçbir kimlik alanını tam görmez");
eq(matrix[0].roles.teknisyen, "maskeli (bas-harf)", "matris teknisyen ad maskesini yazar");
eq(matrix[0].roles.radyolog, "tam", "matris radyolog için tam der");
eq(matrix.find((m) => m.field === "patientAge")?.roles.misafir, "maskeli (gizli)", "yaş misafirde gizli");

// ── Sunucu tarafı bağlanma (uç değişmezleri) ───────────────────────────────
const studiesRoute = read("src/app/api/studies/route.ts");
ok(studiesRoute.includes("maskIdentifiers(a.user.role"), "çalışma listesi maskelemeyi oturum rolüyle çağırır");
ok(studiesRoute.includes("out = out.map((s) => maskIdentifiers"), "maskeleme liste yanıtının tamamına uygulanır");
ok(studiesRoute.indexOf("maskIdentifiers(a.user.role") < studiesRoute.indexOf("return NextResponse.json(out)"), "maskeleme yanıttan önce çalışır");
ok(studiesRoute.includes("fieldVisible(a.user.role"), "arama yalnız görünür alanlarda yapılır (kimlik doğrulama kanalı değil)");
ok(!/patientName[^\n]*\n[^\n]*NextResponse\.json\(out\)/.test(studiesRoute), "ham satır doğrudan döndürülmez");

for (const f of ["src/lib/fieldAccess.ts"]) {
  const src = read(f);
  ok(src.includes("Sunucuda") || src.toLowerCase().includes("sunucuda"), `${f}: maskelemenin sunucuda yapıldığı yazılı`);
  ok(!src.includes("localStorage"), `${f}: maskeleme istemci deposuna dayanmaz`);
}

// Maskeleme ucu yetkisiz çağrıya açık değildir: uçta authorize zorunlu.
ok(studiesRoute.includes("authorize(req"), "çalışma listesi oturum doğrulaması yapar");

if (failed > 0) { console.error(`\n${failed} test başarısız`); process.exit(1); }
console.log("\nTüm alan erişimi testleri geçti");
