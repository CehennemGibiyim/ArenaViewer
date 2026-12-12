import { NextRequest, NextResponse } from "next/server";
import { and, desc, eq, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { notifications } from "@/db/schema";
import { audit } from "@/lib/server/audit";
import { authorize } from "@/lib/server/auth";
import { canAccessStudyUid, notificationScopeCondition, scopeForUser } from "@/lib/server/tenantRepo";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { tenantDeniedMessage } from "@/lib/tenant";
import { closeLoopUpdate, setFollowupStatus } from "@/lib/server/closeLoop";
import { closureLedger, confirmFollowupOutcome, parseEscalationTarget, runCloseLoopSweep } from "@/lib/server/closeLoopSweep";
import { ESCALATION_ROLES, loopStatus } from "@/lib/closeLoopRules";
import { followupCsv, matchReturnedResult, summarizeFollowups, type FollowupTask } from "@/lib/followupQueue";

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
  return NextResponse.json(out.map(map));
}

/**
 * Bildirim üzerinde kapanış döngüsü / görev durumu işlemi:
 *  - `action=relay`   → iletildi kanıtı (relayedTo/relayedAt)
 *  - `action=escalate`→ eskalasyon kaydı
 *  - `action=status`  → takip görevi durumu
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
  };
  if (!b.id) return NextResponse.json({ error: "id gerekli" }, { status: 400 });
  const cur = (await db.select().from(notifications).where(eq(notifications.id, b.id)).limit(1))[0];
  if (!cur) return NextResponse.json({ error: "Bulunamadı" }, { status: 404 });
  // Kurum izolasyonu: başka kurumun bildirimi üzerinde işlem yapılamaz.
  if (cur.studyUid) {
    const scope = scopeForUser(a.user);
    enterTenantScope(scope); // istek boyunca kapsam bağlantıya bildirilir (RLS hazırlığı)
    if (!(await canAccessStudyUid(cur.studyUid, scope))) {
      return NextResponse.json({ error: tenantDeniedMessage(scope) }, { status: 404 });
    }
  }

  // Toplu tarama: süresi dolan bildirimleri eskale et (id gerekmez).
  if (b.action === "sweep") {
    // Kapanış döngüsü taraması: eskalasyon + hatırlatma + takip uyarıları.
    // Zamanlanmış uçla AYNI kod yolu (mantık ikizlenmez).
    const target = parseEscalationTarget(b as { escalationRole?: string; escalationContact?: string });
    if (!target.ok) return NextResponse.json({ error: target.error }, { status: 400 });
    const res = await runCloseLoopSweep({ target: target.target, actor: a.user });
    return NextResponse.json(res);
  }

  // HBYS/RIS iadesi: sonucu açık göreve bağla ve kapat (eşleşme otomatik ya da elle).
  if (b.action === "outcome") {
    const ob = b as { id?: number; outcome?: string; reportId?: number; studyUid?: string; modality?: string; bodyRegion?: string; auto?: boolean };
    const rowsO = await db.select().from(notifications).where(eq(notifications.kind, "followup")).orderBy(desc(notifications.id)).limit(500);
    const tasks: FollowupTask[] = rowsO.map((r) => ({
      id: r.id, status: (r.status ?? "acik") as FollowupTask["status"], dueDate: r.dueDate ?? "", severity: r.severity,
      message: r.message, modality: r.modality, bodyRegion: r.bodyRegion, studyUid: r.studyUid, reportId: r.reportId,
    }));
    const match = ob.auto
      ? matchReturnedResult({ reportId: ob.reportId ?? null, studyUid: ob.studyUid, modality: ob.modality, bodyRegion: ob.bodyRegion, text: ob.outcome ?? "" }, tasks)
      : { task: tasks.find((t) => t.id === ob.id) ?? null, reason: "Elle seçildi" };
    if (!match.task) return NextResponse.json({ error: match.reason }, { status: 409 });
    const text = (ob.outcome ?? "").trim();
    if (text.length < 1) return NextResponse.json({ error: "Sonuç metni gerekli" }, { status: 400 });
    // Kapanış kanıtı: sonuç metni ayrı alanda saklanır (mesaj geçmişi bozulmaz)
    // ve "kim doğruladı" bilgisi ile birlikte denetim izine yazılır.
    const stamp = new Date();
    await confirmFollowupOutcome({ id: match.task.id, outcomeText: text, actor: a.user });
    await db.update(notifications).set({
      message: `${match.task.message}\n---\nSonuç (${stamp.toISOString().slice(0, 16).replace("T", " ")}): ${text}`.slice(0, 8000),
    }).where(eq(notifications.id, match.task.id));
    await audit(a.user, "notify.followup_outcome", "notification", match.task.id, { match: match.reason, chars: text.length });
    return NextResponse.json({ ok: true, id: match.task.id, match: match.reason });
  }

  if (b.action === "relay" || b.action === "escalate") {
    await closeLoopUpdate(b.id, { relayedTo: b.relayedTo, escalate: b.action === "escalate" });
    await audit(a.user, "notify.relay", "notification", b.id, { action: b.action, relayedTo: b.relayedTo ?? "" });
    return NextResponse.json({ ok: true });
  }

  if (b.action === "status") {
    const st = b.status ?? "";
    if (!["acik", "tamamlandi", "iptal"].includes(st)) return NextResponse.json({ error: "Geçersiz durum" }, { status: 400 });
    await setFollowupStatus(b.id, st as "acik" | "tamamlandi" | "iptal");
    await audit(a.user, "notify.followup", "notification", b.id, { status: st });
    return NextResponse.json({ ok: true });
  }

  if (!cur.ackAt) {
    await db.update(notifications).set({ ackBy: a.user.id, ackByName: a.user.fullName, ackAt: new Date() }).where(eq(notifications.id, b.id));
    await audit(a.user, "notify.ack", "notification", b.id, { severity: cur.severity });
  }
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
