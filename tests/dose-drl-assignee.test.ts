/**
 * r-dose: DRL kuyruğu **kişi bazlı atama** testleri — saf.
 *
 * Doğrulananlar: atama ayrıştırma/kurum anahtarı, bildirim metnine atama ekleme,
 * yönlendirme planı (kişiye e-posta / kanal / hiç), ağ geçidi yokluğu, e-posta
 * yokluğu, devre dışı kanalların süzülmesi ve kişi modunda tek kanal kuralı.
 */
import assert from "node:assert/strict";
import {
  DRL_ASSIGNEE_KEY, DRL_ASSIGNEE_MAX, assigneeMessage, drlAssigneeSettingKey,
  parseDrlAssignee, planAssigneeDelivery,
} from "../src/lib/doseDrlAssignee";
import type { NotifyChannel } from "../src/lib/notifyChannels";

let n = 0;
const ok = (cond: boolean, msg: string) => { assert.ok(cond, msg); n++; };

const ch = (over: Partial<NotifyChannel> = {}): NotifyChannel => ({
  id: "email-gw", kind: "email", url: "https://mail.kurum.local/send", to: "genel@kurum.local",
  minSeverity: "orta", enabled: true, ...over,
});

// 1) Ayrıştırma: geçerli, kaldırma, biçim hataları
{
  ok(DRL_ASSIGNEE_KEY === "dose.drlQueueAssignee", "ayar anahtarı sabit");
  const v = parseDrlAssignee("  Dr.Ayse ");
  ok(v.ok && v.username === "dr.ayse", "küçük harfe çevrilir, boşluk kırpılır");
  const cleared = parseDrlAssignee("");
  ok(cleared.ok && cleared.username === null, "boş metin atamayı kaldırır");
  const nulled = parseDrlAssignee(null);
  ok(nulled.ok && nulled.username === null, "null atamayı kaldırır");
  ok(parseDrlAssignee(42).ok === false, "sayı hata döner");
  ok(parseDrlAssignee("a").ok === false, "tek karakter hata");
  ok(parseDrlAssignee("x".repeat(DRL_ASSIGNEE_MAX + 1)).ok === false, "uzun ad hata");
  ok(parseDrlAssignee("dr ayse").ok === false, "boşluk içeren ad hata");
  ok(parseDrlAssignee("-kotu").ok === false, "tire ile başlayan ad hata");
  ok(parseDrlAssignee("dr_ayse-2.x").ok === true, "alt çizgi/tire/nokta kabul");
}

// 2) Kurum kapsamlı anahtar
{
  ok(drlAssigneeSettingKey() === "dose.drlQueueAssignee", "kurum yoksa genel");
  ok(drlAssigneeSettingKey("Kurum-A") === "dose.drlQueueAssignee.kurum-a", "kurum kodu normalize");
  ok(drlAssigneeSettingKey("  ") === "dose.drlQueueAssignee", "boş kurum genel sayılır");
}

// 3) Bildirim metni: atama eklenir, kimliksiz taban korunur
{
  const base = "DRL onayı bekliyor: 2 sürüm · onay ikinci bir radyologda; canlı DRL değişmedi.";
  const withA = assigneeMessage(base, "dr.ayse");
  ok(withA.startsWith(base), "taban metin bozulmadan kalır");
  ok(withA.endsWith("Atanan: dr.ayse."), "atama sona eklenir");
  ok(assigneeMessage(base, null) === base, "atama yoksa metin aynı");
  ok(assigneeMessage("", "dr.ayse") === "Atanan: dr.ayse.", "boş tabanda yalnız atama");
  ok(!assigneeMessage(base, "dr.ayse").includes("@"), "metinde e-posta adresi yok");
}

