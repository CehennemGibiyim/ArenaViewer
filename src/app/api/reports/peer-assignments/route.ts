import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { assignableRadiologists, listAssignments } from "@/lib/server/peerAssignRepo";
import { peerAssignSummary } from "@/lib/peerAssign";

export const dynamic = "force-dynamic";

/**
 * İkinci okuma atamaları.
 *
 * `?scope=mine` (varsayılan) → yalnız kendi kuyruğum; `?scope=all` → yönetici
 * tümünü görür. `?radiologists=1` atama yapılabilir hekim listesini de verir
 * (parola/2FA alanı dönmez).
 */
export async function GET(req: NextRequest) {
  const a = await authorize(req, ["radyolog", "yonetici"]);
  if ("error" in a) return a.error;

  const sp = req.nextUrl.searchParams;
  const wantsAll = sp.get("scope") === "all";
  if (wantsAll && a.user.role !== "yonetici") {
    return NextResponse.json({ error: "Tüm atamaları yalnız yönetici görür" }, { status: 403 });
  }

  const rows = await listAssignments(wantsAll ? {} : { assignedTo: a.user.id });
  const summary = peerAssignSummary(rows);
  const radiologists = sp.get("radiologists") === "1" ? await assignableRadiologists() : undefined;
  return NextResponse.json(
    { assignments: rows, summary, ...(radiologists ? { radiologists } : {}) },
    { headers: { "cache-control": "no-store" } }
  );
}
