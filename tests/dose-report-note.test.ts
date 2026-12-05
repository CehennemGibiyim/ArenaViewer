/**
 * Kümülatif dozun rapor metnine eklenmesi — saf testler.
 *
 * Kanıtlanan: seviye bazlı cümle, eşiklerin ve «klinik sınır değildir»
 * uyarısının metinde olması, **idempotent ekleme** (iki kez basmak cümleyi
 * çoğaltmaz, rakam değişince eskisini değiştirir), çıkarma ve metin koruma.
 */
import { DOSE_NOTE_RE, doseNoteLine, hasDoseNote, mergeDoseNote, stripDoseNote } from "../src/lib/doseReportNote";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};

const th = { infoDlp: 1000, warnDlp: 3000 };

// ── 1) Cümle ──
const warn = doseNoteLine({ totalDlp: 3200.44, studyCount: 3, level: "uyari", thresholds: th });
ok(warn.includes("3 çalışmada") && warn.includes("3200,4 mGy·cm"), "toplam ve çalışma sayısı yazılır (virgüllü ondalık)");
ok(warn.includes("uyarı eşiği 3000") && warn.includes("gözden geçirilmelidir"), "uyarı seviyesi eşiği ve eylemi yazar");
const info = doseNoteLine({ totalDlp: 1200, studyCount: 2, level: "bilgi", thresholds: th });
ok(info.includes("bilgi eşiği 1000") && !info.includes("gözden geçirilmelidir"), "bilgi seviyesi uyarı eylemini yazmaz");
const normal = doseNoteLine({ totalDlp: 300, studyCount: 1, level: "normal", thresholds: th });
ok(normal.includes("eşiklerinin altında"), "normal seviye eşik altı olduğunu yazar");
for (const line of [warn, info, normal]) {
  ok(line.includes("kurum politikasıdır, klinik sınır değildir"), "her cümle eşiklerin klinik sınır olmadığını söyler");
  ok(!/hasta|TCKN|\d{11}/i.test(line), "cümlede hasta kimliği yok");
}

// ── 2) Idempotent ekleme ──
const empty = mergeDoseNote("", info);
ok(empty === info, "boş metne doğrudan yazılır");
const withFindings = mergeDoseNote("Bulgular: pnömoni.", info);
ok(withFindings.startsWith("Bulgular: pnömoni.") && withFindings.includes(info), "mevcut metin korunur, not sona eklenir");
ok(withFindings.includes("\n\n"), "not ayrı paragraf olarak eklenir");

const twice = mergeDoseNote(withFindings, info);
ok(twice === withFindings, "aynı cümle ikinci kez eklenmez (idempotent)");
const updated = mergeDoseNote(withFindings, warn);
ok(updated.includes(warn) && !updated.includes(info), "rakam/eşik değişince ESKİ cümle değiştirilir (iki farklı DLP yazmaz)");
ok((updated.match(/Kümülatif doz: kayıtlı/g) ?? []).length === 1, "metinde tek kümülatif doz cümlesi kalır");

const middle = mergeDoseNote(`Findings.\n\n${info}\n\nÖneri: takip.`, warn);
ok(middle.startsWith("Findings.") && middle.endsWith("Öneri: takip."), "not metnin ortasındaysa çevresi korunur");
ok(middle.includes(warn), "ortadaki cümle güncellenir");

// ── 3) Tanıma ve çıkarma ──
ok(hasDoseNote(withFindings) && !hasDoseNote("Bulgular: pnömoni."), "not varlığı doğru tanınır");
DOSE_NOTE_RE.lastIndex = 0;
ok(stripDoseNote(withFindings) === "Bulgular: pnömoni.", "çıkarma sonrası metin temizlenir");
// Kalıp **satır başı** arar: kullanıcı metninin ortasındaki benzer ifade silinmez.
ok(stripDoseNote("yalnız not:\n" + info) === "yalnız not:", "not ayrı satırdaysa çıkarılır, çevre metin kalır");
ok(stripDoseNote("Ara not: " + info) === "Ara not: " + info, "satır başında olmayan benzer ifade silinmez");
ok(mergeDoseNote(stripDoseNote(withFindings), info) === withFindings.replace(/\n\n/, "\n\n"), "çıkar → ekle döngüsü kararlı");

// ── 4) Uç durumlar ──
const zero = doseNoteLine({ totalDlp: 0, studyCount: 0, level: "normal", thresholds: th });
ok(zero.includes("0 çalışmada toplam DLP 0,0"), "kayıt yokken de metin üretilir (uydurma değer yok)");
ok(mergeDoseNote("   \n", info) === info, "yalnız boşluk içeren metin notla değişir");

if (failed) { console.error(`\n${failed} doz notu kuralı başarısız.`); process.exit(1); }
console.log("\nDoz rapor notu kuralları geçti.");
