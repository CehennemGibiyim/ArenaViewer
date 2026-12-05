/**
 * İkinci okuma **atama** kuralları (d-peer) — ağ ve DB yok.
 *
 * Sınanan: girdi doğrulama (kendine/rapora yazan kişiye atama reddi, not kırpma),
 * tek bekleyen atama kuralı, iptal edilen atamanın yeniden atanabilmesi,
 * gecikme eşiği (14 gün) ve özet metni/sayacı.
 */
import assert from "node:assert/strict";
import {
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

if (failed > 0) { console.error(`\n${failed} atama kuralı denetimi başarısız.`); process.exit(1); }
console.log("\nİkinci okuma atama kuralları geçti.");
