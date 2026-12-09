import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { scopeForUser } from "@/lib/server/tenantRepo";
import { loadRevokeMode, saveRevokeMode } from "@/lib/server/doseDrlRepo";
import { DRL_REVOKE_LABEL, DRL_REVOKE_MODES, parseRevokeMode } from "@/lib/doseDrl";

export const dynamic = "force-dynamic";

/**
 * Kurum DRL **geri alma** politikası.
 *
 * GET — oturumlu herkes (panel kuralı göstermeli).
 * PUT — yalnız radyolog/yönetici.
 *
 * - `izin` (varsayılan): gerekçeli geri alma serbesttir; onay hatasını
 *   düzeltmek yeni bir onay değildir, iz bırakır.
 * - `ayri_kisi`: **onayı veren kişi kendi onayını geri alamaz** — ikinci bir
 *   radyolog/yönetici gerekir. Tek kişilik kurulumda geri alma kilitlenir;
 *   yanıt bunu açıkça söyler (sessiz kilit yok).
 *
 * Değişiklik `dose.drl_revoke_mode` denetimine yazılır. Geri alma **yazımı**
 * ayarı okuyamazsa kural kısıtlayıcı yönde uygulanır (bkz. `revokeDrlHistory`).
 */
export async function GET(req: NextRequest) {
  const a = await authorize(req);
  if ("error" in a) return a.error;
  enterTenantScope(scopeForUser(a.user)); // kurum kapsamı → bağlantı GUC'u (RLS)
  const mode = await loadRevokeMode(a.user.org);
  return NextResponse.json(
    { mode, label: DRL_REVOKE_LABEL[mode], modes: DRL_REVOKE_MODES, labels: DRL_REVOKE_LABEL },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function PUT(req: NextRequest) {
  const a = await authorize(req, ["yonetici", "radyolog"]);
  if ("error" in a) return a.error;
  enterTenantScope(scopeForUser(a.user)); // kurum kapsamı → bağlantı GUC'u (RLS)
  const body = (await req.json().catch(() => null)) as { mode?: unknown } | null;
  const mode = parseRevokeMode(body?.mode);
  if (!mode) {
    return NextResponse.json({ error: "Geçersiz mod (izin | ayri_kisi)" }, { status: 400 });
  }
  const ok = await saveRevokeMode({
    mode,
    actor: { id: a.user.id, username: a.user.username, org: a.user.org },
    org: a.user.org,
  });
  if (!ok) return NextResponse.json({ error: "Geri alma politikası yazılamadı" }, { status: 503 });
  return NextResponse.json(
    {
      mode,
      label: DRL_REVOKE_LABEL[mode],
      note: mode === "ayri_kisi"
        ? "Onayı veren kişi artık kendi onayını geri alamaz; geri alma için ikinci bir radyolog/yönetici gerekir. Tek kişilik kurulumda geri alma kilitlenir."
        : "Gerekçeli geri alma serbest: onayı veren dahil her radyolog/yönetici geri alabilir; iz (kim/ne zaman/neden) tutulmaya devam eder.",
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
