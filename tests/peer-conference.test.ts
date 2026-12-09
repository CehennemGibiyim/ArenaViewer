/**
 * RADPEER **konferans/toplantı** kuralları (d-peer kalanı) — ağ ve DB yok.
 *
 * Sınanan: toplantı başlığı doğrulaması (gerçek takvim günü, katılımcı
 * tekilleştirme/sınır), vaka girişi (`eylem` → sorumlu + termin zorunlu),
 * sunucu tarafı puan çözümü, gündem tekilliği/sınırı, **monoton** durum
 * geçişleri ve **kimliksiz tutanak metni** (rapor numarası ve vaka notu
 * metne girmez).
 */
import assert from "node:assert/strict";
import {
  addCase,
  buildCase,
  canEditCases,
  conferenceMinutesText,
  conferenceSummary,
  conferenceTitleLine,
  CONFERENCE_PRIVACY_NOTE,
  CONF_MINUTES_MAX,
  decideTransition,
  isFutureDay,
  isValidDay,
  MAX_CASES,
  normalizeParticipants,
  PEER_CONFERENCE_STATUSES,
  removeCase,
  validateConference,
  validateConferenceCase,
  type ConferenceCase,
  type PeerConference,
} from "../src/lib/peerConference";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};

/* ── 1) Toplantı başlığı doğrulaması ─────────────────────────────────────── */
const base = {
  title: "  Kalite  toplantısı ",
  heldAt: "2026-05-04",
  chair: "Dr. A",
  participants: "Dr. A, Dr. B; Dr. A\n",
  minutes: "",
};

const conf = validateConference(base);
ok(conf.ok && conf.value.title === "Kalite toplantısı", "başlık kırpılır ve boşluklar tekilleşir");
ok(conf.ok ? conf.value.participants.length === 2 : false, "katılımcılar tekilleşir (aynı ad iki kez girmez)");
ok(!validateConference({ ...base, title: " " }).ok, "boş başlık reddedilir");
ok(!validateConference({ ...base, heldAt: "2026-02-31" }).ok, "olmayan gün (31 Şubat) reddedilir");
ok(!validateConference({ ...base, heldAt: "04.05.2026" }).ok, "Türkçe tarih biçimi kabul edilmez (YYYY-MM-DD)");
ok(!validateConference({ ...base, title: "x".repeat(121) }).ok, "121 karakter başlık reddedilir");
ok(!validateConference({ ...base, minutes: "x".repeat(CONF_MINUTES_MAX + 1) }).ok, "aşırı uzun tutanak reddedilir");
ok(validateConference({ ...base, minutes: "a\r\nb" }).ok, "CRLF tutanak normalleştirilir");

ok(isValidDay("2024-02-29"), "artık yıl 29 Şubat geçerli");
ok(!isValidDay("2025-02-29"), "artık olmayan yıl 29 Şubat geçersiz");
ok(isFutureDay("2999-01-01"), "gelecek tarih tespit edilir");

const parts = normalizeParticipants(["Dr. A", " ", "Dr. B", "Dr. C", "Dr. D", "Dr. E"]);
ok(parts.ok && parts.value.length === 5 && !parts.value.includes(""), "boş katılımcı ayıklanır");
ok(!normalizeParticipants(Array.from({ length: 21 }, (_, i) => `Dr. ${i}`)).ok, "21 katılımcı reddedilir");
ok(!normalizeParticipants(["x".repeat(81)]).ok, "81 karakter katılımcı adı reddedilir");

/* ── 2) Vaka girişi: eylem → sorumlu + termin zorunlu ──────────────────── */
const caseIn = { reportId: 12, decision: "tartisildi", owner: "", dueDate: "", note: "" };
const c1 = validateConferenceCase(caseIn);
ok(c1.ok && c1.value.reportId === 12, "geçerli vaka kabul edilir");
ok(!validateConferenceCase({ ...caseIn, reportId: 0 }).ok, "rapor numarası 0 reddedilir");
ok(!validateConferenceCase({ ...caseIn, reportId: "abc" }).ok, "metin rapor numarası reddedilir");
ok(!validateConferenceCase({ ...caseIn, decision: "sil" }).ok, "bilinmeyen karar reddedilir");
ok(!validateConferenceCase({ ...caseIn, decision: "eylem" }).ok, "eylem sorumlusuz reddedilir");
ok(!validateConferenceCase({ ...caseIn, decision: "eylem", owner: "Dr. B" }).ok, "eylem terminsiz reddedilir");
ok(!validateConferenceCase({ ...caseIn, decision: "eylem", owner: "Dr. B", dueDate: "2026-13-01" }).ok,
  "eylem geçersiz terminle reddedilir");
