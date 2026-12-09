import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { scopeForUser } from "@/lib/server/tenantRepo";
import { loadCumNoteAuto, saveCumNoteAuto } from "@/lib/server/doseNoteAutoRepo";
import { CUM_NOTE_AUTO_MODES, type CumNoteAutoMode } from "@/lib/doseNoteAuto";

export const dynamic = "force-dynamic";

/**
 * Kümülatif doz notunun otomatik eklenmesi — kurum politikası (r-dose).
 *
 * GET — oturumlu herkes (rapor penceresi politikayı bilmeli).
 * PUT — yalnız radyolog/yönetici. Varsayılan **kapalı**: hekim onayı olmadan
 *       rapora metin eklenmez. `acik` iken yalnız **taslak** raporda, kayıtlı
 *       doz varsa ve raporda doz cümlesi yoksa eklenir (bkz. `doseNoteAuto`).
 */
const noStore = { "Cache-Control": "no-store" } as const;

export async function GET(req: NextRequest) {
  const a = await authorize(req);
  if ("error" in a) return a.error;
  enterTenantScope(scopeForUser(a.user)); // kurum kapsamı → bağlantı GUC'u (RLS)
  return NextResponse.json({ mode: await loadCumNoteAuto(a.user.org), modes: CUM_NOTE_AUTO_MODES }, { headers: noStore });
}

export async function PUT(req: NextRequest) {
  const a = await authorize(req, ["yonetici", "radyolog"]);
  if ("error" in a) return a.error;
  enterTenantScope(scopeForUser(a.user)); // kurum kapsamı → bağlantı GUC'u (RLS)
  const body = (await req.json().catch(() => null)) as { mode?: unknown } | null;
  const raw = String(body?.mode ?? "").trim().toLowerCase();
  if (!(CUM_NOTE_AUTO_MODES as readonly string[]).includes(raw)) {
    return NextResponse.json({ error: "Geçersiz mod (kapali | acik)", code: "mod" }, { status: 400 });
  }
  const mode = raw as CumNoteAutoMode;
  const ok = await saveCumNoteAuto({ mode, actor: { id: a.user.id, username: a.user.username, org: a.user.org }, org: a.user.org });
  if (!ok) return NextResponse.json({ error: "Politika yazılamadı" }, { status: 503, headers: noStore });
  return NextResponse.json(
    {
      mode,
      note: mode === "acik"
        ? "Taslak raporlarda, kayıtlı doz varsa ve raporda doz cümlesi yoksa cümle otomatik eklenir; hekim kaldırabilir."
        : "Otomatik ekleme kapalı: cümle yalnız «Kümülatif doz notu» düğmesiyle eklenir.",
    },
    { headers: noStore },
  );
}
