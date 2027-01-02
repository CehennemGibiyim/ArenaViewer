"use client";

import { useCallback, useEffect, useState } from "react";
import type { NotificationRow } from "@/lib/types";
import { apiFetch } from "@/lib/csrfClient";

/**
 * Bildirim zili: kritik bulgu bildirimleri (D1) ve takip önerisi görevleri (D2).
 *
 * D1 — kapanış döngüsü: bir bildirimi yalnızca “alındı” demek yetmez; alan kişinin
 * iletildiği kanıtı (`relayedTo`/`relayedAt`) ve gerekirse eskalasyon kaydı tutulur.
 * D2 — takip önerisi: onaylı rapordan gelen öneri burada yapılan bir görev listesi
 * olarak görünür; tamamlanana dek açık kalır, sonuç denetim izine yazılır.
 */
/** `/api/dose/drl/queue` — onay bekleyen DRL sürümleri (kuyruk özeti). */
interface DrlQueue {
  pending: number; mine: number; stale: number; oldestDays: number;
  items: { id: number; savedByName: string; savedAt: string; ageDays: number; stale: boolean; changeCount: number; canApprove: boolean; blockedReason?: string }[];
  note: string | null;
  lastNotifyAt?: string | null;
}

export default function NotificationsBell() {
  const [items, setItems] = useState<NotificationRow[]>([]);
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"bildirim" | "takip" | "drl" | "adt">("bildirim");
  const [sweepMsg, setSweepMsg] = useState("");
  /** Onay kuyruğu: rol yetmiyorsa (403) null kalır ve sekme görünmez. */
  const [queue, setQueue] = useState<DrlQueue | null>(null);
  const [queueMsg, setQueueMsg] = useState("");
  const [notifyBusy, setNotifyBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await apiFetch("/api/notifications");
      if (r.ok) setItems((await r.json()) as NotificationRow[]);
    } catch {
      /* çevrimdışı */
    }
    // DRL onay kuyruğu ayrı uçtan gelir: bildirim tablosuna yazılmaz, kapanış
    // döngüsü kurallarına (eskalasyon/hatırlatma) karışmaz. Yetki yoksa sessizce geç.
    try {
      const q = await apiFetch("/api/dose/drl/queue");
      if (q.ok) setQueue((await q.json()) as DrlQueue);
    } catch {
      /* çevrimdışı */
    }
  }, []);
  useEffect(() => {
    void (async () => { await load(); })();
    const t = setInterval(load, 20000);
    return () => clearInterval(t);
  }, [load]);

  /**
   * Süre taraması: yalnız biri düğmeye bastığında değil, panel açıkken de
   * düzenli çalışır. Sunucu tarafı idempotenttir (eskalasyon bir kez, hatırlatma
   * 15 dk'da bir), bu yüzden sık çağrı güvenlidir. Sayfa görünür değilken
   * çalışmaz: gereksiz istek ve pil tüketimi olmasın.
   */
  const autoSweep = useCallback(async () => {
    if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
    try {
      const r = await apiFetch("/api/notifications/sweep", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      if (r.status === 401) return; // oturum yok / yetki yok: sessizce geç
      const d = (await r.json().catch(() => null)) as { escalated?: number; reminded?: number; followupAlerts?: number; drlQueue?: { orgs: number; sent: number } } | null;
      if (!d) return;
      const total = (d.escalated ?? 0) + (d.reminded ?? 0) + (d.followupAlerts ?? 0) + (d.drlQueue?.sent ?? 0);
      if (total > 0) {
        // Masaüstü bildirimi: klinik yazılımda sekme arka planda olabilir.
        // İzin yoksa istek yapılmaz; sistem bildirimi gösterilmez (sessiz başarısızlık).
        if (typeof Notification !== "undefined" && Notification.permission === "granted") {
          new Notification("ATIKVIEWER — kritik bulgu kapanış döngüsü", {
            body: `${d.escalated ?? 0} eskalasyon · ${d.reminded ?? 0} hatırlatma · ${d.followupAlerts ?? 0} takip uyarısı`,
            tag: "atikviewer-close-loop",
          });
        }
        setSweepMsg(`Otomatik tarama: ${d.escalated ?? 0} eskalasyon, ${d.reminded ?? 0} hatırlatma, ${d.followupAlerts ?? 0} takip uyarısı.`);
        void load();
      }
    } catch {
      /* çevrimdışı: sonraki turda denenir */
    }
  }, [load]);

  useEffect(() => {
    // İlk tarama 30 sn sonra (sayfa yüküyle yarışmasın), sonra 5 dakikada bir.
    const first = setTimeout(() => void autoSweep(), 30_000);
    const t = setInterval(() => void autoSweep(), 5 * 60_000);
    return () => { clearTimeout(first); clearInterval(t); };
  }, [autoSweep]);

  // `peer` = ikinci okuma ataması; zil listesinde bulgu gibi görünür ve
  // onaylanabilir (ack = "gördüm"). Takip görevlerinden ayrı tutulur.
  // ADT uyarıları (HBYS kimlik düzeltmesi/birleştirme) ayrı sekmede toplanır:
  // bulgu bildirimleriyle karışırsa "kritik bulgu" rozetini yanlış şişirir.
  const adtItems = items.filter((n) => n.kind === "adt");
  const findings = items.filter((n) => n.kind !== "followup" && n.kind !== "adt");
  const followups = items.filter((n) => n.kind === "followup");
  const openAdt = adtItems.filter((n) => !n.ackAt).length;
  const unacked = findings.filter((n) => !n.ackAt).length;
  const openFollowups = followups.filter((n) => n.status === "acik").length;
  /** Rozet: okunmamış bulgular + ADT uyarıları + onaylayabileceğim DRL sürümleri. */
  const drlMine = queue?.mine ?? 0;
  const rozet = unacked + openAdt + drlMine;

  const patch = async (id: number, body: Record<string, unknown>) => {
    const r = await apiFetch("/api/notifications", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, ...body }) }).catch(() => null);
    if (!r?.ok) setSweepMsg(((await r?.json().catch(() => null)) as { error?: string } | null)?.error ?? "İşlem kaydedilemedi.");
    void load();
  };
  const ack = (id: number) => patch(id, {});
  const markRead = (id: number) => patch(id, { action: "read" });
  const relay = (id: number) => {
    const to = window.prompt("Bildirim kime/kanala iletildi? (ör. Göğüs Cerrahisi — telefon)", "");
    if (to && to.trim()) void patch(id, { action: "relay", relayedTo: to.trim() });
  };
  const escalate = (id: number) => {
    const choice = window.prompt(
      "Eskalasyon hedefi:\n1) İkinci hekim (aynı kurum)\n2) Sorumlu uzman / bölüm şefi\n3) Kurum nöbet hattı\n\nNumara girin (boş = ikinci hekim):",
      "1",
    );
    if (choice === null) return;
    const role = choice.trim() === "2" ? "sorumlu-uzman" : choice.trim() === "3" ? "kurum-nobet" : "ikinci-hekim";
    const contact = window.prompt("Kişi/iletişim (isteğe bağlı; ör. Dr. A. Yılmaz — 212 555)", "") ?? "";
    void patch(id, { action: "escalate", relayedTo: `eskalasyon:${role}${contact.trim() ? `:${contact.trim()}` : ""}` });
  };
  /** HBYS/RIS iadesindeki sonucu açık takip görevine bağlar (otomatik veya elle). */
  const recordOutcome = async (id?: number) => {
    const text = window.prompt("Sonuç / iade metni (HBYS-RIS raporu, kontrol tetkik özeti…)", "");
    if (text === null || !text.trim()) return;
    const modality = window.prompt("İade modalitesi (boş = otomatik eşleşme)", "") ?? "";
    const body = id
      ? { action: "outcome", id, outcome: text.trim() }
      : { action: "outcome", auto: true, outcome: text.trim(), modality: modality.trim() || undefined };
    const send = (payload: Record<string, unknown>) => apiFetch("/api/notifications", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
    let r = await send(body);
    let d = (await r.json().catch(() => ({}))) as { error?: string; match?: string; confirm?: { id: number; message: string; dueDate: string; studyUid: string } };
    if (r.ok && d.confirm) {
      // Sonuç metni hangi hastaya ait olduğunu söylemez; bulunan görevi hekim onaylar.
      const c = d.confirm;
      if (!window.confirm(`Bu sonuç aşağıdaki takip görevine yazılıp görev kapatılsın mı?\n\n#${c.id} · ${c.message.slice(0, 300)}\nSon tarih: ${c.dueDate || "—"}\nÇalışma: ${c.studyUid || "—"}`)) return;
      r = await send({ action: "outcome", id: c.id, outcome: text.trim() });
      d = (await r.json().catch(() => ({}))) as typeof d;
    }
    setSweepMsg(r.ok ? `Sonuç kaydedildi (${d.match ?? "eşleşti"}).` : (d.error ?? "Sonuç bağlanamadı"));
    void load();
  };

  /** Süresi dolan tüm bildirimleri tarar ve eskalasyon kaydı açar. */
  const sweep = async () => {
    setSweepMsg("Taranıyor…");
    try {
      const r = await apiFetch("/api/notifications/sweep", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ escalationRole: "ikinci-hekim" }) });
      const d = (await r.json().catch(() => ({}))) as { overdue?: number; escalated?: number; reminded?: number; followupAlerts?: number; drlQueue?: { orgs: number; sent: number; ok: number }; error?: string };
      setSweepMsg(r.ok
        ? `${d.overdue ?? 0} gecikmiş · ${d.escalated ?? 0} eskalasyon · ${d.reminded ?? 0} hatırlatma · ${d.followupAlerts ?? 0} takip uyarısı`
          + (d.drlQueue && d.drlQueue.orgs > 0 ? ` · DRL: ${d.drlQueue.sent} kanal (${d.drlQueue.ok} başarılı)` : " · DRL: bekleyen yok")
          + "."
        : (d.error ?? "Tarama başarısız (yönetici/radyolog yetkisi gerekir)."));
      void load();
    } catch { setSweepMsg("Tarama başarısız (çevrimdışı)."); }
  };
  const setFollowup = (id: number, status: string) => patch(id, { action: "status", status });

  /** Kuyruğu kurumun bildirim kanallarına iletir (tekrar koruması sunucuda). */
  const notifyQueue = async () => {
    setNotifyBusy(true); setQueueMsg("");
    const r = await apiFetch("/api/dose/drl/queue/notify", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    const d = (await r.json().catch(() => ({}))) as { note?: string; error?: string };
    setQueueMsg(r.ok ? (d.note ?? "Bildirim sonucu alınamadı.") : `Bildirilemedi: ${d.error ?? `HTTP ${r.status}`}`);
    setNotifyBusy(false);
    void load();
  };

  /** Kuyruktan doğrudan onay — doz panelindeki uçla aynı yol (ikinci kişi kuralı sunucuda). */
  const approveDrl = async (id: number) => {
    setQueueMsg("");
    const r = await apiFetch(`/api/dose/drl/history/${id}/approve`, { method: "POST" });
    const d = (await r.json().catch(() => ({}))) as { error?: string };
    setQueueMsg(r.ok ? `#${id} onaylandı; canlı DRL güncellendi.` : `Onaylanamadı: ${d.error ?? `HTTP ${r.status}`}`);
    void load();
  };

  const kapanisMetni = (n: NotificationRow) =>
    n.relayedAt ? `${n.relayedTo || "Kanala"} · ${new Date(n.relayedAt).toLocaleTimeString("tr-TR")}` : "İletildi kaydı yok";

  return (
    <div className="relative">
      <button onClick={() => setOpen((v) => !v)} title="Kritik bulgu bildirimleri, takip görevleri, HBYS kimlik değişikliği uyarıları ve onay bekleyen DRL sürümleri" className={`relative cursor-pointer rounded-md px-2 py-1.5 text-sm ${(unacked || openAdt || openFollowups || drlMine) ? "text-[var(--ac-rose300)]" : "text-[var(--sl400)] hover:text-[var(--sl200)]"}`}>
        🔔
        {rozet > 0 && <span className="absolute -right-1 -top-1 min-w-4 rounded-full bg-rose-500 px-1 text-center text-[9px] font-black text-white">{rozet}</span>}
      </button>
      {open && (
        <div className="absolute right-0 top-9 z-40 w-[26rem] overflow-hidden rounded-xl border border-[var(--t34)] bg-[var(--t05)] shadow-2xl">
          <div className="flex items-center gap-1 border-b border-[var(--t25)] px-3 py-2">
            <button onClick={() => setTab("bildirim")} className={`rounded px-2 py-1 text-[10px] font-bold ${tab === "bildirim" ? "bg-cyan-400/15 text-[var(--ac-cyan300)]" : "text-[var(--sl400)]"}`}>Bildirimler {unacked > 0 ? `(${unacked})` : ""}</button>
            {adtItems.length > 0 && (
              <button onClick={() => setTab("adt")} title="HBYS hasta kimliği düzeltmesi / birleştirme uyarıları" className={`rounded px-2 py-1 text-[10px] font-bold ${tab === "adt" ? "bg-orange-400/15 text-[var(--ac-orange300)]" : "text-[var(--sl400)]"}`}>HBYS kimlik {openAdt > 0 ? `(${openAdt})` : ""}</button>
            )}
            <button onClick={() => setTab("takip")} className={`rounded px-2 py-1 text-[10px] font-bold ${tab === "takip" ? "bg-emerald-400/15 text-[var(--ac-emerald300)]" : "text-[var(--sl400)]"}`}>Takip önerileri {openFollowups > 0 ? `(${openFollowups})` : ""}</button>
            {queue && (
              <button onClick={() => setTab("drl")} title="Onay bekleyen DRL sürümleri («onay zorunlu» modda canlı DRL onayla yazılır)" className={`rounded px-2 py-1 text-[10px] font-bold ${tab === "drl" ? "bg-amber-400/15 text-[var(--ac-amber300)]" : "text-[var(--sl400)]"}`}>DRL onayı {queue.pending > 0 ? `(${drlMine}/${queue.pending})` : ""}</button>
            )}
            <button onClick={() => { if (typeof Notification !== "undefined" && Notification.permission === "default") void Notification.requestPermission(); void sweep(); }} title="Süresi dolan bildirimleri tara, ikinci hekime eskale et, takip uyarılarını üret" className="cursor-pointer rounded border border-amber-500/40 px-2 py-1 text-[10px] font-bold text-[var(--ac-amber300)] hover:bg-amber-500/10">⏱ Süre taraması</button>
            <button onClick={() => void recordOutcome()} title="HBYS/RIS iadesindeki sonucu açık takip görevine bağla" className="cursor-pointer rounded border border-cyan-500/40 px-2 py-1 text-[10px] font-bold text-[var(--ac-cyan300)] hover:bg-cyan-500/10">📥 İade bağla</button>
          </div>
          {sweepMsg && <p className="border-b border-[var(--t25)] bg-[var(--t10)] px-3 py-1 text-[10px] text-[var(--ac-cyan300)]">{sweepMsg}</p>}

          {tab === "bildirim" && (
            <div className="max-h-80 overflow-y-auto">
              {findings.length === 0 && <p className="p-4 text-center text-xs text-[var(--sl500)]">Bildirim yok.</p>}
              {findings.map((n) => (
                <div key={n.id} className="border-b border-[var(--t18)] p-3 text-[11px]">
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1.5">
                      {!n.readAt && <span title="Sizin için okunmadı" data-testid="notify-unread-dot" className="inline-block h-2 w-2 rounded-full bg-cyan-400" />}
                      <span className={`rounded px-1.5 py-0.5 font-mono text-[9px] font-black ${n.severity === "kritik" ? "bg-rose-500/20 text-[var(--ac-rose300)]" : "bg-orange-500/20 text-[var(--ac-orange300)]"}`}>{n.severity.toUpperCase()}</span>
                    </span>
                    <span className="font-mono text-[9.5px] text-[var(--sl500)]">{new Date(n.createdAt).toLocaleString("tr-TR")}</span>
                  </div>
                  <p className="mt-1 text-[var(--sl200)]">{n.message}</p>
                  <p className={`mt-1 text-[10px] ${n.ackAt ? "text-[var(--ac-emerald300)]" : "text-[var(--sl500)]"}`}>
                    {n.ackAt ? `✓ ${n.ackByName} tarafından alındı · ${new Date(n.ackAt).toLocaleTimeString("tr-TR")}` : "Alınmadı"}
                  </p>
                  {n.loopLabel && (
                    <p className={`mt-0.5 inline-block rounded px-1 py-0.5 text-[9.5px] font-semibold ${
                      n.loopState === "eskalasyon-gerekli" ? "bg-rose-500/20 text-[var(--ac-rose200)]"
                        : n.loopState === "gecikmis" ? "bg-amber-500/20 text-[var(--ac-amber200)]"
                          : n.loopState === "eskale-edildi" ? "bg-orange-500/20 text-[var(--ac-orange200)]"
                            : "bg-[var(--sl500)]/15 text-[var(--sl300)]"
                    }`} title={n.dueInMinutes !== undefined ? `Alınma süresi: ${n.dueInMinutes} dk` : undefined}>
                      ⏱ {n.loopLabel}{n.loopState === "gecikmis" || n.loopState === "eskalasyon-gerekli" ? " — hatırlatma" : ""}
                    </p>
                  )}
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                    {!n.ackAt && <button onClick={() => void ack(n.id)} className="cursor-pointer rounded bg-cyan-500 px-2.5 py-1 text-[10.5px] font-bold text-[var(--sl950)] hover:bg-cyan-400">Alındı</button>}
                    {!n.readAt && <button onClick={() => void markRead(n.id)} title="Bu bildirimi sizin için okundu işaretler (alındı işaretinden ayrı)" className="cursor-pointer rounded border border-[var(--sl500)]/40 px-2 py-1 text-[10px] font-semibold text-[var(--sl300)] hover:bg-[var(--sl500)]/10">👁 Okundu</button>}
                    <button onClick={() => relay(n.id)} title="Bildirimin iletildiğini kaydet" className="cursor-pointer rounded border border-[var(--sl500)]/40 px-2 py-1 text-[10px] font-semibold text-[var(--sl300)] hover:bg-[var(--sl500)]/10">İletildi…</button>
                    <button onClick={() => escalate(n.id)} title="Eskalasyonu kaydet" className="cursor-pointer rounded border border-amber-500/40 px-2 py-1 text-[10px] font-semibold text-[var(--ac-amber300)] hover:bg-amber-500/10">⚑ Eskalasyon</button>
                    {n.reminderCount ? (
                      <span className="rounded bg-[var(--sl500)]/15 px-1 py-0.5 text-[9px] text-[var(--sl300)]" title={n.lastReminderAt ? `Son hatırlatma: ${new Date(n.lastReminderAt).toLocaleTimeString("tr-TR")}` : undefined}>
                        🔔 {n.reminderCount} hatırlatma
                      </span>
                    ) : null}
                    {n.escalated && n.escalationRole && (
                      <span className="rounded bg-amber-500/15 px-1 py-0.5 text-[9px] text-[var(--ac-amber200)]" title={n.escalationContact || undefined}>
                        ⚑ {n.escalationRole}
                      </span>
                    )}
                    <span className={`ml-auto text-[9.5px] ${n.escalated ? "text-[var(--ac-amber300)]" : "text-[var(--sl500)]"}`}>
                      {n.escalated ? "⚑ Eskalasyonlu" : "kapanış:"}
                    </span>
                    <span className="w-20 truncate text-right text-[9.5px] text-[var(--sl400)]" title={kapanisMetni(n)}>{n.escalated ? "" : kapanisMetni(n)}</span>
                  </div>
                </div>
              ))}
            </div>
          )}

          {tab === "adt" && (
            <div className="max-h-80 overflow-y-auto">
              <p className="border-b border-[var(--t18)] bg-[var(--t06)] px-3 py-2 text-[10px] leading-snug text-[var(--sl400)]">
                HBYS’de hasta kimliği düzeltildiğinde veya iki hasta birleştirildiğinde açık çalışma <b>kendiliğinden yeniden yüklenmez</b> (okunan görüntünün altından seri değişmez). Aşağıdaki uyarıyı görünce çalışmayı listeden yeniden açıp hasta bilgisini doğrulayın.
              </p>
              {adtItems.length === 0 && <p className="p-4 text-center text-xs text-[var(--sl500)]">Uyarı yok.</p>}
              {adtItems.map((n) => (
                <div key={n.id} className="border-b border-[var(--t18)] p-3 text-[11px]">
                  <div className="flex items-center justify-between">
                    <span className={`rounded px-1.5 py-0.5 font-mono text-[9px] font-black ${n.severity === "orta" ? "bg-orange-500/20 text-[var(--ac-orange300)]" : "bg-cyan-500/15 text-[var(--ac-cyan300)]"}`}>{n.severity.toUpperCase()}</span>
                    <span className="font-mono text-[9.5px] text-[var(--sl500)]">{new Date(n.createdAt).toLocaleString("tr-TR")}</span>
                  </div>
                  <p className="mt-1 text-[var(--sl200)]">{n.message}</p>
                  {n.studyUid && <p className="mt-0.5 break-all font-mono text-[9.5px] text-[var(--sl500)]">{n.studyUid}</p>}
                  <div className="mt-1.5 flex items-center gap-1.5">
                    {!n.ackAt
                      ? <button onClick={() => void ack(n.id)} className="cursor-pointer rounded bg-cyan-500 px-2.5 py-1 text-[10.5px] font-bold text-[var(--sl950)] hover:bg-cyan-400">Gördüm</button>
                      : <span className="text-[10px] text-[var(--ac-emerald300)]">✓ {n.ackByName} · {new Date(n.ackAt).toLocaleTimeString("tr-TR")}</span>}
                    <span className="ml-auto text-[9.5px] text-[var(--sl500)]">ayrıntı: denetim izi (adt.update / adt.merge)</span>
                  </div>
                </div>
              ))}
            </div>
          )}

          {tab === "takip" && (
            <div className="max-h-80 overflow-y-auto">
              {followups.length === 0 && <p className="p-4 text-center text-xs text-[var(--sl500)]">Takip önerisi yok. Onaylı raporlardaki “Öneri” metni otomatik buraya düşer.</p>}
              {followups.map((n) => (
                <div key={n.id} className={`border-b border-[var(--t18)] p-3 text-[11px] ${n.status !== "acik" ? "opacity-60" : ""}`}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5">
                      {n.severity !== "bilgi" && (
                        <span className={`rounded px-1.5 py-0.5 text-[9px] font-black ${n.severity === "kritik" ? "bg-rose-500/25 text-[var(--ac-rose200)]" : "bg-orange-500/25 text-[var(--ac-orange200)]"}`}>
                          {n.severity.toUpperCase()}
                        </span>
                      )}
                      <span className={`rounded px-1.5 py-0.5 text-[9px] font-black ${n.status === "acik" ? "bg-emerald-500/20 text-[var(--ac-emerald300)]" : n.status === "tamamlandi" ? "bg-[var(--sl500)]/20 text-[var(--sl400)]" : "bg-rose-500/20 text-[var(--ac-rose300)]"}`}>
                        {n.status === "acik" ? "AÇIK" : n.status === "tamamlandi" ? "TAMAMLANDI" : "İPTAL"}
                      </span>
                    </span>
                    <span className="font-mono text-[9.5px] text-[var(--sl500)]">
                      {[n.modality, n.bodyRegion].filter(Boolean).join(" · ") || "—"} {n.dueDate ? `· son ${n.dueDate}` : ""}
                    </span>
                  </div>
                  <p className="mt-1 text-[var(--sl200)]">{n.message}</p>
                  {n.recommendedIntervalDays != null && <p className="mt-0.5 text-[10px] text-[var(--sl400)]">Önerilen aralık: {n.recommendedIntervalDays} gün</p>}
                  {n.status === "acik" && n.dueDate && (() => {
                    const due = new Date(`${n.dueDate}T00:00:00`).getTime();
                    const d = Number.isFinite(due) ? Math.round((due - new Date().setHours(0, 0, 0, 0)) / 86400000) : null;
                    if (d === null) return null;
                    const label = d < 0 ? `${-d} gün gecikti` : d === 0 ? "bugün" : `${d} gün kaldı`;
                    const tone = d < 0 ? "bg-rose-500/20 text-[var(--ac-rose200)]" : d <= 14 ? "bg-amber-500/20 text-[var(--ac-amber200)]" : "bg-[var(--sl500)]/15 text-[var(--sl300)]";
                    return <span className={`ml-1 inline-block rounded px-1 py-0.5 text-[9.5px] font-bold ${tone}`}>⏳ {label}</span>;
                  })()}
                  {n.studyUid && <p className="mt-0.5 font-mono text-[9.5px] text-[var(--sl500)]">{n.studyUid}</p>}
                  {n.status === "acik" && (
                    <div className="mt-1.5 flex gap-1.5">
                      <button onClick={() => setFollowup(n.id, "tamamlandi")} className="cursor-pointer rounded bg-emerald-500 px-2.5 py-1 text-[10.5px] font-bold text-[var(--sl950)] hover:bg-emerald-400">Tamamlandı</button>
                      <button onClick={() => setFollowup(n.id, "iptal")} className="cursor-pointer rounded border border-rose-500/40 px-2 py-1 text-[10px] font-semibold text-[var(--ac-rose300)] hover:bg-rose-500/10">İptal</button>
                      <button onClick={() => void recordOutcome(n.id)} title="Sonuç kaydıyla kapat (HBYS iadesi)" className="cursor-pointer rounded border border-cyan-500/40 px-2 py-1 text-[10px] font-semibold text-[var(--ac-cyan300)] hover:bg-cyan-500/10">📥 Sonuç</button>
                    </div>
                  )}
                  {n.outcomeText && (
                    <p className="mt-1 rounded border border-emerald-500/25 bg-emerald-500/5 px-1.5 py-1 text-[10px] text-[var(--ac-emerald200)]">
                      ✓ Sonuç: {n.outcomeText.slice(0, 220)}
                    </p>
                  )}
                  {n.completedAt && (
                    <p className="mt-1 text-[10px] text-[var(--sl500)]">
                      Kapatıldı: {new Date(n.completedAt).toLocaleString("tr-TR")}
                      {n.confirmedByName ? ` · doğrulayan: ${n.confirmedByName}` : " · doğrulama kaydı yok"}
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}

          {tab === "drl" && queue && (
            <div className="max-h-80 overflow-y-auto">
              {queueMsg && <p className="border-b border-[var(--t18)] bg-[var(--t10)] px-3 py-1 text-[10px] text-[var(--ac-amber300)]">{queueMsg}</p>}
              {queue.pending === 0 ? (
                <p className="p-4 text-center text-xs text-[var(--sl500)]">Onay bekleyen DRL sürümü yok.</p>
              ) : (
                <>
                  <div className="border-b border-[var(--t18)] px-3 py-1.5">
                    <p className="text-[10px] text-[var(--sl400)]">
                      {queue.note} Onay «ikinci kişi» kuralına bağlıdır; ayrıntı ve ret gerekçesi doz panelindedir.
                    </p>
                    <div className="mt-1 flex items-center gap-2">
                      <button onClick={() => void notifyQueue()} disabled={notifyBusy} title="Onay bekleyen sürümleri kurumun bildirim kanallarına iletir (sürümü onaylamaz; tekrar koruması sunucuda)" className="cursor-pointer rounded border border-cyan-500/40 px-2 py-0.5 text-[9.5px] font-bold text-[var(--ac-cyan300)] hover:bg-cyan-500/10 disabled:opacity-40">📣 Kanallara bildir</button>
                      {queue.lastNotifyAt && <span className="text-[9.5px] text-[var(--sl500)]">son: {new Date(queue.lastNotifyAt).toLocaleString("tr-TR")}</span>}
                    </div>
                  </div>
                  {queue.items.map((it) => (
                    <div key={it.id} className="border-b border-[var(--t18)] p-3 text-[11px]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-[9.5px] text-[var(--sl500)]">#{it.id}</span>
                        <span className={`font-mono text-[9.5px] ${it.stale ? "text-[var(--ac-amber300)]" : "text-[var(--sl500)]"}`}>
                          {it.ageDays} gün · {new Date(it.savedAt).toLocaleDateString("tr-TR")}
                        </span>
                      </div>
                      <p className="mt-0.5 text-[var(--sl200)]">{it.savedByName || "—"} · {it.changeCount} değişiklik</p>
                      <div className="mt-1 flex items-center gap-1.5">
                        {it.canApprove ? (
                          <button onClick={() => void approveDrl(it.id)} className="cursor-pointer rounded bg-emerald-500 px-2.5 py-1 text-[10.5px] font-bold text-[var(--sl950)] hover:bg-emerald-400">Onayla</button>
                        ) : (
                          <span className="text-[10px] text-[var(--sl500)]">{it.blockedReason ?? "onay için ikinci kişi gerekir"}</span>
                        )}
                        {it.stale && <span className="rounded bg-amber-500/20 px-1 py-0.5 text-[9px] text-[var(--ac-amber200)]">gecikmiş</span>}
                      </div>
                    </div>
                  ))}
                  {queue.pending > queue.items.length && (
                    <p className="px-3 py-1.5 text-[10px] text-[var(--sl500)]">İlk {queue.items.length} sürüm gösteriliyor.</p>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
