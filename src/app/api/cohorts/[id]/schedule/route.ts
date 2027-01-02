import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { scopeForUser } from "@/lib/server/tenantRepo";
import { clearCohortSchedule, getCohort, loadCohortSchedule, saveCohortSchedule } from "@/lib/server/cohortRepo";
import { nextDueAt } from "@/lib/cohortSchedule";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

/**
 * Kohort zamanlaması ayarı (h-cohort) — yalnız yönetici yazar.
 * GET: okuma (radyolog/yönetici). PUT: { enabled, format, intervalHours }
 * doğrulanır (geçersiz değer reddedilir, kırpılmaz). DELETE: kaldırır;
 * kayıt yokken 404 (sessiz başarı yok). Kohort görünür değilse 404.
 */
async function guard(req: NextRequest, id: number, roles: readonly ("radyolog" | "yonetici")[]) {
  const a = await authorize(req, [...roles]);
  if ("error" in a) return { error: a.error };
  const scope = scopeForUser(a.user);
  enterTenantScope(scope);
  const cohort = await getCohort(id, scope);
  if (!cohort) return { error: NextResponse.json({ error: "Kohort bulunamadı" }, { status: 404 }) };
  return { user: a.user, cohort };
}

export async function GET(req: NextRequest, { params }: Ctx) {
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "Geçersiz kohort" }, { status: 400 });
  const g = await guard(req, id, ["radyolog", "yonetici"]);
  if ("error" in g) return g.error;
  const schedule = await loadCohortSchedule(id);
  return NextResponse.json({ schedule, nextDueAt: schedule ? nextDueAt(schedule) : null });
}

export async function PUT(req: NextRequest, { params }: Ctx) {
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "Geçersiz kohort" }, { status: 400 });
  const g = await guard(req, id, ["yonetici"]);
  if ("error" in g) return g.error;
  const body = await req.json().catch(() => null) as unknown;
  const saved = await saveCohortSchedule(id, body, { id: g.user.id, username: g.user.username });
  if (!saved.ok) return NextResponse.json({ error: saved.error }, { status: 400 });
  return NextResponse.json({ ok: true, schedule: saved.schedule, nextDueAt: nextDueAt(saved.schedule) });
}

export async function DELETE(req: NextRequest, { params }: Ctx) {
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "Geçersiz kohort" }, { status: 400 });
  const g = await guard(req, id, ["yonetici"]);
  if ("error" in g) return g.error;
  const cleared = await clearCohortSchedule(id, { id: g.user.id, username: g.user.username });
  if (!cleared) return NextResponse.json({ error: "Bu kohort için zamanlama kaydı yok." }, { status: 404 });
  return NextResponse.json({ ok: true, cleared: true });
}
