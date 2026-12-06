import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { loadTriagePolicy, saveTriagePolicy } from "@/lib/server/triagePolicyRepo";
import { DEFAULT_TRIAGE_POLICY, TRIAGE_MIN_GAP, parseTriagePolicy, triagePolicyNote } from "@/lib/triagePolicy";

export const dynamic = "force-dynamic";

/** Eşikleri değiştirebilen roller (klinik politika kararı). */
const EDIT_ROLES = ["yonetici", "radyolog"] as const;

/**
 * Kurum triyaj eşikleri.
 *
 * GET — oturumlu herkes: kuyruk ekranı gruplamayı sunucunun politikasıyla
 *       yapmalı (istemcide sabit eşik kalmaz).
 * PUT — radyolog/yönetici; `{kritik, yuksek}` (0–1, kritik > yuksek,
 *       arada en az `TRIAGE_MIN_GAP`). Denetim `ai.triage_policy`.
 *
 * Dürüstlük: eşikler klinik önceliklendirme değildir; kayıt bozuksa sunucu
 * varsayılana düşer ve bunu `source: "varsayilan"` + `invalid` ile söyler.
 */
export async function GET(req: NextRequest) {
  const a = await authorize(req);
  if ("error" in a) return a.error;
  const loaded = await loadTriagePolicy(a.user.org);
  return NextResponse.json(
    {
      ...loaded,
      defaults: DEFAULT_TRIAGE_POLICY,
      minGap: TRIAGE_MIN_GAP,
      canEdit: (EDIT_ROLES as readonly string[]).includes(a.user.role),
      note: triagePolicyNote(loaded.policy, loaded.source),
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function PUT(req: NextRequest) {
  const a = await authorize(req, ["yonetici", "radyolog"]);
  if ("error" in a) return a.error;
  const body = (await req.json().catch(() => null)) as unknown;
  const parsed = parseTriagePolicy(body);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const ok = await saveTriagePolicy({
    policy: parsed.policy,
    actor: { id: a.user.id, username: a.user.username, org: a.user.org },
    org: a.user.org,
  });
  if (!ok) return NextResponse.json({ error: "Triyaj politikası yazılamadı" }, { status: 503 });
  return NextResponse.json(
    {
      policy: parsed.policy,
      source: "kurum",
      canEdit: true,
      note: triagePolicyNote(parsed.policy, "kurum"),
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}
