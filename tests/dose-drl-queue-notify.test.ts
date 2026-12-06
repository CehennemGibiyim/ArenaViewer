/**
 * DRL onay kuyruğu dış bildirimi — saf kurallar.
 *
 * Kanıtlanan: bekleyen yokken bildirim yok; ilk gönderim gider; aynı sürüm
 * kümesi 24 saat içinde tekrar bildirilmez, kümeler değişse bile 60 dakikadan
 * sık gönderilmez; 3 günü aşan bekleyen önemi `yuksek`e çıkarır; olay metni
 * hasta/çalışma kimliği taşımaz; bozuk durum kaydı «bildirildi» sayılmaz ve
 * sonuç metni uydurma «gönderildi» demez. Kanal katmanında DRL olayı kendi
 * başlığıyla gider ve çalışma UID'si olmadığı için SMS'e «UID» eklenmez.
 */
import assert from "node:assert/strict";
import {
  DRL_NOTIFY_MIN_INTERVAL_MIN, DRL_NOTIFY_REPEAT_HOURS, drlNotifyStateKey, notifyResultNote,
  parseNotifyState, planQueueNotify, queueSignature, type DrlNotifyState,
} from "../src/lib/doseDrlNotify";
import { buildRequest, emailSubject, smsText, type NotifyChannel, type NotifyEvent } from "../src/lib/notifyChannels";
import type { DrlQueueSummary } from "../src/lib/doseDrlQueue";

let n = 0;
const ok = (c: boolean, m: string) => { assert.ok(c, m); n++; };

const NOW = Date.parse("2026-06-01T09:00:00.000Z");
const minsAgo = (m: number) => new Date(NOW - m * 60_000).toISOString();

const q = (pending: number, stale = 0, oldestDays = 0, ids = [1, 2, 3]): Pick<DrlQueueSummary, "pending" | "stale" | "oldestDays" | "items"> => ({
  pending,
  stale,
  oldestDays,
  items: ids.slice(0, pending).map((id) => ({
    id, savedByName: "x", savedAt: minsAgo(60), ageDays: 1, ageHours: 24, stale: false,
    changeCount: 1, canApprove: false, bySelf: false,
  })),
});

// ── 1) Anahtar kapsamı ──
ok(drlNotifyStateKey() === "dose.drlQueueNotify", "kurumsuz anahtar");
ok(drlNotifyStateKey("Radyoloji A.Ş.") === "dose.drlQueueNotify.radyoloji_a", "kurum anahtarı normalize edilir");

// ── 2) Durum kaydı doğrulama ──
ok(parseNotifyState(null) === null && parseNotifyState("") === null, "boş kayıt → null");
ok(parseNotifyState("{bozuk") === null, "bozuk JSON → null (bildirildi sayılmaz)");
ok(parseNotifyState(JSON.stringify({ at: "yok", ids: [1] })) === null, "geçersiz tarih → null");
const st = parseNotifyState(JSON.stringify({ at: new Date(NOW).toISOString(), ids: [3, 1, 3, -2, "x"], pending: 2.7, channels: 1, ok: 0 }));
ok(!!st && st.ids.join(",") === "3,1", "kimlikler tekilleştirilir, geçersizler atılır");
ok(!!st && st.pending === 2, "sayılar tam sayıya indirilir");

// ── 3) Bekleyen yokken gönderim yok ──
const bos = planQueueNotify({ queue: q(0), state: null, now: NOW });
ok(!bos.send && bos.skip === "bekleyen-yok", "bekleyen yok → gönderilmez");
ok(notifyResultNote({ send: false, skip: "bekleyen-yok", sent: 0, ok: 0, channels: 0 }).includes("Bekleyen DRL sürümü yok"), "boş kuyruk notu açık");

// ── 4) İlk gönderim ──
const ilk = planQueueNotify({ queue: q(3), state: null, now: NOW });
ok(ilk.send && ilk.severity === "orta", "ilk gönderim gider, önem orta");
ok(ilk.message.includes("3 sürüm") && !ilk.message.includes("gündür"), "mesaj sayıyı yazar, gecikme yoksa yaş yazmaz");
ok(!/UID|hasta|çalışma/i.test(ilk.message), "olay metni hasta/çalışma kimliği taşımaz");
ok(ilk.sinceMinutes === null, "önceki gönderim yokken süre null");

