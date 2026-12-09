/**
 * Kuruma özel etiket sözlüğü + filtre/bildirim kuralları (h-label kalanı) — ağ/DB yok.
 *
 * Sınanan: Türkçe metinden slug üretimi, kurum etiketi doğrulaması (yerleşik
 * kimlik/ad çakışması, renk, uzunluk), kurum başına sınır, sözlük birleştirme
 * (yerleşikler önce, emekliler korunur), **emekli etiketin geçmişte görünmeye
 * devam etmesi**, etiket bildirimi önem eşiği ve kimliksiz bildirim cümlesi.
 */
import {
  CUSTOM_LABEL_LIMIT,
  addCustomLabel,
  isBuiltinLabelId,
  isKnownLabelId,
  isLabelTone,
  labelDefIn,
  labelEventMessage,
  labelNotifySeverity,
  mergeLabelVocabulary,
  offeredLabels,
  shouldNotifyLabel,
  slugifyLabelId,
  validateCustomLabel,
  foldStudyLabelEvents,
  type CustomLabelRow,
  type StudyLabelEvent,
} from "../src/lib/studyLabels";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};

/* ── 1) Slug ─────────────────────────────────────────────────────────────── */
ok(slugifyLabelId("Meme Konseyi") === "meme-konseyi", "boşluk tireye döner, küçük harfe iner");
ok(slugifyLabelId("Çocuk Nöro-radyoloji") === "cocuk-noro-radyoloji", "Türkçe harfler ASCII'ye çevrilir");
ok(slugifyLabelId("IŞIN") === "isin", "I/İ/Ş doğru çevrilir");
ok(slugifyLabelId("  --Acil!!  ") === "acil", "baştaki/sondaki ayraçlar atılır");
ok(slugifyLabelId("") === "", "boş metin boş kimlik");
ok(slugifyLabelId("x".repeat(60)).length === 40, "kimlik 40 karakterle sınırlanır");

/* ── 2) Doğrulama ────────────────────────────────────────────────────────── */
const good = validateCustomLabel({ label: "Meme Konseyi", tone: "violet" });
ok(good.ok && good.value.id === "meme-konseyi" && good.value.tone === "violet", "geçerli etiket kabul edilir (kimlik addan)");
const explicit = validateCustomLabel({ label: "Meme Konseyi", id: "Meme-Kons" });
ok(explicit.ok && explicit.value.id === "meme-kons", "verilen kimlik slug'lanır");
ok(!validateCustomLabel({ label: "a" }).ok, "tek harfli ad reddedilir");
ok(!validateCustomLabel({ label: "x".repeat(41) }).ok, "41 karakter ad reddedilir");
ok(!validateCustomLabel({ label: "Acil" }).ok, "yerleşik etiket adı reddedilir");
ok(!validateCustomLabel({ label: "Yeni", id: "acil" }).ok, "yerleşik kimlik reddedilir");
ok(!validateCustomLabel({ label: "Yeni", id: "1abc" }).ok, "rakamla başlayan kimlik reddedilir");
ok(!validateCustomLabel({ label: "Yeni", tone: "pembe" }).ok, "bilinmeyen renk reddedilir");
ok(isLabelTone("sky") && !isLabelTone("mavi"), "renk listesi sabit");
ok(isBuiltinLabelId("acil") && !isBuiltinLabelId("meme-konseyi"), "yerleşik kimlik ayrımı");

/* ── 3) Ekleme kuralları ─────────────────────────────────────────────────── */
const rows: CustomLabelRow[] = [{ id: "meme-konseyi", label: "Meme Konseyi", tone: "violet", retired: false }];
ok(!addCustomLabel(rows, { label: "Meme Konseyi" }).ok, "aynı ad (büyük/küçük harf) reddedilir");
ok(!addCustomLabel(rows, { label: "MEME KONSEYİ" }).ok, "Türkçe büyük harf duyarsız tekillik");
ok(!addCustomLabel(rows, { label: "Başka ad", id: "meme-konseyi" }).ok, "aynı kimlik reddedilir");
ok(addCustomLabel(rows, { label: "Nöro Konsey" }).ok, "farklı ad kabul edilir");
const many: CustomLabelRow[] = Array.from({ length: CUSTOM_LABEL_LIMIT }, (_, i) => ({
  id: `etiket-${i}`, label: `Etiket ${i}`, tone: "slate" as const, retired: false,
}));
ok(!addCustomLabel(many, { label: "Fazlalık" }).ok, `${CUSTOM_LABEL_LIMIT + 1}. etiket reddedilir`);

