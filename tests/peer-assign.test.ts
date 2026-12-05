/**
 * İkinci okuma **atama** kuralları (d-peer) — ağ ve DB yok.
 *
 * Sınanan: girdi doğrulama (kendine/rapora yazan kişiye atama reddi, not kırpma),
 * tek bekleyen atama kuralı, iptal edilen atamanın yeniden atanabilmesi,
 * gecikme eşiği (14 gün) ve özet metni/sayacı.
 */
import assert from "node:assert/strict";
import { buildRequest, dispatchTargets, parseChannels } from "../src/lib/notifyChannels";
import {
  PEER_ASSIGN_ESCALATE_DAYS,
  PEER_ASSIGN_NOTIFY_SEVERITY,
  PEER_ASSIGN_REMIND_DAYS,
  peerAssignEvent,
  reminderDecision,
  PEER_ASSIGN_OVERDUE_DAYS,
  canAssign,
  isOverdue,
  peerAssignSummary,
  validateAssignment,
  type PeerAssignRow,
} from "../src/lib/peerAssign";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};

const CTX = { actorId: 10, authorId: 3 };

/* ── 1) Girdi doğrulama ──────────────────────────────────────────────────── */
const good = validateAssignment({ assignedTo: 7, note: "  meme  US\nikinci görüş  " }, CTX);
ok(good.ok && good.ok === true && good.value.assignedTo === 7, "geçerli atama kabul edilir");
ok(good.ok ? good.value.note === "meme US ikinci görüş" : false, "not boşlukları tekilleştirilir");

const str = validateAssignment({ assignedTo: "9" }, CTX);
ok(str.ok && str.value.assignedTo === 9, "metin kimlik sayıya çevrilir");

ok(!validateAssignment(null, CTX).ok, "gövde yoksa reddedilir");
ok(!validateAssignment({}, CTX).ok, "hedef yoksa reddedilir");
ok(!validateAssignment({ assignedTo: 0 }, CTX).ok, "0 kimlik reddedilir");
ok(!validateAssignment({ assignedTo: 4.5 }, CTX).ok, "tam sayı olmayan kimlik reddedilir");
ok(!validateAssignment({ assignedTo: 1.2e9 }, CTX).ok === false, "büyük ama tam sayı kimlik kabul edilir");
const self = validateAssignment({ assignedTo: 10 }, CTX);
ok(!self.ok && /kendinize/.test(self.error), "kendine atama reddedilir (gerekçeli)");
const author = validateAssignment({ assignedTo: 3 }, CTX);
ok(!author.ok && /oluşturan/.test(author.error), "raporu yazana atama reddedilir");
ok(validateAssignment({ assignedTo: 3 }, { actorId: 10, authorId: null }).ok, "yazar bilinmiyorsa yazara atama engeli yok");
const long = validateAssignment({ assignedTo: 5, note: "x".repeat(500) }, CTX);
ok(long.ok && long.value.note.length === 200, "not 200 karaktere kırpılır");

/* ── 2) Tek bekleyen atama kuralı ────────────────────────────────────────── */
ok(canAssign(null).ok, "atama yoksa açılabilir");
ok(!canAssign("bekliyor").ok, "bekleyen atama varken ikincisi açılmaz");
ok(!canAssign("tamamlandi").ok, "tamamlanmış rapora yeni atama açılmaz");
ok(canAssign("iptal").ok, "iptal edilen atama yeniden atanabilir");
ok(canAssign("bilinmeyen").ok, "tanınmayan durum **kapatmaz** (yeniden atama denemesi kaybolmaz)");

/* ── 3) Gecikme ──────────────────────────────────────────────────────────── */
const now = Date.UTC(2026, 2, 1);
const DAY = 86_400_000;
const pending = (daysAgo: number, status = "bekliyor"): PeerAssignRow => ({
  id: 1, reportId: 100, assignedTo: 7, assignedToName: "Dr. A", assignedBy: 10, assignedByName: "Dr. B",
  note: "", status, createdAt: new Date(now - daysAgo * DAY).toISOString(), completedAt: null,
});
ok(!isOverdue(pending(13), now), "13 gün: gecikmiş değil");
ok(isOverdue(pending(15), now), "15 gün: gecikmiş");
ok(!isOverdue(pending(30, "tamamlandi"), now), "tamamlanan atama gecikmez");
ok(!isOverdue(pending(30, "iptal"), now), "iptal edilen atama gecikmez");
ok(!isOverdue({ status: "bekliyor", createdAt: "bozuk" }, now), "bozuk tarih gecikme saymaz");
ok(PEER_ASSIGN_OVERDUE_DAYS === 14, "gecikme eşiği 14 gün");

