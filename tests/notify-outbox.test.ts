/**
 * a-notify: bildirim teslim kuyruğu testleri (saf).
 *
 * Doğrulananlar: geri çekilme takvimi, ölü mektup eşiği, aynı olay+kanalın
 * güncellenmesi (mükerrer satır yok), vade seçimi, teslim, budama/sınır,
 * bozuk depo satırlarının atlanması, maskeleme ve görünümün kişi verisi
 * taşımaması, denetim özeti.
 */
import assert from "node:assert/strict";
import {
  DELIVERED_RETENTION_MS, MAX_ATTEMPTS, MAX_OUTBOX, RETRY_DELAYS_MS,
  applyAttempt, dueEntries, enqueueFailures, maskRecipient, maskTarget,
  outboxEventKey, outboxKey, outboxSummary, outboxView, parseOutbox, pruneOutbox,
  retryDelayMs, safeErrorText, summarizeOutbox,
  type FailureItem, type OutboxEntry,
} from "../src/lib/notifyOutbox";
import type { NotifyEvent } from "../src/lib/notifyChannels";

let n = 0;
const ok = (cond: boolean, msg: string) => { assert.ok(cond, msg); n++; };

const EV: NotifyEvent = {
  severity: "kritik",
  studyUid: "1.2.3.4.5",
  message: "Yapay zeka aday bulgusu — radyolog teyidi gerekir",
  modality: "CT",
  at: "2026-11-30T10:00:00.000Z",
};
const failure = (id: string, kind = "webhook", error?: string): FailureItem => ({
  channelId: id,
  kind,
  url: `https://mail.kurum.local/${id}`,
  body: { event: "critical_finding", severity: "kritik", studyUid: "1.2.3.4.5", message: "x" },
  error,
});
const T0 = new Date("2026-11-30T10:00:00.000Z");

// 1) Geri çekilme takvimi ve ölü mektup eşiği.
{
  ok(RETRY_DELAYS_MS.length === 3, "üç tekrar aralığı tanımlı");
  ok(retryDelayMs(1) === 30_000, "1. hatadan sonra 30 sn");
  ok(retryDelayMs(2) === 120_000, "2. hatadan sonra 2 dk");
  ok(retryDelayMs(3) === 600_000, "3. hatadan sonra 10 dk");
  ok(retryDelayMs(4) === null, "4. hatadan sonra yeniden denenmez (ölü mektup)");
  ok(retryDelayMs(0) === 30_000, "sıfır/geçersiz deneme ilk aralığa düşer");
  ok(MAX_ATTEMPTS === 4 && RETRY_DELAYS_MS.length + 1 === MAX_ATTEMPTS, "deneme sınırı aralıklarla tutarlı");
}

// 2) Olay anahtarı: aynı olay aynı anahtar, farklı olay/kanal ayrı.
{
  const k = outboxKey(EV, "email-1");
  ok(k === outboxKey({ ...EV }, "email-1"), "aynı olay+kanal aynı anahtar");
  ok(k !== outboxKey(EV, "sms-1"), "kanal kimliği anahtara girer");
  ok(outboxEventKey(EV) !== outboxEventKey({ ...EV, severity: "yuksek" }), "önem anahtara girer");
  ok(outboxEventKey(EV) !== outboxEventKey({ ...EV, at: "2026-11-30T10:05:00.000Z" }), "zaman anahtara girer (yeni olay yeni satır)");
}

// 3) İlk başarısızlık: satır oluşur, vade 30 sn sonra, hata maskelenir.
{
  const { entries, added, updated } = enqueueFailures([], EV, [failure("email-1", "email", "HTTP 502")], T0);
  ok(added === 1 && updated === 0, "ilk hatada tek satır eklenir");
  ok(entries.length === 1, "kuyrukta bir satır var");
  const e = entries[0];
  ok(e.state === "bekliyor" && e.attempts === 1, "satır bekliyor, 1. deneme");
  ok(e.nextAt === "2026-11-30T10:00:30.000Z", "sonraki deneme 30 sn sonra");
  ok(e.lastError === "HTTP 502", "hata metni saklanır");
  ok(e.firstAt === e.lastAt && e.firstAt === T0.toISOString(), "ilk/son zaman damgası yazılır");
  ok(dueEntries(entries, new Date(T0.getTime() + 29_000)).length === 0, "vade gelmeden denenmez");
  ok(dueEntries(entries, new Date(T0.getTime() + 30_000)).length === 1, "vade gelince denenir");
}

