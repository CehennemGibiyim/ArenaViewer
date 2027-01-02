import { NextRequest, NextResponse } from "next/server";
import { and, desc, eq, isNull, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { notifications } from "@/db/schema";
import { audit } from "@/lib/server/audit";
import { authorize } from "@/lib/server/auth";
import { canAccessStudyUid, notificationScopeCondition, scopeForUser } from "@/lib/server/tenantRepo";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { tenantDeniedMessage } from "@/lib/tenant";
import { closeLoopUpdate, setFollowupStatus } from "@/lib/server/closeLoop";
import { openFollowupTasks } from "@/lib/server/resultRepo";
import { closureLedger, confirmFollowupOutcome, parseEscalationTarget, runCloseLoopSweep } from "@/lib/server/closeLoopSweep";
import { ESCALATION_ROLES, loopStatus } from "@/lib/closeLoopRules";
import { followupCsv, matchReturnedResult, summarizeFollowups, type FollowupTask } from "@/lib/followupQueue";
import { markNotificationRead, notificationReadsFor, scopeOrg } from "@/lib/server/notificationReadsRepo";
import { withReadState } from "@/lib/notifyReads";

export const dynamic = "force-dynamic";

const SEVERITIES = ["kritik", "yuksek", "orta", "dusuk", "bilgi"];

const map = (r: typeof notifications.$inferSelect) => ({
  id: r.id,
  createdAt: r.createdAt,
  kind: (r.kind ?? "finding") as "finding" | "followup" | "peer" | "adt",
  severity: r.severity,
  studyUid: r.studyUid,
  message: r.message,
  ackBy: r.ackBy,
  ackByName: r.ackByName,
  ackAt: r.ackAt,
  relayedTo: r.relayedTo,
  relayedAt: r.relayedAt,
  escalated: r.escalated,
  escalatedAt: r.escalatedAt,
  lastReminderAt: r.lastReminderAt,
  reminderCount: r.reminderCount,
  escalationRole: r.escalationRole,
  escalationContact: r.escalationContact,
  modality: r.modality,
  bodyRegion: r.bodyRegion,
  recommendedIntervalDays: r.recommendedIntervalDays,
  dueDate: r.dueDate,
  status: r.status as "acik" | "tamamlandi" | "iptal",
  completedAt: r.completedAt,
  outcomeText: r.outcomeText,
  confirmedByName: r.confirmedByName,
  confirmedAt: r.confirmedAt,
  reportId: r.reportId,
  ...(() => {
    // ADT uyarısı bilgilendirmedir: süre/eskalasyon durumu hesaplanmaz.
    if (r.kind === "adt") return {};
    const st = loopStatus({ id: r.id, severity: r.severity, createdAt: r.createdAt, ackAt: r.ackAt, relayedAt: r.relayedAt, escalated: r.escalated, escalatedAt: r.escalatedAt });
    return { loopState: st.state, loopLabel: st.label, ageMinutes: st.ageMinutes, dueInMinutes: st.dueInMinutes };
  })(),
});

/** Bildirimler; `?kind=followup` yalnız takip görevlerini verir. */
export async function GET(req: NextRequest) {
  const a = await authorize(req);
  if ("error" in a) return a.error;
  const sp = req.nextUrl.searchParams;
  // Kurum izolasyonu: bildirimler `study_uid` üzerinden kuruma bağlanır; boş
  // UID'li sistem bildirimleri görünür kalır (hasta kimliği taşımaz).
  const scope = scopeForUser(a.user);
  enterTenantScope(scope); // istek boyunca kapsam bağlantıya bildirilir (RLS hazırlığı)
  const orgCond = notificationScopeCondition(scope);
  const scoped = (cond?: SQL): SQL | undefined => (orgCond ? (cond ? and(cond, orgCond) : orgCond) : cond);
  if (sp.get("followup") === "summary" || sp.get("followup") === "csv") {
    const rowsF = (await db.select().from(notifications).where(scoped(eq(notifications.kind, "followup"))).orderBy(desc(notifications.id)).limit(500));
    const tasks: FollowupTask[] = rowsF.map((r) => ({
      id: r.id, kind: r.kind ?? "followup", status: (r.status ?? "acik") as FollowupTask["status"],
      dueDate: r.dueDate ?? "", severity: r.severity, message: r.message,
      modality: r.modality, bodyRegion: r.bodyRegion, studyUid: r.studyUid, reportId: r.reportId,
    }));
    const sum = summarizeFollowups(tasks);
    if (sp.get("followup") === "csv") {
      return new NextResponse(followupCsv(tasks), { headers: { "Content-Type": "text/csv; charset=utf-8", "Cache-Control": "no-store" } });
    }
    return NextResponse.json({
      open: sum.open, overdue: sum.overdue, dueToday: sum.dueToday, upcoming: sum.upcoming,
      alerting: sum.alerting.map((t) => ({ id: t.id, message: t.message.slice(0, 160), dueDate: t.dueDate, severity: t.severity })),
      ordered: sum.ordered.slice(0, 100).map((t) => ({ id: t.id, message: t.message.slice(0, 160), dueDate: t.dueDate, severity: t.severity, modality: t.modality, bodyRegion: t.bodyRegion, status: t.status })),
    });
  }
  // Kapanış defteri: "kim, ne zaman aldı/iletti/eskale etti" zinciri — dış
  // denetim ve akreditasyon için indirilebilir metin. Hasta kimliği içermez.
  if (sp.get("ledger") === "1") {
    const led = await closureLedger(Date.now(), scope);
    await audit(a.user, "notify.ledger_export", "notification", 0, { rows: led.rows.length });
    if (sp.get("format") === "txt") {
      return new NextResponse(
        [`# Kapanış defteri — ${led.generatedAt}`, `# açık: ${led.open} · süresi geçmiş-alınmamış: ${led.overdueUnacked}`, ...led.rows].join("\n"),
        { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } },
      );
    }
    return NextResponse.json(led);
  }
  if (sp.get("escalation") === "1") {
    const rowsAll = await db.select().from(notifications).where(scoped()).orderBy(desc(notifications.id)).limit(500);
    const st = rowsAll
      .filter((r) => r.status === "acik")
      .map((r) => ({ row: r, st: loopStatus({ id: r.id, severity: r.severity, createdAt: r.createdAt, ackAt: r.ackAt, relayedAt: r.relayedAt, escalated: r.escalated, escalatedAt: r.escalatedAt }) }))
      .filter((x) => x.st.remind)
      .sort((a, b) => b.st.ageMinutes - a.st.ageMinutes);
    return NextResponse.json({
      roles: ESCALATION_ROLES,
      items: st.map((x) => ({ id: x.row.id, severity: x.row.severity, message: x.row.message.slice(0, 200), state: x.st.state, label: x.st.label, ageMinutes: x.st.ageMinutes, relayedTo: x.row.relayedTo })),
    });
  }
  const limit = Math.min(Number(sp.get("limit") ?? "50") || 50, 200);
  const rows = await db.select().from(notifications).where(scoped()).orderBy(desc(notifications.id)).limit(limit);
  // ADT uyarıları (HBYS kimlik düzeltmesi/birleştirme) kapanış döngüsü kurallarına
  // **girmez**: bunlar bulgu değil bilgilendirmedir. Hatırlatma/eskalasyon sayacı
  // onları sürükleyip "kritik bulgu" rozetini şişirmesin diye `loopState`/`age`
  // alanları boş bırakılır. `kind=adt` ile ayrıca süzülebilir.
  const out =
    sp.get("kind") === "followup" ? rows.filter((r) => r.kind === "followup")
      : sp.get("kind") === "adt" ? rows.filter((r) => r.kind === "adt")
        : rows;
  // Okundu durumu çağırana özeldir (ack'ten ayrı sınıf); kayıt açılamazsa
  // alanlar null döner — liste yine de çalışır.
  const reads = await notificationReadsFor(a.user.id, out.map((r) => r.id));
  return NextResponse.json(withReadState(out.map(map), reads));
}

