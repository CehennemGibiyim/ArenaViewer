/**
 * Kümülatif doz notu otomasyonu — saf testler (r-dose).
 *
 *   npx tsx tests/dose-note-auto.test.ts
 */
import { doseNoteLine, mergeDoseNote } from "../src/lib/doseReportNote";
import {
  CUM_NOTE_AUTO_DEFAULT,
  CUM_NOTE_AUTO_MODES,
  cumNoteAutoMessage,
  cumNoteAutoSettingKey,
  decideCumNoteAuto,
  parseCumNoteAuto,
  serializeCumNoteAuto,
} from "../src/lib/doseNoteAuto";

let passed = 0;
const ok = (name: string, cond: boolean) => { if (!cond) throw new Error(`FAIL: ${name}`); passed++; };

// ── anahtar / ayrıştırma
ok("varsayılan kapalı", CUM_NOTE_AUTO_DEFAULT === "kapali");
ok("mod listesi", CUM_NOTE_AUTO_MODES.join(",") === "kapali,acik");
ok("kurum anahtarı", cumNoteAutoSettingKey("org-a") === "dose.cumNoteAuto.org-a");
ok("genel anahtar", cumNoteAutoSettingKey("") === "dose.cumNoteAuto");
ok("kurum anahtarı boşluk kırpılır", cumNoteAutoSettingKey("  org-a  ") === "dose.cumNoteAuto.org-a");
ok("boş ayar kapalı", parseCumNoteAuto("") === "kapali");
ok("acik ayrıştırılır", parseCumNoteAuto("ACIK") === "acik");
ok("açık (diakritik) ayrıştırılır", parseCumNoteAuto("açık") === "acik");
ok("1 açık sayılır", parseCumNoteAuto("1") === "acik");
ok("on açık sayılır", parseCumNoteAuto("on") === "acik");
ok("bilinmeyen kapalı", parseCumNoteAuto("belki") === "kapali");
ok("serileştirme", serializeCumNoteAuto("acik") === "acik" && serializeCumNoteAuto("kapali") === "kapali");

// ── karar matrisi
const base = { mode: "acik" as const, status: "taslak", studyCount: 2, recommendation: "" };
ok("politika kapalıysa eklemez", decideCumNoteAuto({ ...base, mode: "kapali" }).reason === "kapali");
ok("kapalıda insert false", decideCumNoteAuto({ ...base, mode: "kapali" }).insert === false);
ok("onaylı raporda eklemez", decideCumNoteAuto({ ...base, status: "onaylandi" }).reason === "onayli");
ok("onaylıda insert false", decideCumNoteAuto({ ...base, status: "onaylandi" }).insert === false);
ok("doz yoksa eklemez", decideCumNoteAuto({ ...base, studyCount: 0 }).reason === "doz-yok");
ok("negatif/bozuk sayı doz yok", decideCumNoteAuto({ ...base, studyCount: Number.NaN }).reason === "doz-yok");
ok("hazırsa ekler", decideCumNoteAuto(base).insert === true && decideCumNoteAuto(base).reason === "hazir");

const line = doseNoteLine({
  totalDlp: 3200,
  studyCount: 2,
  level: "uyari",
  thresholds: { infoDlp: 1000, warnDlp: 3000 },
});
const withNote = mergeDoseNote("Klinik korelasyon önerilir.", line);
ok("cümle eklenir", withNote.includes("Kümülatif doz") && withNote.includes("3200,0 mGy·cm"));
ok("raporda cümle varsa tekrar eklemez", decideCumNoteAuto({ ...base, recommendation: withNote }).reason === "zaten-var");
ok("zaten-var insert false", decideCumNoteAuto({ ...base, recommendation: withNote }).insert === false);
ok("benzer ama satır başında olmayan metin engellemez", decideCumNoteAuto({ ...base, recommendation: "Not: Kümülatif doz: kayıtlı 2 çalışmada..." }).insert === true);

// ── mesajlar
ok("hazır mesajı eklendiğini söyler", cumNoteAutoMessage("hazir").includes("otomatik eklendi"));
ok("zaten-var mesajı değiştirmediğini söyler", cumNoteAutoMessage("zaten-var").includes("değiştirilmedi"));
ok("doz yok mesajı", cumNoteAutoMessage("doz-yok").includes("Kayıtlı doz olmadığı"));
ok("onaylı mesajı", cumNoteAutoMessage("onayli").includes("Onaylı raporda"));
ok("kapalı mesajı", cumNoteAutoMessage("kapali").includes("kapalı"));

console.log(`dose-note-auto: ${passed} assert OK`);