const act = validateConferenceCase({ ...caseIn, decision: "eylem", owner: " Dr. B ", dueDate: "2026-06-01" });
ok(act.ok && act.value.owner === "Dr. B", "eylem sorumlu + terminle kabul edilir");
ok(validateConferenceCase({ ...caseIn, dueDate: "" }).ok, "termin yalnız eylemde zorunlu");
ok(!validateConferenceCase({ ...caseIn, note: "x".repeat(301) }).ok, "301 karakter vaka notu reddedilir");

/* ── 3) Sunucu tarafı puan çözümü ───────────────────────────────────────── */
const built = buildCase(
  { reportId: 12, decision: "kapatildi", owner: "", dueDate: "", note: "iç not" },
  { reviewId: 7, result: "uyumsuz", discrepancyType: "yorum farkı" },
);
ok(built.score === 3, "uyumsuz → RADPEER 3");
ok(built.reviewId === 7 && built.discrepancyType === "yorum farkı", "ikinci okuma kimliği ve türü taşınır");
const noReview = buildCase(
  { reportId: 13, decision: "tartisildi", owner: "", dueDate: "", note: "" },
  { reviewId: null, result: null },
);
ok(noReview.score === null && noReview.reviewId === null, "ikinci okuma yoksa puan null (uydurulmaz)");

/* ── 4) Gündem: tekrar ve sınır ─────────────────────────────────────────── */
const list0: ConferenceCase[] = [];
const a1 = addCase(list0, built);
ok(a1.ok && a1.value.length === 1, "vaka gündeme eklenir");
ok(!(a1.ok ? addCase(a1.value, built) : a1).ok, "aynı rapor ikinci kez eklenmez");
ok(!removeCase(list0, 12).ok, "gündemde olmayan vaka çıkarılamaz");
const full = Array.from({ length: MAX_CASES }, (_, i) =>
  buildCase({ reportId: i + 1, decision: "tartisildi", owner: "", dueDate: "", note: "" }, { reviewId: i + 1, result: "uyumlu" }));
ok(!addCase(full, built).ok, `${MAX_CASES + 1}. vaka reddedilir`);

/* ── 5) Monoton durum geçişleri ─────────────────────────────────────────── */
ok(decideTransition("planlandi", "yapildi", { caseCount: 0 }).ok === false, "vakasız toplantı kapatılamaz");
const held = decideTransition("planlandi", "yapildi", { caseCount: 2 });
ok(held.ok && held.value.status === "yapildi", "vakalı toplantı kapatılır");
ok(decideTransition("planlandi", "iptal", { caseCount: 0 }).ok === false, "gerekçesiz iptal reddedilir");
const cancel = decideTransition("planlandi", "iptal", { caseCount: 0, cancelReason: "  başkan izinli " });
ok(cancel.ok && cancel.value.cancelReason === "başkan izinli", "iptal gerekçesi kırpılıp saklanır");
ok(decideTransition("planlandi", "iptal", { caseCount: 0, cancelReason: "x".repeat(201) }).ok === false,
  "aşırı uzun gerekçe reddedilir");
ok(decideTransition("yapildi", "iptal", { caseCount: 2 }).ok === false, "yapılmış toplantı iptal edilemez");
ok(decideTransition("yapildi", "planlandi", { caseCount: 2 }).ok === false, "yapılmış toplantı geri alınamaz");
ok(decideTransition("iptal", "yapildi", { caseCount: 1 }).ok === false, "iptal toplantı yeniden açılamaz");
ok(decideTransition("planlandi", "planlandi", { caseCount: 0 }).ok === true, "aynı durum hata değil (idempotent)");
ok(PEER_CONFERENCE_STATUSES.length === 3, "üç durum tanımlı");
ok(canEditCases("planlandi") && !canEditCases("yapildi") && !canEditCases("iptal"),
  "gündem yalnız planlanmış toplantıda düzenlenir");

