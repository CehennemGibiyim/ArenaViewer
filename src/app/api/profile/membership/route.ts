/**
 * Çoklu üyelik ucu (f-kimlik-rbac).
 *
 * `GET`  → oturumdaki kullanıcının üyelikleri + etkin kurum + **etkin rol**.
 * `POST` → `{ org }` ile etkin kurumu değiştirir. Yalnız **üye olunan** kuruma
 *          geçilebilir; aksi halde 403 (yetki artmaz, rastgele kurum seçilemez).
 *
 * Etkin kurum oturum kaydında (`user_sessions.active_org`) tutulur: aynı hekim
 * bir cihazda bir kurumda, diğerinde başka kurumda çalışabilir; oturum iptalinde
 * seçim de düşer. Oturum kaydı yoksa (şema uygulanmamış/eski kurulum) geçiş
 * yapılamaz — sessizce "oldu" demek yerine 409 döner.
 */
import { NextRequest, NextResponse } from "next/server";
import { authorize, requestSessionId } from "@/lib/server/auth";
import { audit } from "@/lib/server/audit";
import { activeOrgForSession, listMemberships, setActiveOrg } from "@/lib/server/membershipRepo";
import { canSwitch, effectiveRole, membershipSummary, normalizeOrg } from "@/lib/membership";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const a = await authorize(req);
  if ("error" in a) return a.error;
  const { memberships, invalid } = await listMemberships(a.user.id);
  const activeOrg = await activeOrgForSession(requestSessionId(req));
  return NextResponse.json({
    memberships: memberships.map((m) => ({
      org: m.org,
      role: m.role,
      source: m.source,
      label: membershipSummary(m.org, m.role),
      active: m.org === activeOrg,
    })),
    activeOrg,
    role: effectiveRole(a.user.role, memberships, activeOrg),
    /** Bozuk satırlar sessizce yutulmaz: yönetici görebilsin. */
    invalid,
  });
}

export async function POST(req: NextRequest) {
  const a = await authorize(req);
  if ("error" in a) return a.error;
  const sid = requestSessionId(req);
  if (!sid) return NextResponse.json({ error: "Oturum kaydı yok; kurum değiştirilemez." }, { status: 409 });

  const body = (await req.json().catch(() => null)) as { org?: unknown } | null;
  const org = normalizeOrg(body?.org);
  const { memberships } = await listMemberships(a.user.id);
  const decision = canSwitch(memberships, org);
  if (!decision.ok) {
    await audit(a.user, "membership.switch_denied", "user", a.user.id, { org: org.slice(0, 32) });
    return NextResponse.json({ error: decision.reason }, { status: decision.reason.startsWith("Geçersiz") ? 400 : 403 });
  }
  const ok = await setActiveOrg(sid, decision.membership.org);
  if (!ok) return NextResponse.json({ error: "Kurum değiştirilemedi (oturum kaydı yazılamadı)." }, { status: 409 });
  await audit(a.user, "membership.switch", "user", a.user.id, { org: decision.membership.org });
  return NextResponse.json({
    ok: true,
    org: decision.membership.org,
    role: decision.membership.role,
    label: membershipSummary(decision.membership.org, decision.membership.role),
  });
}