/* ── 4) Özet ─────────────────────────────────────────────────────────────── */
const rows: PeerAssignRow[] = [
  pending(20),                                                            // gecikmiş
  { ...pending(2), id: 2, reportId: 101, assignedTo: 8, assignedToName: "Dr. C" },
  { ...pending(3), id: 3, reportId: 102, assignedTo: 8, assignedToName: "Dr. C" },
  { ...pending(10, "tamamlandi"), id: 4, reportId: 103, assignedTo: 7, assignedToName: "Dr. A",
    completedAt: new Date(now - 6 * DAY).toISOString() },                  // 4 gün
  { ...pending(9, "tamamlandi"), id: 5, reportId: 104, assignedTo: 8, assignedToName: "Dr. C",
    completedAt: new Date(now - 7 * DAY).toISOString() },                  // 2 gün
  { ...pending(1, "iptal"), id: 6, reportId: 105, assignedTo: 9, assignedToName: "Dr. D" },
];
const s = peerAssignSummary(rows, now);
ok(s.total === 6 && s.pending === 3 && s.completed === 2 && s.cancelled === 1, "sayaçlar doğru (3/2/1)");
ok(s.overdue === 1, "gecikmiş atama sayısı 1");
ok(s.meanDays === 3, `ortalama tamamlanma (4+2)/2 = 3 gün (gelen ${s.meanDays})`);
ok(s.pendingBy[0]?.name === "Dr. C" && s.pendingBy[0]?.count === 2, "hekim başına bekleyen sıralaması");
ok(s.note.includes("3 bekleyen") && s.note.includes("14 günü aştı") && s.note.includes("ortalama tamamlanma 3 gün"), `özet metni (${s.note})`);

const empty = peerAssignSummary([], now);
ok(empty.total === 0 && empty.meanDays === null && empty.note.includes("ataması yok"), "boş listede ortalama null, not açık");
const noPending = peerAssignSummary(rows.filter((r) => r.status !== "bekliyor"), now);
ok(noPending.pending === 0 && noPending.overdue === 0 && !noPending.note.includes("aştı"), "bekleyen yoksa gecikme uyarısı yok");

/* ── 5) Dış kanal olayı (e-posta/SMS/webhook) ───────────────────────────── */
const ev = peerAssignEvent({
  reportId: 144,
  studyUid: "1.2.840.113619.2.55.3.604688",
  assignedToName: "Uz. Dr. Ayşe Kaya",
  byName: "Doç. Dr. Mehmet Yıldız",
  modality: "MR",
  at: "2026-03-01T09:00:00.000Z",
});
ok(ev.kind === "peer_assignment", "olay türü peer_assignment");
ok(ev.severity === PEER_ASSIGN_NOTIFY_SEVERITY && PEER_ASSIGN_NOTIFY_SEVERITY === "orta", "önem: orta (kurum eşiği orta ve altıysa iletilir)");
ok(ev.message.includes("rapor #144") && ev.message.includes("Ayşe Kaya"), `kimliksiz cümle rapor no + atanan adı taşır (${ev.message})`);
ok(!ev.message.includes("hasta") && !ev.message.includes("PID"), "mesajda hasta kimliği/numarası yok");

// Kanal eşiği: varsayılan e-posta/SMS eşikleri (yuksek/kritik) bu olayı **almaz**.
const parsed = parseChannels(JSON.stringify([
  { id: "mail", kind: "email", url: "https://gw.hastane.local/mail", to: "dr@hastane.local", enabled: true },
  { id: "sms", kind: "sms", url: "https://gw.hastane.local/sms", to: "+905550000000", enabled: true },
  { id: "hook-low", kind: "webhook", url: "https://gw.hastane.local/hook", minSeverity: "orta", enabled: true },
]));
ok(parsed.errors.length === 0, "kanal tanımı geçerli");
const targets = dispatchTargets(parsed.channels, ev).map((c) => c.id);
ok(targets.length === 1 && targets[0] === "hook-low", `yalnız eşiği düşük kanal alır (gelen ${JSON.stringify(targets)})`);