// 4) Kişi modu: e-posta + ağ geçidi varsa kişinin adresine tek kanal
{
  const plan = planAssigneeDelivery({
    assignee: { username: "dr.ayse", email: "ayse@kurum.local" },
    channels: [ch({ id: "sms-1", kind: "sms", to: "+905551112233" }), ch()],
  });
  ok(plan.mode === "kisi", "kişi modu seçildi");
  ok(plan.channels.length === 1, "kişi modunda tek kanal (gürültü yok)");
  ok(plan.channels[0].kind === "email" && plan.channels[0].to === "ayse@kurum.local", "kişinin adresi hedef");
  ok(plan.channels[0].id === "assignee-dr.ayse", "kanal kimliği atamayı taşır");
  ok(plan.channels[0].url === "https://mail.kurum.local/send", "kurumun ağ geçidi kullanılır");
  ok(plan.gateway === "email-gw", "hangi ağ geçidi olduğu raporlanır");
  ok(plan.note.includes("dr.ayse"), "notta atama adı var");
  ok(!plan.note.includes("ayse@"), "notta e-posta adresi yok");
}

// 5) E-posta yok → kurum kanallarına düşer, nedeni söylenir
{
  const plan = planAssigneeDelivery({
    assignee: { username: "dr.ayse", email: "" },
    channels: [ch(), ch({ id: "sms-1", kind: "sms", to: "+905551112233" })],
  });
  ok(plan.mode === "kanal", "kişiye ulaşılamıyor: kanal modu");
  ok(plan.channels.length === 2, "kurum kanallarının tümü kullanılır");
  ok(plan.note.includes("e-postası yok"), "nedeni açıkça yazılır");
  ok(plan.note.includes("dr.ayse"), "kimin e-postası olmadığı yazılır");
  const plan2 = planAssigneeDelivery({ assignee: { username: "dr.ayse" }, channels: [ch()] });
  ok(plan2.mode === "kanal", "e-posta alanı hiç yoksa da kanal modu");
}

// 6) Ağ geçidi (email kanalı) yok → kanal modu + neden
{
  const plan = planAssigneeDelivery({
    assignee: { username: "dr.ayse", email: "ayse@kurum.local" },
    channels: [ch({ id: "sms-1", kind: "sms", to: "+905551112233" })],
  });
  ok(plan.mode === "kanal", "ağ geçidi yoksa kişiye gönderilmez");
  ok(plan.channels.length === 1 && plan.channels[0].kind === "sms", "kurum kanalı kullanılır");
  ok(plan.note.includes("ağ geçidi"), "eksik ağ geçidi adlandırılır");
}

// 7) Devre dışı kanallar süzülür; hiç kanal yoksa dürüst «yok»
{
  const plan = planAssigneeDelivery({ assignee: null, channels: [ch({ enabled: false })] });
  ok(plan.mode === "yok" && plan.channels.length === 0, "devre dışı kanal kullanılmaz");
  ok(plan.note.includes("yapılandırılmamış"), "kanal yokluğu yazılır");
  const plan2 = planAssigneeDelivery({ assignee: { username: "dr.ayse", email: "a@b.c" }, channels: [ch({ enabled: false })] });
  ok(plan2.mode === "yok" && plan2.channels.length === 0, "kişi varsa da kapalı ağ geçidi kullanılmaz");

  const atanmamis = planAssigneeDelivery({ assignee: null, channels: [ch()] });
  ok(atanmamis.mode === "kanal", "atama yokken kanal modu");
  ok(atanmamis.note.includes("Atama yok"), "atama yokluğu yazılır");
  ok(atanmamis.channels[0].to === "genel@kurum.local", "kanalın kendi alıcısı korunur (kişi adresi yazılmaz)");
}

// 8) Atama bir kişiye yönlendirme: kanal listesi çoğaltılmaz (tek gönderim)
{
  const plan = planAssigneeDelivery({
    assignee: { username: "dr.ayse", email: "ayse@kurum.local" },
    channels: [ch({ id: "email-1" }), ch({ id: "email-2" }), ch({ id: "hook", kind: "webhook", to: undefined })],
  });
  ok(plan.channels.length === 1, "kişi modunda tek gönderim");
  ok(plan.channels[0].id === "assignee-dr.ayse", "kimlik çakışması yok");
  ok(plan.gateway === "email-1", "ilk e-posta ağ geçidi seçilir");
}

console.log(`dose-drl-assignee: ${n} assert OK`);
