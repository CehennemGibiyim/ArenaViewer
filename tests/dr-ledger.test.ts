/**
 * g-backup-dr kalanı — DR **defteri** (hash zincirli kayıt + dışa aktarma).
 *
 * Denetimde "o gün tatbikat yapıldı mı?" sorusuna kanıt, tek tek JSON
 * satırlarıyla değil **zincirle** verilir: her kayıt önceki kaydın özetini
 * taşır. Bir satır değişirse zincir kırılır ve kırılma sırası raporlanır.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  appendLedgerEntry, DR_LEDGER_FORMAT, emptyLedger, ledgerEntryHash, ledgerToCsv, ledgerToJsonl,
  MAX_LEDGER_ENTRIES, parseLedger, verifyLedger,
} from "../src/lib/drLedger";

let pass = 0, fail = 0;
const ok = (c: boolean, m: string) => { if (c) { pass++; console.log(`PASS ${m}`); } else { fail++; console.log(`FAIL ${m}`); } };
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const H = (n: string) => sha256(n); // 64 hex

const base = { by: "yonetici.demo", kind: "drill" as const };

// ── 1. Ekleme + zincir ──
let ledger = emptyLedger();
ok(ledger.format === DR_LEDGER_FORMAT && ledger.entries.length === 0, "boş defter biçimi doğru");
const a1 = appendLedgerEntry(ledger, { ...base, at: "2026-05-01T09:00:00.000Z", summary: "4 dosya · 4 sağlam · prova başarılı", reportHash: H("r1") }, { sha256 });
ok(a1.added && a1.entry?.seq === 1 && a1.entry.prevHash === "", "ilk kayıt seq=1, prevHash boş (başlangıç)");
ledger = a1.ledger;
const a2 = appendLedgerEntry(ledger, { ...base, at: "2026-05-02T09:00:00.000Z", summary: "4 dosya · 1 hatalı", reportHash: H("r2") }, { sha256 });
ok(a2.added && a2.entry?.seq === 2 && a2.entry.prevHash === a1.entry!.hash, "ikinci kayıt önceki kaydın özetini taşır");
ledger = a2.ledger;
const a3 = appendLedgerEntry(ledger, { ...base, by: "ikinci.yonetici", at: "2026-05-03T09:00:00.000Z", summary: "provasız", reportHash: H("r3") }, { sha256 });
ledger = a3.ledger;
ok(ledger.entries.length === 3, "üç kayıt defterde");
const v = verifyLedger(ledger, sha256);
ok(v.ok && v.brokenAt === null && v.entries === 3 && !v.truncated, `zincir bütün: ${v.reason}`);
ok(ledger.entries.every((e) => /^[a-f0-9]{64}$/.test(e.hash)), "her kayıt 64 hex özet taşır");
ok(ledgerEntryHash({ ...ledger.entries[2] } as never, sha256) === ledger.entries[2].hash, "özet yeniden hesaplanabilir (deterministik)");
ok(a1.ledger.entries.length === 1 && ledger.entries.length === 3, "ekleme girdi defterini değiştirmez (saf)");

// ── 2. Idempotent: aynı kayıt iki kez işlenmez ──
const dup2 = appendLedgerEntry(ledger, { ...base, at: "2026-05-04T09:00:00.000Z", summary: "tekrar", reportHash: H("r2") }, { sha256 });
ok(!dup2.added && dup2.ledger === ledger && /sıra 2/.test(dup2.reason ?? ""), `aynı kayıt reddedilir: ${dup2.reason}`);

// ── 3. Doğrulama hataları açık ──
ok(!appendLedgerEntry(ledger, { ...base, by: "  ", at: "2026-05-05T09:00:00.000Z", summary: "x", reportHash: H("r4") }, { sha256 }).added, "boş kullanıcı reddedilir");
ok(!appendLedgerEntry(ledger, { ...base, at: "2026-05-05T09:00:00.000Z", summary: "x", reportHash: "kisa" }, { sha256 }).added, "geçersiz kaynak özeti reddedilir");

// Satır değiştirilirse zincir kırılır (özet yeniden hesaplanmadan).
const tampered = { format: DR_LEDGER_FORMAT as typeof DR_LEDGER_FORMAT, entries: ledger.entries.map((e, i) => (i === 1 ? { ...e, summary: "elle düzenlendi" } : e)) };
const tv = verifyLedger(tampered, sha256);
ok(!tv.ok && tv.brokenAt === 2 && /değiştirilmiş/.test(tv.reason), `tadilat yakalanır: ${tv.reason}`);

// Özeti yeniden hesaplayıp satırı değiştirmek de zinciri koparır (prevHash uyuşmaz).
const rehashed = ledger.entries.map((e, i) => (i === 1 ? (() => { const { hash, ...rest } = { ...e, summary: "elle düzenlendi" }; return { ...rest, hash: ledgerEntryHash(rest, sha256) }; })() : e));
const rv = verifyLedger({ format: DR_LEDGER_FORMAT, entries: rehashed }, sha256);
ok(!rv.ok && rv.brokenAt === 3 && /zincir kopuk/.test(rv.reason), `yeniden özetlenen satır zinciri koparır: ${rv.reason}`);

// Biçim tanınmazsa doğrulama başarısız.
ok(!verifyLedger({ format: "baska" as never, entries: [] }, sha256).ok, "yabancı biçim reddedilir");

// ── 4. Kırpma: eski kayıtlar düşer, zincir kırpılma noktasından doğrulanır ──
let capped = emptyLedger();
for (let i = 1; i <= 5; i++) {
  capped = appendLedgerEntry(capped, { ...base, at: `2026-06-0${i}T09:00:00.000Z`, summary: `kayıt ${i}`, reportHash: H(`c${i}`) }, { sha256, maxEntries: 3 }).ledger;
}
ok(capped.entries.length === 3 && capped.entries[2].seq === 5, `kırpma: son 3 kayıt (seq ${capped.entries.map((e) => e.seq).join(",")})`);
const cv = verifyLedger(capped, sha256);
ok(cv.ok && cv.truncated, "kırpılmış defter doğrulanır ve 'kırpılmış' bilgisi verilir");
ok(MAX_LEDGER_ENTRIES >= 100, "varsayılan üst sınır makul (≥100)");

// ── 5. Serileştirme / dışa aktarma ──
const json = JSON.stringify(ledger);
const parsed = parseLedger(json);
ok(parsed.entries.length === 3 && verifyLedger(parsed, sha256).ok, "JSON → defter → zincir bütün");
ok(parseLedger("").entries.length === 0, "boş ayar → boş defter");
assert.throws(() => parseLedger("{bozuk"), /JSON/, "bozuk JSON reddedilir");
assert.throws(() => parseLedger(JSON.stringify({ format: DR_LEDGER_FORMAT, entries: [{ seq: 1 }] })), /geçersiz/, "eksik kayıt reddedilir");
assert.throws(() => parseLedger(JSON.stringify({ format: "x", entries: [] })), /biçimi/, "yabancı biçim reddedilir");

const csv = ledgerToCsv(ledger);
const lines = csv.trim().split("\r\n");
ok(lines.length === 4 && /^sira;zaman;/.test(lines[0]), `CSV başlık + 3 satır (${lines.length})`);
ok(lines[1].includes('"yonetici.demo"'), "CSV alanları tırnaklı");
ok(csv.includes(ledger.entries[0].hash), "CSV kayıt özetini taşır (denetim izi)");
const tricky = appendLedgerEntry(emptyLedger(), { ...base, at: "2026-05-01T09:00:00.000Z", summary: 'alıntı "sorunlu"; noktalı', reportHash: H("q") }, { sha256 }).ledger;
ok(ledgerToCsv(tricky).includes('"alıntı ""sorunlu""; noktalı"'), "CSV içinde tırnak/noktalı virgül kaçırılır");

const jsonl = ledgerToJsonl(ledger);
ok(jsonl.trim().split("\n").length === 3, "JSONL satır başına bir kayıt");
ok(JSON.parse(jsonl.trim().split("\n")[1]).seq === 2, "JSONL kayıtları ayrıştırılabilir");
ok(ledgerToJsonl(emptyLedger()) === "", "boş defter JSONL'de boş metin");

console.log(`\n${pass} PASS · ${fail} FAIL`);
assert.equal(fail, 0, `${fail} test başarısız`);
