import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { scopeForUser } from "@/lib/server/tenantRepo";
import { audit } from "@/lib/server/audit";
import {
  conferenceCaseQueue,
  createConference,
  listConferences,
  openConferenceActions,
} from "@/lib/server/peerConferenceRepo";
import { CONFERENCE_PRIVACY_NOTE, conferenceSummary } from "@/lib/peerConference";

export const dynamic = "force-dynamic";

/**
 * RADPEER kalite toplantıları (d-peer kalanı).
 *
 * GET  /api/reports/peer-conferences?status=planlandi&queue=1
 *      → toplantılar (yeniden eskiye), her biri için özet; `queue=1` ise
 *        toplantıya girmemiş son ikinci okuma vakaları ve açık eylemler.
 * POST /api/reports/peer-conferences → yeni toplantı (durum `planlandi`).
 *
 * Kurum kapsamı oturumun etkin kurumundan gelir; vaka puanı istemciden
 * alınmaz (toplantıya eklenirken sunucu çözer).
 */
export async function GET(req: NextRequest) {
  const a = await authorize(req, ["radyolog", "yonetici"]);
  if ("error" in a) return a.error;
  enterTenantScope(scopeForUser(a.user)); // kurum kapsamı → bağlantı GUC'u (RLS)

  const sp = req.nextUrl.searchParams;
  const org = a.user.org ?? "";
  const rows = await listConferences({ org, status: sp.get("status") ?? undefined });
  const conferences = rows.map((c) => ({ ...c, summary: conferenceSummary(c) }));
  const withQueue = sp.get("queue") === "1";
  return NextResponse.json(
    {
      conferences,
      ...(withQueue
        ? { queue: await conferenceCaseQueue(org), actions: await openConferenceActions(org) }
        : {}),
      privacyNote: CONFERENCE_PRIVACY_NOTE,
    },
    { headers: { "cache-control": "no-store" } },
  );
}

export async function POST(req: NextRequest) {
  const a = await authorize(req, ["radyolog", "yonetici"]);
  if ("error" in a) return a.error;
  enterTenantScope(scopeForUser(a.user)); // kurum kapsamı → bağlantı GUC'u (RLS)

  const body = await req.json().catch(() => null);
  const res = await createConference(body, {
    org: a.user.org ?? "",
    createdBy: a.user.id,
    createdByName: a.user.fullName || a.user.username,
  });
  if (!res.ok) return NextResponse.json({ error: res.error }, { status: 400 });
  await audit(a.user, "peer.conference_create", "peer_conference", res.value.id, {
    title: res.value.title,
    heldAt: res.value.heldAt,
  });
  return NextResponse.json({ conference: res.value, privacyNote: CONFERENCE_PRIVACY_NOTE }, { status: 201 });
}
