import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { scopeForUser } from "@/lib/server/tenantRepo";
import { audit } from "@/lib/server/audit";
import { getConference } from "@/lib/server/peerConferenceRepo";
import { conferenceMinutesText, CONFERENCE_PRIVACY_NOTE } from "@/lib/peerConference";

export const dynamic = "force-dynamic";

/**
 * Toplantı tutanağı metni (d-peer kalanı) — panoya/dışa aktarıma.
 *
 * Metin **rapor numarası, hasta kimliği ve vaka notu içermez**: gündem sıra
 * numarası, RADPEER puanı, uyuşmazlık türü, karar, sorumlu ve termin yazılır.
 * Kurumun kendi tutanak notu açık bir «kurum notu» başlığı altında eklenir;
 * yanıtta paylaşım uyarısı birlikte döner (istemci göstermekle yükümlü).
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const a = await authorize(req, ["radyolog", "yonetici"]);
  if ("error" in a) return a.error;
  enterTenantScope(scopeForUser(a.user)); // kurum kapsamı → bağlantı GUC'u (RLS)
  const { id: raw } = await ctx.params;
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ error: "Geçersiz toplantı numarası" }, { status: 400 });
  }

  const conf = await getConference(id, a.user.org ?? "");
  if (!conf) return NextResponse.json({ error: "Toplantı bulunamadı" }, { status: 404 });

  const text = conferenceMinutesText(conf);
  await audit(a.user, "peer.conference_minutes_read", "peer_conference", id, {
    cases: conf.cases.length,
    // Tutanak metni denetime yazılmaz (hasta bilgisi içerebilir).
    hasOrgNote: conf.minutes.trim().length > 0,
  });

  return NextResponse.json(
    {
      text,
      titleLine: `${conf.heldAt} · ${conf.title}`,
      privacyNote: CONFERENCE_PRIVACY_NOTE,
      cases: conf.cases.length,
    },
    { headers: { "cache-control": "no-store" } },
  );
}