// E-posta: konu/gövde etiketi "İkinci okuma"; SMS 160 karakteri aşmaz.
const mail = parsed.channels.find((c) => c.id === "mail")!;
const mailReq = buildRequest(mail, ev).body as { event: string; subject: string; text: string; severity: string };
ok(mailReq.event === "peer_assignment" && mailReq.severity === "orta", "e-posta gövdesinde olay/önem alanı");
ok(/İkinci okuma/.test(mailReq.subject), `e-posta konusu atamayı yazar (${mailReq.subject})`);
ok(/hasta kimliği yoktur/i.test(mailReq.text), "gövde gizlilik notu taşır");

const lowChannel = parsed.channels.find((c) => c.id === "hook-low")!;
const smsChannel = { ...parsed.channels.find((c) => c.id === "sms")!, minSeverity: "bilgi" as const };
const smsReq = buildRequest(smsChannel, ev).body as { text: string };
ok(smsReq.text.length <= 160, `SMS metni 160 karakteri aşmaz (${smsReq.text.length})`);
ok(smsReq.text.includes("#144"), "SMS rapor numarasını taşır");
const hookReq = buildRequest(lowChannel, ev).body as { event: string; studyUid: string };
ok(hookReq.event === "peer_assignment" && hookReq.studyUid.startsWith("1.2.840"), "webhook gövdesi çalışma UID'i taşır (hasta kimliği değil)");

// Gerekçe notu kanallara **gönderilmez** (serbest metinde hasta bilgisi olabilir).
const withNote = peerAssignEvent({ reportId: 7, studyUid: "1.2.3", assignedToName: "Dr. X", byName: "", modality: "" });
ok(!JSON.stringify(withNote).includes("gerekçe"), "olay yükünde serbest gerekçe notu yok");

/* ── 6) Hatırlatma / eşik yükseltme kararı ───────────────────────────────── */
const NOW = Date.UTC(2026, 3, 1);
const base = (over: Partial<PeerAssignRow> = {}): PeerAssignRow => ({
  ...pending(0),
  ...over,
});
const aged = (days: number, over: Partial<PeerAssignRow> = {}) =>
  base({ createdAt: new Date(NOW - days * DAY).toISOString(), ...over });

ok(PEER_ASSIGN_REMIND_DAYS === 3 && PEER_ASSIGN_ESCALATE_DAYS === 14, "eşikler: 3 gün hatırlatma, 14 gün yükseltme");
ok(reminderDecision(aged(2), NOW).action === "yok", "2 gün: hatırlatma yok (gürültü değil)");
ok(reminderDecision(aged(3), NOW).action === "hatirlat", "3 gün: hatırlatılır");
ok(reminderDecision(aged(3, { status: "tamamlandi" }), NOW).action === "yok", "kapanmış atama hatırlatılmaz");
ok(reminderDecision(aged(3, { status: "iptal" }), NOW).action === "yok", "iptal edilen atama hatırlatılmaz");
ok(reminderDecision(aged(5, { lastReminderAt: new Date(NOW - 1 * DAY).toISOString(), reminderCount: 1 }), NOW).action === "yok",
  "1 gün önce hatırlatıldıysa tekrar gönderilmez (kota)");
ok(reminderDecision(aged(10, { lastReminderAt: new Date(NOW - 4 * DAY).toISOString(), reminderCount: 1 }), NOW).action === "hatirlat",
  "4 gün geçtiyse tekrar hatırlatılır");
ok(reminderDecision(aged(14), NOW).action === "eskalasyon", "14 gün: eşik yükseltme");
ok(reminderDecision(aged(20, { escalatedAt: new Date(NOW - 5 * DAY).toISOString() }), NOW).action === "hatirlat",
  "yükseltme yapıldıysa sonrasında normal hatırlatma");
ok(reminderDecision(base({ createdAt: "bozuk" }), NOW).action === "yok", "bozuk tarihte hatırlatma yok");
ok(reminderDecision(aged(5), NOW).ageDays === 5, "yaş gün olarak döner");
ok(reminderDecision(aged(5), NOW, { remindDays: 7 }).action === "yok", "hatırlatma eşiği parametreyle değişir");
ok(reminderDecision(aged(2), NOW, { remindDays: 1 }).action === "hatirlat", "eşik düşürülünce 2 gün yeter");
const d3 = reminderDecision(aged(3), NOW);
ok(d3.reason.includes("3 gündür"), `gerekçe yaşı yazar (${d3.reason})`);

if (failed > 0) { console.error(`\n${failed} atama kuralı denetimi başarısız.`); process.exit(1); }
console.log("\nİkinci okuma atama kuralları geçti.");
