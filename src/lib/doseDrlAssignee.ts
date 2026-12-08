/**
 * DRL onay kuyruğu için **kişi bazlı atama** (r-dose).
 *
 * Neden: kuyruk bildirimi şimdiye kadar «kurumun kanalları» ne ise oraya
 * gidiyordu; uygulama «şu radyolog onaylasın» demiyordu. Atama bunu kurum
 * kararı yapar: bir kişi seçilir, bildirim **o kişiye** yönlendirilir.
 *
 * Dürüst sınırlar (bilinçli):
 *  - Atama bir **hatırlatma yönlendirmesidir**, yetki devri değildir: onay
 *    yine iki kişi kuralına tabidir (`canApproveDrl`), atanan kişi kendi
 *    kaydını onaylayamaz.
 *  - Kişiye doğrudan ulaşmak için **kurumun e-posta ağ geçidi** (email türü
 *    kanal) ve kişinin kayıtlı e-postası gerekir. İkisi de yoksa bildirim
 *    kurum kanallarına gider ve yanıt bunu **açıkça** söyler.
 *  - E-posta adresi hiçbir yanıtta/denetimde görünmez; yalnız kullanıcı adı.
 */
import type { NotifyChannel } from "./notifyChannels";

/** Ayarlar tablosundaki anahtar (kurum kapsamı `dose.drlQueueAssignee.<org>`). */
export const DRL_ASSIGNEE_KEY = "dose.drlQueueAssignee";
export const DRL_ASSIGNEE_MIN = 2;
export const DRL_ASSIGNEE_MAX = 64;
const USERNAME = /^[a-z0-9][a-z0-9._-]*$/;

export function drlAssigneeSettingKey(org?: string | null): string {
  const clean = (org ?? "").trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "");
  return clean ? `${DRL_ASSIGNEE_KEY}.${clean}` : DRL_ASSIGNEE_KEY;
}

/**
 * Atama değerini çözer. `null`/boş metin = **atama kaldırılır** (geçerli işlem,
 * hata değil); biçimsiz metin hata döner — sessizce yutulmaz.
 */
export function parseDrlAssignee(raw: unknown): { ok: true; username: string | null } | { ok: false; error: string } {
  if (raw === null || raw === undefined) return { ok: true, username: null };
  if (typeof raw !== "string") return { ok: false, error: "Atama bir kullanıcı adı metni olmalı" };
  const v = raw.trim().toLowerCase();
  if (!v) return { ok: true, username: null };
  if (v.length < DRL_ASSIGNEE_MIN) return { ok: false, error: `Kullanıcı adı en az ${DRL_ASSIGNEE_MIN} karakter olmalı` };
  if (v.length > DRL_ASSIGNEE_MAX) return { ok: false, error: `Kullanıcı adı en çok ${DRL_ASSIGNEE_MAX} karakter olabilir` };
  if (!USERNAME.test(v)) return { ok: false, error: "Kullanıcı adı yalnız küçük harf, rakam, nokta, tire ve alt çizgi içerebilir" };
  return { ok: true, username: v };
}

/** Bildirim metnine atamayı ekler (kimliksiz taban metin bozulmadan). */
export function assigneeMessage(message: string, username: string | null): string {
  const base = String(message ?? "").trim();
  if (!username) return base;
  const u = username.slice(0, DRL_ASSIGNEE_MAX);
  return base ? `${base} Atanan: ${u}.` : `Atanan: ${u}.`;
}

export type DrlAssigneeMode = "kisi" | "kanal" | "yok";

export interface DrlAssigneePlan {
  /** Gönderilecek kanallar (kişiye yönlendirildiyse ağ geçidi kopyası). */
  channels: NotifyChannel[];
  mode: DrlAssigneeMode;
  /** Kullanıcıya gösterilecek dürüst açıklama. */
  note: string;
  /** Kişi modunda kullanılan ağ geçidi kanal kimliği (adres değil). */
  gateway?: string;
}

/**
 * Bildirimin nereye gideceğini **saf** olarak belirler.
 *
 * Öncelik: atanan kişi + kayıtlı e-posta + kurumun e-posta ağ geçidi →
 * kişinin adresine. Aksi halde kurum kanallarına düşer ve nedeni söylenir.
 * Kişi modunda **yalnız tek kanal** kullanılır: atama, kanal listesini
 * çoğaltıp gürültü üretmemeli.
 */
export function planAssigneeDelivery(p: {
  assignee: { username: string; email?: string } | null;
  channels: readonly NotifyChannel[];
}): DrlAssigneePlan {
  const enabled = p.channels.filter((c) => c.enabled);
  if (!p.assignee) {
    return enabled.length
      ? { channels: enabled, mode: "kanal", note: "Atama yok: bildirim kurumun bildirim kanallarına gider." }
      : { channels: [], mode: "yok", note: "Atama yok ve etkin bildirim kanalı yapılandırılmamış." };
  }
  const email = (p.assignee.email ?? "").trim();
  if (!email) {
    return enabled.length
      ? {
        channels: enabled, mode: "kanal",
        note: `Atanan kişinin (${p.assignee.username}) kayıtlı e-postası yok; bildirim kurum kanallarına gitti — kişiye doğrudan ulaşılamadı.`,
      }
      : {
        channels: [], mode: "yok",
        note: `Atanan kişinin (${p.assignee.username}) e-postası yok ve etkin kanal da yok: bildirim gönderilemedi.`,
      };
  }
  const gateway = enabled.find((c) => c.kind === "email");
  if (!gateway) {
    return enabled.length
      ? {
        channels: enabled, mode: "kanal",
        note: `Kişinin e-postası var ama kurumda e-posta ağ geçidi (email türü kanal) yok; bildirim kurum kanallarına gitti.`,
      }
      : {
        channels: [], mode: "yok",
        note: "Kişinin e-postası var ama gönderim için e-posta ağ geçidi yapılandırılmamış.",
      };
  }
  return {
    channels: [{ ...gateway, id: `assignee-${p.assignee.username}`.slice(0, 64), to: email, enabled: true }],
    mode: "kisi",
    gateway: gateway.id,
    note: `Bildirim atanan kişiye (${p.assignee.username}) kurumun e-posta ağ geçidi üzerinden gönderilir.`,
  };
}
