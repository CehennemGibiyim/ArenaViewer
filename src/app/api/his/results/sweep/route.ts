import { NextRequest, NextResponse } from "next/server";
import { cronAuth } from "@/lib/server/cronAuth";
import { currentUser } from "@/lib/server/auth";
import {
  clearPullSchedule, normalizeScope, pullState, runResultPull, runScheduledScopes, savePullSchedule,
} from "@/lib/server/resultPullRepo";

export const dynamic = "force-dynamic";

/**
 * Sonuç çekiminin **zamanlanmış** giriş noktası (d-followup kalanı).
 *
 * Neden ayrı uç: çekim yalnız elle çalışan köprü sürecine bağlı olamaz.
 * Bir cron/zamanlayıcı (systemd timer, k8s CronJob, HBYS zamanlayıcısı) bu uca
 * POST eder; uç **vade** kontrolünü kendisi yapar ve tur kaydını yazar.
 *
 * **Kapsam (kurum):** oturum yolunda etkin kurum otomatik kullanılır; Bearer
 * (cron) yolunda kapsam açıkça verilir (`?org=` ya da gövdede `org`). Kapsam
 * verilmezse kurulum geneli geçerlidir. `allOrgs: true` (yalnız Bearer) kurulum
 * geneli + yaması olan tüm kurumları tek çağrıda dolaşır.
 *
 * Kimlik: `cronAuth` (Bearer CRON_SECRET ya da hesap modunda radyolog/yönetici).
 * Demo modunda yalnız Bearer yolu açıktır (parolasız zamanlayıcı ucu yok).
 *
 * Yanıt kişisel veri içermez: sayaçlar, aralık, katman (kurum/kurulum) ve son
 * tur özeti döner. **GET** durum ucu sır taşımadığı için kimlik istemez
 * (oturum varsa etkin kurum, yoksa kurulum geneli); yazma/çalıştırma yolları
 * `cronAuth` ile korunur.
 */
function scopeOf(org: unknown): { ok: true; org: string } | { ok: false } {
  const normalized = normalizeScope(org);
  return normalized === null ? { ok: false } : { ok: true, org: normalized };
}

export async function GET(req: NextRequest) {
  // Durum ucu: kimlik istemez (sayaç/aralık dışında veri yok). Oturum varsa
  // etkin kurumun görünümü, yoksa kurulum geneli + yaması olan kurum listesi.
  const user = await currentUser(req).catch(() => null);
  const requested = (user?.org ?? "").trim() || (req.nextUrl.searchParams.get("org") ?? "");
  const scope = scopeOf(requested);
  if (!scope.ok) {
    return NextResponse.json({ error: "Kurum kodu geçersiz (en fazla 64 karakter, kontrol karakteri yok)." }, { status: 400 });
  }
  return NextResponse.json({
    ok: true,
    via: user ? "session" : "anonim",
    cronConfigured: (process.env.CRON_SECRET ?? "").trim().length > 0,
    ...(await pullState(scope.org)),
  });
}

export async function POST(req: NextRequest) {
  const gate = await cronAuth(req);
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });
  const actor = gate.actor;

  const body = (await req.json().catch(() => ({}))) as {
    dryRun?: boolean;
    force?: boolean;
    schedule?: unknown;
    /** Kurum yamasını kaldır (üst katmana dön). */
    clearSchedule?: boolean;
    /** Kapsam (yalnız Bearer yolunda dikkate alınır). */
    org?: string;
    /** Kurulum geneli + tüm kurum yamaları (yalnız Bearer). */
    allOrgs?: boolean;
  };

  const scope = scopeOf(gate.via === "session" ? gate.org : (body.org ?? ""));
  if (!scope.ok) {
    return NextResponse.json({ error: "Kurum kodu geçersiz (en fazla 64 karakter, kontrol karakteri yok)." }, { status: 400 });
  }
  const org = scope.org;

  if (body.allOrgs === true) {
    // Kapsamlar arası tur yalnız makine kimliğiyle: oturum sahibinin kurumu
    // dışındaki kurumlara yazmak yetki aşımı olurdu.
    if (gate.via !== "cron") {
      return NextResponse.json(
        { error: "allOrgs yalnız Bearer CRON_SECRET ile çağrılabilir; oturum yolu kendi kurumuyla sınırlıdır." },
        { status: 403 },
      );
    }
    const summary = await runScheduledScopes({
      dryRun: body.dryRun === true,
      force: body.force === true,
      actor: null,
      via: "cron",
    });
    return NextResponse.json({ ok: true, allOrgs: true, ...summary, ...(await pullState("")) });
  }

  // Zamanlama ayarı da buradan kaydedilebilir (yönetici paneliyle aynı uç):
  // ayrı yazma yolu açmak yerine tek kapı + tek denetim.
  if (body.schedule !== undefined) {
    const saved = await savePullSchedule(body.schedule, actor, org);
    if (!saved.ok) return NextResponse.json({ error: saved.error }, { status: 400 });
    if (body.dryRun !== true && body.force !== true) {
      return NextResponse.json({ ok: true, saved: saved.schedule, ...(await pullState(org)) });
    }
  }

  if (body.clearSchedule === true) {
    const cleared = await clearPullSchedule(actor, org);
    if (!cleared.ok) {
      return NextResponse.json(
        {
          error: org
            ? "Bu kurumun zamanlama yaması yok; kurulum değeri geçerli."
            : "Kurulum geneli zamanlama silinemez; kapatmak için enabled:false kaydedin.",
          code: "yok",
          ...(await pullState(org)),
        },
        { status: 404 },
      );
    }
    if (body.dryRun !== true && body.force !== true) {
      return NextResponse.json({ ok: true, cleared: true, ...(await pullState(org)) });
    }
  }

  if (body.schedule === undefined && body.clearSchedule !== true && body.dryRun !== true && body.force !== true) {
    // Zamanlayıcı çağrısı: yalnız zamanlama açık ve vadesi geldiyse çeker.
    const state = await pullState(org);
    if (!state.schedule.enabled) {
      return NextResponse.json({
        ok: true, ran: false, reason: "kapalı",
        hint: "Zamanlama kapalı. Açmak için { schedule: { enabled: true, intervalMin } } gönderin (kurum kapsamı için org alanı) ya da force:true ile elle çalıştırın.",
        ...state,
      });
    }
  }

  const result = await runResultPull({
    dryRun: body.dryRun === true,
    force: body.force === true,
    actor: actor ? { id: actor.id, username: actor.username } : null,
    via: gate.via,
    org,
  });

  if (!result.ok) {
    const status = result.configured ? 502 : 503;
    return NextResponse.json(
      { ok: false, error: result.error, ...(result.configured ? {} : { missingEnv: result.missing }), ...(await pullState(org)) },
      { status },
    );
  }
  if (!result.ran) {
    return NextResponse.json({ ok: true, ran: false, reason: result.reason, nextDueAt: result.nextDueAt, ...(await pullState(org)) });
  }
  return NextResponse.json({
    ok: true,
    ran: true,
    dryRun: result.dryRun,
    accepted: result.accepted,
    skipped: result.skipped,
    matched: result.matched,
    unmatched: result.unmatched,
    batchId: result.batchId,
    durationMs: result.durationMs,
    nextDueAt: result.nextDueAt,
    ...(await pullState(org)),
  });
}