// ── 5) Gecikmiş sürüm önemi yükseltir ──
const gec = planQueueNotify({ queue: q(2, 1, 5), state: null, now: NOW });
ok(gec.severity === "yuksek", "3 günü aşan bekleyen önemi yükseltir");
ok(gec.message.includes("5 gündür"), "mesaj en eski yaşı yazar");

// ── 6) Tekrar koruması: çok sık ──
const yeniState = (m: number, ids = [1, 2, 3]): DrlNotifyState => ({ at: minsAgo(m), ids, pending: ids.length, channels: 1, ok: 1 });
const sik = planQueueNotify({ queue: q(3, 0, 0, [1, 2, 3, 4]), state: yeniState(DRL_NOTIFY_MIN_INTERVAL_MIN - 5), now: NOW });
ok(!sik.send && sik.skip === "cok-sik", "60 dakikadan sık gönderim yok");
ok(notifyResultNote({ send: false, skip: "cok-sik", sent: 0, ok: 0, channels: 0 }).includes("60 dakika"), "sık gönderim notu süreyi yazar");

// ── 7) Tekrar koruması: aynı küme ──
const ayni = planQueueNotify({ queue: q(3), state: yeniState(120), now: NOW });
ok(!ayni.send && ayni.skip === "ayni-kume", "aynı sürüm kümesi 24 saat içinde tekrar bildirilmez");
ok(notifyResultNote({ send: false, skip: "ayni-kume", sent: 0, ok: 0, channels: 0 }).includes(`${DRL_NOTIFY_REPEAT_HOURS} saat`), "aynı küme notu pencereyi yazar");
const farkli = planQueueNotify({ queue: q(3, 0, 0, [1, 2, 5]), state: yeniState(120), now: NOW });
ok(farkli.send, "küme değiştiyse (yeni bekleyen) bildirim gider");
const eski = planQueueNotify({ queue: q(3), state: yeniState(DRL_NOTIFY_REPEAT_HOURS * 60 + 5), now: NOW });
ok(eski.send, "24 saat geçince aynı küme yeniden bildirilir");

// ── 8) İmza sıradan bağımsız ──
ok(queueSignature(q(3, 0, 0, [3, 1, 2])).join(",") === "1,2,3", "imza sıralı ve tekilleştirilmiş");

// ── 9) Sonuç metinleri uydurmaz ──
ok(notifyResultNote({ send: true, sent: 1, ok: 1, channels: 1 }) === "Bildirim 1 kanala denendi, 1 başarılı.", "kanal sonucu açık yazılır");
ok(notifyResultNote({ send: true, sent: 0, ok: 0, channels: 0 }).includes("yapılandırılmamış"), "kanal yoksa «gönderildi» denmez");
ok(notifyResultNote({ send: true, sent: 2, ok: 0, channels: 2 }).includes("0 başarılı"), "tümü başarısızsa başarı sayısı 0");

// ── 10) Kanal katmanı: DRL olayı ──
const ev: NotifyEvent = { kind: "drl_approval", severity: "yuksek", studyUid: "", message: "DRL onayı bekliyor: 2 sürüm", at: new Date(NOW).toISOString() };
ok(emailSubject(ev).includes("DRL sürümü onay bekliyor"), "e-posta konusu DRL olayını adlandırır");
ok(!smsText(ev).includes("UID"), "çalışma UID'si olmayan olayda SMS «UID» yazmaz");
ok(smsText(ev).length <= 160, "SMS sınırı korunur");
const ch: NotifyChannel = { id: "a", kind: "webhook", url: "https://ornek.test/hook", minSeverity: "orta", enabled: true };
const req = buildRequest(ch, ev);
ok(req.body.event === "drl_approval", "webhook gövdesi olay türünü taşır");
ok((req.body as { studyUid: string }).studyUid === "", "gövdede hasta/çalışma kimliği yok");
const eCh: NotifyChannel = { ...ch, kind: "email", to: "a@b.test" };
const emailBody = String((buildRequest(eCh, ev).body as { text: string }).text);
ok(emailBody.includes("Onay zorunlu") && emailBody.includes("hasta/çalışma kimliği taşımaz"), "e-posta gövdesi kapıyı ve gizliliği açıklar");

console.log(`PASS DRL onay bildirimi: ${n} madde (durum doğrulama, tekrar koruması, önem, gizli metin, kanal gövdesi).`);