/**
 * Bildirim üzerinde kapanış döngüsü / görev durumu işlemi:
 *  - `action=relay`   → iletildi kanıtı (relayedTo/relayedAt)
 *  - `action=escalate`→ eskalasyon kaydı
 *  - `action=status`  → takip görevi durumu
 *  - `action=outcome` → sonuç kaydı ve kapanış; `auto: true` yalnız uyan görevi **önerir**
 *  - `action=read`    → okundu kaydı (kullanıcı başına; ack'ten ayrı sınıf)
 *  - belirtmezse      → “alındı” (ack)
 */
export async function PATCH(req: NextRequest) {
  const a = await authorize(req, ["radyolog", "yonetici"]);
  if ("error" in a) return a.error;
  const b = (await req.json().catch(() => ({}))) as {
    id?: number;
    action?: string;
    relayedTo?: string;
    escalate?: boolean;
    status?: string;
    auto?: boolean;
  };
  const scope = scopeForUser(a.user);
  enterTenantScope(scope); // istek boyunca kapsam bağlantıya bildirilir (RLS hazırlığı)

  // Toplu tarama: süresi dolan bildirimleri eskale et (id gerekmez).
  if (b.action === "sweep") {
    // Kapanış döngüsü taraması: eskalasyon + hatırlatma + takip uyarıları.
    // Zamanlanmış uçla AYNI kod yolu (mantık ikizlenmez).
    const target = parseEscalationTarget(b as { escalationRole?: string; escalationContact?: string });
    if (!target.ok) return NextResponse.json({ error: target.error }, { status: 400 });
    const res = await runCloseLoopSweep({ target: target.target, actor: a.user });
    return NextResponse.json(res);
  }

  // Otomatik eşleşen sonuçta görev henüz bilinmez; diğer işlemler tek bildirime yapılır.
  const auto = b.action === "outcome" && b.auto === true;
  const id = Number(b.id);
  if (!auto) {
    if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "id gerekli" }, { status: 400 });
    const row = (await db.select({ studyUid: notifications.studyUid }).from(notifications).where(eq(notifications.id, id)).limit(1))[0];
    if (!row) return NextResponse.json({ error: "Bulunamadı" }, { status: 404 });
    // Kurum izolasyonu: başka kurumun bildirimi üzerinde işlem yapılamaz.
    if (row.studyUid && !(await canAccessStudyUid(row.studyUid, scope))) {
      return NextResponse.json({ error: tenantDeniedMessage(scope) }, { status: 404 });
    }
  }

  // HBYS/RIS iadesi: sonucu takip görevine yazar ve görevi kapatır.
  if (b.action === "outcome") {
    const ob = b as { outcome?: string; reportId?: number; studyUid?: string; modality?: string; bodyRegion?: string };
    const text = (ob.outcome ?? "").trim();
    if (text.length < 1) return NextResponse.json({ error: "Sonuç metni gerekli" }, { status: 400 });
    if (auto) {
      // Yalnız öneri: metin hasta taşımaz, doğru görevi hekim onaylar ve kayıt `id` ile yapılır.
      const match = matchReturnedResult({ reportId: ob.reportId ?? null, studyUid: ob.studyUid, modality: ob.modality, bodyRegion: ob.bodyRegion, text }, await openFollowupTasks(scope));
      if (!match.task) return NextResponse.json({ error: match.reason }, { status: 409 });
      const { id: candidate, message, dueDate, studyUid } = match.task;
      return NextResponse.json({ ok: true, match: match.reason, confirm: { id: candidate, message, dueDate, studyUid } });
    }
    const task = (await db.select({ message: notifications.message, status: notifications.status }).from(notifications).where(and(eq(notifications.id, id), eq(notifications.kind, "followup"))).limit(1))[0];
    if (!task) return NextResponse.json({ error: "Takip görevi bulunamadı" }, { status: 404 });
    if (task.status !== "acik") return NextResponse.json({ error: "Kapalı takip görevinin sonucu değiştirilemez" }, { status: 409 });
    // Kapanış kanıtı: sonuç metni ayrı alanda saklanır (mesaj geçmişi bozulmaz)
    // ve "kim doğruladı" bilgisi ile birlikte denetim izine yazılır.
    const stamp = new Date();
    await confirmFollowupOutcome({ id, outcomeText: text, actor: a.user });
    await db.update(notifications).set({
      message: `${task.message}\n---\nSonuç (${stamp.toISOString().slice(0, 16).replace("T", " ")}): ${text}`.slice(0, 8000),
    }).where(eq(notifications.id, id));
    await audit(a.user, "notify.followup_outcome", "notification", id, { match: "Elle seçildi", chars: text.length });
    return NextResponse.json({ ok: true, id, match: "Elle seçildi" });
  }

  if (b.action === "relay" || b.action === "escalate") {
    await closeLoopUpdate(id, { relayedTo: b.relayedTo, escalate: b.action === "escalate" });
    await audit(a.user, "notify.relay", "notification", id, { action: b.action, relayedTo: b.relayedTo ?? "" });
    return NextResponse.json({ ok: true });
  }

  if (b.action === "status") {
    const st = b.status ?? "";
    if (!["acik", "tamamlandi", "iptal"].includes(st)) return NextResponse.json({ error: "Geçersiz durum" }, { status: 400 });
    await setFollowupStatus(id, st as "acik" | "tamamlandi" | "iptal");
    await audit(a.user, "notify.followup", "notification", id, { status: st });
    return NextResponse.json({ ok: true });
  }

  // Okundu: yalnız çağıranın görme işareti; ilk işaretlemede denetime yazılır.
  if (b.action === "read") {
    const res = await markNotificationRead(id, a.user.id, scopeOrg(scope));
    if (!res.stored) return NextResponse.json({ error: "Okundu kaydı yazılamadı" }, { status: 503 });
    if (res.first) await audit(a.user, "notify.read", "notification", id, {});
    return NextResponse.json({ ok: true, alreadyRead: !res.first });
  }

  // İlk alan yazılır: eşzamanlı iki "alındı"dan ikincisi birincinin adını ezmez.
  const acked = await db.update(notifications).set({ ackBy: a.user.id, ackByName: a.user.fullName, ackAt: new Date() })
    .where(and(eq(notifications.id, id), isNull(notifications.ackAt))).returning({ severity: notifications.severity });
  if (acked[0]) await audit(a.user, "notify.ack", "notification", id, { severity: acked[0].severity });
  return NextResponse.json({ ok: true });
}

