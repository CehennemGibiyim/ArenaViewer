import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { scopeForUser } from "@/lib/server/tenantRepo";
import { audit } from "@/lib/server/audit";
import {
  addConferenceCase,
  getConference,
  patchConference,
  removeConferenceCase,
  transitionConference,
} from "@/lib/server/peerConferenceRepo";
import { CONFERENCE_PRIVACY_NOTE, conferenceSummary, conferenceTitleLine } from "@/lib/peerConference";

export const dynamic = "force-dynamic";

const NO_STORE = { headers: { "cache-control": "no-store" } };

const paramId = (raw: string): number | null => {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
};

/**
 * Tek toplantı (d-peer kalanı).
 *
 * GET    → toplantı + özet
 * PATCH  → `{ status, cancelReason }` durum geçişi ve/veya başlık/tutanak
 *          güncellemesi (başlık yalnız planlanmış, tutanak iptal dışında)
 * POST   → gündeme vaka ekle (`{ reportId, decision, owner, dueDate, note }`)
 * DELETE → gündemden vaka çıkar (`?reportId=…`, yalnız planlanmış)
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const a = await authorize(req, ["radyolog", "yonetici"]);
  if ("error" in a) return a.error;
  enterTenantScope(scopeForUser(a.user)); // kurum kapsamı → bağlantı GUC'u (RLS)
  const { id: raw } = await ctx.params;
  const id = paramId(raw);
  if (!id) return NextResponse.json({ error: "Geçersiz toplantı numarası" }, { status: 400 });

  const conf = await getConference(id, a.user.org ?? "");
  if (!conf) return NextResponse.json({ error: "Toplantı bulunamadı" }, { status: 404 });
  return NextResponse.json(
    { conference: conf, summary: conferenceSummary(conf), titleLine: conferenceTitleLine(conf), privacyNote: CONFERENCE_PRIVACY_NOTE },
    NO_STORE,
  );
}

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const a = await authorize(req, ["radyolog", "yonetici"]);
  if ("error" in a) return a.error;
  enterTenantScope(scopeForUser(a.user)); // kurum kapsamı → bağlantı GUC'u (RLS)
  const { id: raw } = await ctx.params;
  const id = paramId(raw);
  if (!id) return NextResponse.json({ error: "Geçersiz toplantı numarası" }, { status: 400 });

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: "Geçersiz istek gövdesi" }, { status: 400 });

  const org = a.user.org ?? "";
  let current = await getConference(id, org);
  if (!current) return NextResponse.json({ error: "Toplantı bulunamadı" }, { status: 404 });

  const fields = ["title", "heldAt", "chair", "participants", "minutes"] as const;
  if (fields.some((k) => k in body)) {
    const res = await patchConference(id, org, body);
    if (!res.ok) return NextResponse.json({ error: res.error }, { status: 400 });
    current = res.value;
    await audit(a.user, "peer.conference_update", "peer_conference", id, {
      fields: fields.filter((k) => k in body),
    });
  }

  if ("status" in body) {
    const before = current.status;
    const res = await transitionConference(id, org, body.status, body.cancelReason);
    if (!res.ok) return NextResponse.json({ error: res.error }, { status: 400 });
    current = res.value;
    if (before !== current.status) {
      await audit(a.user, "peer.conference_status", "peer_conference", id, {
        from: before,
        to: current.status,
        cases: current.cases.length,
        ...(current.cancelReason ? { cancelReason: current.cancelReason } : {}),
      });
    }
  }

  return NextResponse.json(
    { conference: current, summary: conferenceSummary(current), privacyNote: CONFERENCE_PRIVACY_NOTE },
    NO_STORE,
  );
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const a = await authorize(req, ["radyolog", "yonetici"]);
  if ("error" in a) return a.error;
  enterTenantScope(scopeForUser(a.user)); // kurum kapsamı → bağlantı GUC'u (RLS)
  const { id: raw } = await ctx.params;
  const id = paramId(raw);
  if (!id) return NextResponse.json({ error: "Geçersiz toplantı numarası" }, { status: 400 });

  const body = await req.json().catch(() => null);
  const res = await addConferenceCase(id, a.user.org ?? "", body);
  if (!res.ok) return NextResponse.json({ error: res.error }, { status: 400 });
  const added = res.value.cases[res.value.cases.length - 1];
  // Denetim kaydına vaka **notu** yazılmaz (hasta bilgisi içerebilir).
  await audit(a.user, "peer.conference_case_add", "peer_conference", id, {
    reportId: added?.reportId ?? 0,
    decision: added?.decision ?? "",
    score: added?.score ?? null,
  });
  return NextResponse.json({ conference: res.value, summary: conferenceSummary(res.value) }, { status: 201 });
}

export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const a = await authorize(req, ["radyolog", "yonetici"]);
  if ("error" in a) return a.error;
  enterTenantScope(scopeForUser(a.user)); // kurum kapsamı → bağlantı GUC'u (RLS)
  const { id: raw } = await ctx.params;
  const id = paramId(raw);
  if (!id) return NextResponse.json({ error: "Geçersiz toplantı numarası" }, { status: 400 });

  const reportId = paramId(req.nextUrl.searchParams.get("reportId") ?? "");
  if (!reportId) return NextResponse.json({ error: "`reportId` gerekli" }, { status: 400 });

  const res = await removeConferenceCase(id, a.user.org ?? "", reportId);
  if (!res.ok) return NextResponse.json({ error: res.error }, { status: 400 });
  await audit(a.user, "peer.conference_case_remove", "peer_conference", id, { reportId });
  return NextResponse.json({ conference: res.value, summary: conferenceSummary(res.value) });
}