/* ── 4) Sözlük birleştirme ───────────────────────────────────────────────── */
const vocab = mergeLabelVocabulary([
  ...rows,
  { id: "zeta", label: "Zeta", tone: "slate", retired: true },
  { id: "acil", label: "Çakışan", tone: "rose", retired: false }, // yerleşikle çakışır → atılır
]);
ok(vocab.length === 7 + 2, "yedi yerleşik + iki kurum etiketi (çakışan atıldı)");
ok(vocab.slice(0, 7).every((d) => !d.custom), "yerleşikler önce gelir");
ok(vocab.filter((d) => d.custom).map((d) => d.id).join(",") === "meme-konseyi,zeta", "kurum etiketleri ada göre sıralı");
ok(vocab.find((d) => d.id === "acil")?.label === "Acil", "yerleşik tanım çakışmada korunur");
ok(offeredLabels(vocab).every((d) => !d.retired), "emekli etiket yeni işaretlemede önerilmez");
ok(offeredLabels(vocab).length === vocab.length - 1, "yalnız emekli etiket önerilmez");
ok(isKnownLabelId("meme-konseyi", vocab) && !isKnownLabelId("yok-boyle", vocab), "sözlükte kimlik sorgusu");
ok(labelDefIn("zeta", vocab)?.label === "Zeta", "emekli etiket tanımı hâlâ çözülür");

/* ── 5) Katlama: kurum etiketi ve emekli etiket ──────────────────────────── */
const ev = (seq: number, labelId: string, action: "ekle" | "kaldir"): StudyLabelEvent =>
  ({ seq, labelId, action, authorId: 1, authorName: "Dr. A", createdAt: `2026-11-0${Math.min(seq, 9)}T10:00:00Z` });
const folded = foldStudyLabelEvents([ev(1, "meme-konseyi", "ekle"), ev(2, "zeta", "ekle")], vocab);
ok(folded.labels.map((l) => l.id).join(",") === "meme-konseyi,zeta", "kurum etiketleri katlanır (sözlük sırası)");
ok(folded.version === 2, "sürüm ilerler");
const unknownFold = foldStudyLabelEvents([ev(1, "silinmis-etiket", "ekle")], vocab);
ok(unknownFold.labels.length === 0 && unknownFold.version === 1, "bilinmeyen kimlik yok sayılır, sürüm ilerler");

/* ── 6) Bildirim kuralları ───────────────────────────────────────────────── */
ok(labelNotifySeverity("acil") === "yuksek", "acil → yüksek önem");
ok(labelNotifySeverity("ikinci-okuma") === "orta", "ikinci okuma → orta önem");
ok(labelNotifySeverity("meme-konseyi") === "bilgi", "kurum etiketi varsayılan olarak sessiz");
ok(!shouldNotifyLabel("takip") && shouldNotifyLabel("acil"), "yalnız yüksek/orta önem bildirim üretir");
const msg = labelEventMessage({ label: "Acil", modality: "CT", studyUid: "1.2.840.113619.2.55.3", byName: "Dr. A" });
ok(msg.includes("Acil") && msg.includes("CT") && msg.includes("1.2.840"), "bildirim etiket/modalite/UID taşır");
ok(!msg.includes("HASTA") && !msg.toLowerCase().includes("patient"), "bildirim hasta alanı taşımaz");

if (failed > 0) { console.error(`\n${failed} etiket sözlüğü denetimi başarısız.`); process.exit(1); }
console.log("\nEtiket sözlüğü/filtre/bildirim kuralları geçti.");