/** Elle/dış kaynaktan yeni takip önerisi görevi. */
export async function POST(req: NextRequest) {
  const a = await authorize(req, ["radyolog", "yonetici"]);
  if ("error" in a) return a.error;
  const b = (await req.json().catch(() => ({}))) as {
    studyUid?: string;
    message?: string;
    modality?: string;
    bodyRegion?: string;
    recommendedIntervalDays?: number | null;
    dueDate?: string;
    reportId?: number | null;
    severity?: string;
  };
  const msg = (b.message ?? "").trim();
  if (msg.length < 3 || msg.length > 2000) return NextResponse.json({ error: "Mesaj 3–2000 karakter olmalı" }, { status: 400 });
  // Kurum izolasyonu: başka kurumun çalışmasına takip görevi eklenemez.
  if (b.studyUid) {
    const scope = scopeForUser(a.user);
    enterTenantScope(scope); // istek boyunca kapsam bağlantıya bildirilir (RLS hazırlığı)
    if (!(await canAccessStudyUid(b.studyUid, scope))) {
      return NextResponse.json({ error: tenantDeniedMessage(scope) }, { status: 404 });
    }
  }
  const days = b.recommendedIntervalDays;
  const sev: string = SEVERITIES.includes(b.severity ?? "") ? (b.severity as string) : "bilgi";
  const ins = await db
    .insert(notifications)
    .values({
      kind: "followup",
      // Bildirimin önem derecesi (D1 kapanış döngüsünde aynı değer taşınır).
      severity: sev,
      studyUid: (b.studyUid ?? "").slice(0, 64),
      message: msg,
      modality: (b.modality ?? "").slice(0, 16),
      bodyRegion: (b.bodyRegion ?? "").slice(0, 120),
      recommendedIntervalDays: days && Number.isFinite(days) ? Math.round(days) : null,
      dueDate: (b.dueDate ?? "").slice(0, 10),
      status: "acik",
      reportId: b.reportId ?? null,
    })
    .returning({ id: notifications.id });
  await audit(a.user, "notify.followup.create", "notification", ins[0].id, { dueDate: (b.dueDate ?? "").slice(0, 10) });
  return NextResponse.json({ ok: true, id: ins[0].id });
}
