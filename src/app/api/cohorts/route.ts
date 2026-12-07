import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { audit } from "@/lib/server/audit";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { scopeForUser } from "@/lib/server/tenantRepo";
import { cohortSummary, normalizeCohortDefinition, normalizeCohortName } from "@/lib/cohort";
import { createCohort, listCohorts } from "@/lib/server/cohortRepo";

export const dynamic = "force-dynamic";
const noStore = { "Cache-Control": "no-store" } as const;

export async function GET(req: NextRequest) {
  const a = await authorize(req);
  if ("error" in a) return a.error;
  const scope = scopeForUser(a.user);
  enterTenantScope(scope);
  const items = await listCohorts(scope);
  if (!items) return NextResponse.json({ error: "Kohort deposu kullanılamıyor" }, { status: 503, headers: noStore });
  return NextResponse.json({ ok: true, items, maxRows: 5000 }, { headers: noStore });
}

export async function POST(req: NextRequest) {
  // Kohort kaydetmek araştırma/veri yönetimi işidir: teknisyen ve araştırmacı yazamaz.
  const a = await authorize(req, ["radyolog", "yonetici"]);
  if ("error" in a) return a.error;
  const b = (await req.json().catch(() => ({}))) as { name?: unknown; definition?: unknown };
  const name = normalizeCohortName(b.name);
  if (!name.ok) return NextResponse.json({ error: name.error }, { status: 400, headers: noStore });
  const def = normalizeCohortDefinition(b.definition);
  if (!def.ok) return NextResponse.json({ error: def.error }, { status: 400, headers: noStore });
  const scope = scopeForUser(a.user);
  enterTenantScope(scope);
  if (scope.mode === "yok") return NextResponse.json({ error: "Etkin kurum yok" }, { status: 403, headers: noStore });
  const org = scope.mode === "org" ? scope.org : "";
  const saved = await createCohort({ name: name.name, definition: def.definition, userId: a.user.id, userName: a.user.fullName, org });
  if (!saved) {
    return NextResponse.json({ error: "Kohort kaydedilemedi (ad bu kurumda kullanılıyor olabilir)" }, { status: 409, headers: noStore });
  }
  await audit(a.user, "cohort.create", "cohort", saved.id, { name: saved.name, definition: def.definition, summary: cohortSummary(def.definition) });
  return NextResponse.json({ ok: true, cohort: saved }, { headers: noStore });
}