/* ── 6) Özet ───────────────────────────────────────────────────────────── */
const cases: ConferenceCase[] = [
  buildCase({ reportId: 1, decision: "eylem", owner: "Dr. B", dueDate: "2026-05-01", note: "" }, { reviewId: 1, result: "uyumsuz" }),
  buildCase({ reportId: 2, decision: "eylem", owner: "Dr. C", dueDate: "2026-12-01", note: "" }, { reviewId: 2, result: "kismen-uyumlu" }),
  buildCase({ reportId: 3, decision: "egitim", owner: "", dueDate: "", note: "" }, { reviewId: 3, result: "uyumlu" }),
  buildCase({ reportId: 4, decision: "tartisildi", owner: "", dueDate: "", note: "" }, { reviewId: null, result: null }),
];
const sum = conferenceSummary({ cases }, new Date("2026-06-01T00:00:00Z"));
ok(sum.cases === 4, "vaka sayısı");
ok(sum.byDecision.eylem === 2 && sum.byDecision.egitim === 1 && sum.byDecision.tartisildi === 1, "karar dağılımı");
ok(sum.actions === 2, "eylem sayısı");
ok(sum.overdueActions === 1, "yalnız termini geçen eylem gecikmiş sayılır");
ok(sum.unscored === 1, "ikinci okuması olmayan vaka puansız sayılır");

/* ── 7) Kimliksiz tutanak metni ─────────────────────────────────────────── */
const meeting: PeerConference = {
  id: 5,
  org: "K1",
  title: "Kalite toplantısı",
  heldAt: "2026-05-04",
  chair: "Dr. A",
  participants: ["Dr. A", "Dr. B"],
  minutes: "Uzlaşıldı: meme US kontrol listesi güncellenecek.",
  status: "yapildi",
  cases,
  cancelReason: "",
  createdBy: 1,
  createdByName: "Dr. A",
  createdAt: "2026-05-01T00:00:00.000Z",
  updatedAt: "2026-05-04T00:00:00.000Z",
};
const text = conferenceMinutesText(meeting);
ok(text.includes("RADPEER kalite toplantısı — 2026-05-04"), "tutanak tarih başlığıyla başlar");
ok(text.includes("Başkan: Dr. A"), "başkan yazılır");
ok(text.includes("Katılımcılar: Dr. A, Dr. B"), "katılımcılar yazılır");
ok(text.includes("sorumlu: Dr. B") && text.includes("termin: 2026-05-01"), "eylem sorumlu + termin yazılır");
ok(text.includes("Kurum notu"), "kurum notu ayrı başlıkla eklenir");
ok(!text.includes("Rapor #") && !text.includes("#1") && !text.includes("#2"), "rapor numarası tutanağa girmez");
ok(!text.includes("34 5678"), "hasta kimliği alanı yok");
ok(!conferenceMinutesText({ ...meeting, cases: [] }).includes("Gündem (vaka"), "boş gündem açıkça yazılır");
const withNote = conferenceMinutesText({
  ...meeting,
  cases: cases.map((c) => ({ ...c, note: "Ayşe Y. — hasta 1234567" })),
});
ok(!withNote.includes("Ayşe") && !withNote.includes("1234567"), "vaka notu tutanak metnine girmez");
ok(withNote.includes("Durum: Yapıldı"), "durum etiketi Türkçe yazılır");

ok(conferenceTitleLine(meeting) === "2026-05-04 · Kalite toplantısı · Başkan: Dr. A", "tek satır başlık");
ok(conferenceTitleLine({ ...meeting, chair: "" }) === "2026-05-04 · Kalite toplantısı", "başkansız başlık");
ok(CONFERENCE_PRIVACY_NOTE.includes("Vaka notları") && CONFERENCE_PRIVACY_NOTE.includes("hasta bilgisi"),
  "paylaşım uyarısı hem not hem hasta bilgisi riskini söyler");

assert.equal(failed, 0);
if (failed > 0) { console.error(`\n${failed} konferans kuralı denetimi başarısız.`); process.exit(1); }
console.log("\nRADPEER konferans kuralları geçti.");