// 4) Aynı olay+kanal tekrar kuyruğa girerse yeni satır açılmaz, deneme artar.
{
  const first = enqueueFailures([], EV, [failure("email-1", "email")], T0).entries;
  const again = enqueueFailures(first, EV, [failure("email-1", "email")], new Date(T0.getTime() + 30_000));
  ok(again.added === 0 && again.updated === 1, "ikinci hatada satır güncellenir");
  ok(again.entries.length === 1, "mükerrer satır oluşmaz");
  ok(again.entries[0].attempts === 2, "deneme sayısı 2");
  ok(again.entries[0].firstAt === T0.toISOString(), "ilk zaman korunur");
  ok(again.entries[0].nextAt === new Date(T0.getTime() + 30_000 + 120_000).toISOString(), "2. hatadan sonra 2 dk beklenir");
}

// 5) Dört başarısızlıktan sonra ölü mektup; vade listesine girmez.
{
  let entries: OutboxEntry[] = [];
  let t = T0;
  for (let i = 0; i < MAX_ATTEMPTS; i++) {
    entries = enqueueFailures(entries, EV, [failure("sms-1", "sms", `HTTP ${500 + i}`)], t).entries;
    t = new Date(t.getTime() + 600_000);
  }
  ok(entries[0].state === "olu", "4. hatadan sonra ölü mektup");
  ok(entries[0].attempts === MAX_ATTEMPTS, "deneme sayısı sınırda durur");
  ok(dueEntries(entries, new Date(t.getTime() + 86_400_000)).length === 0, "ölü mektup yeniden denenmez");
  const s = outboxSummary(entries, t);
  ok(s.dead === 1 && s.pending === 0, "özet ölü mektubu sayar");
  ok(s.lastError === "HTTP 503", "özet son hatayı taşır");
}

// 6) applyAttempt: başarı teslim eder, başarısızlık ilerletir.
{
  const e = enqueueFailures([], EV, [failure("email-1", "email")], T0).entries[0];
  const sent = applyAttempt(e, { ok: true }, new Date(T0.getTime() + 30_000));
  ok(sent.state === "gonderildi" && sent.lastError === null, "başarılı deneme teslim edildi olur");
  ok(sent.attempts === 2, "başarılı deneme de sayılır");
  const failed = applyAttempt(e, { ok: false, error: "zaman aşımı" }, new Date(T0.getTime() + 30_000));
  ok(failed.state === "bekliyor" && failed.attempts === 2, "başarısız deneme bekliyor kalır");
  ok(failed.nextAt === new Date(T0.getTime() + 30_000 + 120_000).toISOString(), "vade ilerletilir");
  ok(failed.lastError === "zaman aşımı", "yeni hata yazılır");
}

// 7) Budama: teslim edilmiş kayıtlar 7 gün sonra düşer, bekleyen/ölü korunur.
{
  const now = new Date("2026-11-30T12:00:00.000Z");
  const old = { ...enqueueFailures([], EV, [failure("old")], T0).entries[0], state: "gonderildi" as const, lastAt: new Date(now.getTime() - DELIVERED_RETENTION_MS - 1000).toISOString() };
  const fresh = { ...enqueueFailures([], EV, [failure("new")], T0).entries[0], state: "gonderildi" as const, lastAt: now.toISOString() };
  const pending = enqueueFailures([], EV, [failure("pend")], T0).entries[0];
  const dead = { ...pending, key: "dead", state: "olu" as const };
  const pruned = pruneOutbox([old, fresh, pending, dead], now);
  ok(pruned.entries.length === 3, "yaşlı teslim düşer, diğerleri kalır");
  ok(!pruned.entries.some((e) => e.channelId === "old"), "7 günü geçen teslim düşer");
  ok(pruned.dropped === 1, "düşen sayısı raporlanır");
}

// 8) Budama sınırı: bekleyen/ölü korunur, teslim edilmişler kırpılır.
{
  const now = new Date("2026-11-30T12:00:00.000Z");
  const entries: OutboxEntry[] = [];
  for (let i = 0; i < 6; i++) {
    entries.push({ ...enqueueFailures([], EV, [failure(`p${i}`)], T0).entries[0], key: `p${i}`, channelId: `p${i}`, state: "bekliyor" });
    entries.push({ ...enqueueFailures([], EV, [failure(`d${i}`)], T0).entries[0], key: `d${i}`, channelId: `d${i}`, state: "gonderildi", lastAt: new Date(now.getTime() - i * 1000).toISOString() });
  }
  const pruned = pruneOutbox(entries, now, 8);
  ok(pruned.entries.length === 8, "sınıra indirilir");
  ok(pruned.entries.filter((e) => e.state === "bekliyor").length === 6, "bekleyenlerin hiçbiri düşmez");
  ok(pruned.entries.filter((e) => e.state === "gonderildi").length === 2, "en yeni teslim edilmişler kalır");
  ok(pruned.dropped === 4, "düşen sayısı 4");
  ok(pruneOutbox([], now, 0).entries.length === 0, "boş kuyruk bozulmaz");
}

