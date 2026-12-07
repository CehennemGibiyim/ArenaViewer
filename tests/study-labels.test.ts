import {
  STUDY_LABEL_DEFS, STUDY_LABEL_IDS, foldStudyLabelEvents, isStudyLabelId, labelSummary,
  nextStudyLabelSeq, recentLabelEvents, studyLabelDef, type StudyLabelEvent,
} from "../src/lib/studyLabels";

let passed = 0;
function eq(name: string, got: unknown, want: unknown) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g !== w) throw new Error(`${name}: got ${g}, want ${w}`);
  passed++;
}
function ok(name: string, cond: boolean) { if (!cond) throw new Error(name); passed++; }

const ev = (seq: number, labelId: string, action: "ekle" | "kaldir", authorName = "Dr. A", createdAt = `2026-11-0${Math.min(seq, 9)}T10:00:00Z`): StudyLabelEvent =>
  ({ seq, labelId, action, authorId: 1, authorName, createdAt });

// ── sözlük ─────────────────────────────────────────────────────────────────
eq("yedi etiket", STUDY_LABEL_DEFS.length, 7);
eq("kimlikler tekil", new Set(STUDY_LABEL_IDS).size, STUDY_LABEL_IDS.length);
ok("kimlikler boş değil", STUDY_LABEL_DEFS.every((d) => d.id.trim() !== "" && d.label.trim() !== ""));
ok("bilinen kimlik", isStudyLabelId("acil"));
ok("bilinmeyen kimlik", !isStudyLabelId("hasta-adi"));
ok("sayı kimlik değil", !isStudyLabelId(3));
eq("tanım bulunur", studyLabelDef("egitim")?.label, "Eğitim");
eq("tanım yok", studyLabelDef("yok"), null);

// ── katlama ────────────────────────────────────────────────────────────────
eq("boş durum", foldStudyLabelEvents([]), { labels: [], version: 0, lastChangedAt: null, lastChangedBy: "" });
const added = foldStudyLabelEvents([ev(1, "acil", "ekle", "Dr. A"), ev(2, "egitim", "ekle", "Dr. B")]);
eq("iki etiket", added.labels.map((l) => l.id), ["acil", "egitim"]);
eq("sözlük sırası", added.labels.map((l) => l.label), ["Acil", "Eğitim"]);
eq("sürüm", added.version, 2);
eq("son değiştiren", added.lastChangedBy, "Dr. B");
eq("ilk ekleyen korunur", added.labels[0].addedBy, "Dr. A");

// girdi sırası karışık olsa da seq'e göre uygulanır
const unordered = foldStudyLabelEvents([ev(3, "takip", "ekle", "C"), ev(1, "acil", "ekle", "A"), ev(2, "acil", "kaldir", "B")]);
eq("sıralı katlama", unordered.labels.map((l) => l.id), ["takip"]);
eq("sıralı sürüm", unordered.version, 3);

// kaldır→yeniden ekle: ekleyen ve zaman son eklemedir
const readd = foldStudyLabelEvents([ev(1, "acil", "ekle", "A", "2026-11-01T10:00:00Z"), ev(2, "acil", "kaldir", "B"), ev(3, "acil", "ekle", "C", "2026-11-03T10:00:00Z")]);
eq("yeniden eklenen", readd.labels[0].addedBy, "C");
eq("yeniden eklenme zamanı", readd.labels[0].addedAt, "2026-11-03T10:00:00Z");

// yinelenen ekleme ilk ekleyeni ezmez
const dup = foldStudyLabelEvents([ev(1, "acil", "ekle", "A"), ev(2, "acil", "ekle", "B")]);
eq("yinelenen ekleme", dup.labels[0].addedBy, "A");
eq("yinelenen sürüm ilerler", dup.version, 2);

// aynı seq iki kez: ilki sayılır
const sameSeq = foldStudyLabelEvents([ev(1, "acil", "ekle", "A"), ev(1, "takip", "ekle", "B")]);
eq("aynı seq tek", sameSeq.labels.map((l) => l.id), ["acil"]);
eq("aynı seq sürüm", sameSeq.version, 1);

// geçersiz seq yok sayılır
eq("sıfır seq", foldStudyLabelEvents([ev(0, "acil", "ekle")]).labels.length, 0);
eq("negatif seq", foldStudyLabelEvents([ev(-2, "acil", "ekle")]).version, 0);
eq("ondalık seq", foldStudyLabelEvents([ev(1.5, "acil", "ekle")]).labels.length, 0);

// bilinmeyen etiket: görünmez ama sürüm ilerler
const unknown = foldStudyLabelEvents([ev(1, "hasta-adi", "ekle", "A")]);
eq("bilinmeyen etiket görünmez", unknown.labels.length, 0);
eq("bilinmeyen etiket sürümü ilerletir", unknown.version, 1);

// bilinmeyen kimlikle kaldırma bilineni etkilemez
const wrongRemove = foldStudyLabelEvents([ev(1, "acil", "ekle", "A"), ev(2, "ACIL", "kaldir", "B")]);
eq("büyük harf kimlik eşleşmez", wrongRemove.labels.map((l) => l.id), ["acil"]);

// ── yardımcılar ────────────────────────────────────────────────────────────
eq("sıradaki sıra", nextStudyLabelSeq(0), 1);
eq("sıradaki sıra 2", nextStudyLabelSeq(41), 42);
eq("negatif sürüm", nextStudyLabelSeq(-5), 1);
eq("son olaylar", recentLabelEvents([ev(1, "acil", "ekle"), ev(2, "egitim", "ekle"), ev(3, "takip", "ekle")], 2).map((e) => e.seq), [3, 2]);
eq("özet", labelSummary(added.labels), "Acil, Eğitim");
eq("boş özet", labelSummary([]), "");

console.log(`study-labels: ${passed} assert OK`);