// 9) parseOutbox: bozuk satır atlanır, geçerli satır normalize edilir.
{
  const good = { key: "k1", channelId: "email-1", kind: "email", url: "https://mail.kurum.local/x", body: { event: "critical_finding" }, attempts: 2, firstAt: T0.toISOString(), lastAt: T0.toISOString(), nextAt: T0.toISOString(), lastError: null, state: "bekliyor" };
  const parsed = parseOutbox([good,
    { key: "", channelId: "x", url: "https://a.local", body: {}, state: "bekliyor" },
    { key: "k2", channelId: "x", url: "ftp://a.local", body: {}, state: "bekliyor" },
    { key: "k3", channelId: "x", url: "https://a.local", body: [], state: "bekliyor" },
    { key: "k4", channelId: "x", url: "https://a.local", body: {}, state: "bilinmeyen" },
    { key: "k1", channelId: "dup", url: "https://a.local", body: {}, state: "bekliyor" },
    "bozuk",
  ]);
  ok(parsed.entries.length === 1 && parsed.entries[0].key === "k1", "yalnız geçerli tek satır kalır");
  ok(parsed.skipped === 6, "bozuk/yinelenen satırlar sayılır");
  ok(parsed.entries[0].attempts === 2, "deneme sayısı korunur");
  ok(parseOutbox("{bozuk").entries.length === 0 && parseOutbox("{bozuk").skipped === 1, "bozuk JSON boş kuyruk + 1 atlanan");
  ok(parseOutbox("").entries.length === 0 && parseOutbox("").skipped === 0, "boş metin sessizce boş kuyruk");
  ok(parseOutbox({ not: "array" }).entries.length === 0, "dizi olmayan yapı boş kuyruk");
  const fromString = parseOutbox(JSON.stringify([good]));
  ok(fromString.entries.length === 1, "JSON metni de çözülür");
}

// 10) Maskeleme: hedefte yol/anahtar görünmez, alıcı kısaltılır.
{
  ok(maskTarget("https://mail.kurum.local/api/notify?token=abc123") === "mail.kurum.local", "maskeli hedef yalnız sunucu adı");
  ok(maskTarget("bozuk-adres") === "(adres)", "geçersiz adres gizlenir");
  ok(maskRecipient("radyolog@kurum.local") === "r***@kurum.local", "e-posta maskelenir");
  ok(maskRecipient("+905551234567") === "+90***67", "telefon maskelenir");
  ok(maskRecipient(undefined) === "", "alıcı yoksa boş");
  ok(safeErrorText("HTTP 502 — https://mail.kurum.local/x?k=1") === "HTTP 502 — (adres)", "hata metnindeki adres gizlenir");
  ok(safeErrorText("a".repeat(300)).length === 160, "uzun hata kısaltılır");
  ok(safeErrorText("") === "hata", "boş hata metni yer tutucuya düşer");
}

// 11) Görünüm: gövde ve URL dönmez, ölü mektup önce gelir.
{
  const entries = [
    { ...enqueueFailures([], EV, [failure("ok-1")], T0).entries[0], key: "ok-1", channelId: "ok-1", state: "gonderildi" as const },
    { ...enqueueFailures([], EV, [failure("dead-1", "sms")], T0).entries[0], key: "dead-1", channelId: "dead-1", state: "olu" as const },
    enqueueFailures([], EV, [failure("pend-1", "email")], T0).entries[0],
  ];
  const view = outboxView(entries, 10);
  ok(view[0].channelId === "pend-1", "bekleyen önce gösterilir");
  ok(view[1].state === "olu", "ölü mektup ikinci");
  ok(view[2].state === "gonderildi", "teslim edilmiş en sonda");
  ok(view.every((v) => !("url" in v) && !("body" in v)), "görünümde URL ve gövde yok");
  ok(view.every((v) => v.target === "mail.kurum.local"), "hedef maskeli");
  ok(view[0].event === "critical_finding", "olay türü görünür");
  ok(outboxView(entries, 2).length === 2, "limit uygulanır");
}

// 12) Denetim özeti: sayaç + ölü kanal kimlikleri, adres/gövde yok.
{
  const entries = [
    { ...enqueueFailures([], EV, [failure("dead-1")], T0).entries[0], state: "olu" as const },
    enqueueFailures([], EV, [failure("pend-1")], T0).entries[0],
  ];
  const sum = summarizeOutbox(entries, { triggered: "test" }, new Date(T0.getTime() + 30_000));
  ok(sum.pending === 1 && sum.dead === 1 && sum.due === 1, "sayaçlar doğru");
  ok(JSON.stringify(sum).includes("dead-1"), "ölü kanal kimliği denetim özetinde");
  ok(!JSON.stringify(sum).includes("kurum.local"), "denetim özetinde adres yok");
  ok(!JSON.stringify(sum).includes("message"), "denetim özetinde olay gövdesi yok");
  ok((sum as Record<string, unknown>).triggered === "test", "ek alanlar korunur");
  ok(MAX_OUTBOX === 100, "kuyruk sınırı 100");
}

console.log(`notify-outbox: ${n} assert OK`);
