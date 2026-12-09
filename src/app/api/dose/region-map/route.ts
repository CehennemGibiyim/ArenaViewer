import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { scopeForUser } from "@/lib/server/tenantRepo";
import { loadRegionMap, saveRegionMap, REGION_MAP_EDIT_ROLES } from "@/lib/server/regionMapRepo";
import { parseRegionMapPayload } from "@/lib/regionMap";

export const dynamic = "force-dynamic";

/**
 * Kurum bölge eşlemesi: gövde bölümü/protokol metni → DRL bölgesi.
 *
 * GET — oturumlu herkes okur (kalite panosu ve panel aynı eşlemeyi kullanır).
 * PUT — yalnız radyolog/yönetici. Kaydetme denetime `dose.region_map_save`
 *       olarak yalnız **eklenen/çıkarılan metin** farkıyla yazılır (hasta verisi yok).
 *
 * Doğrulama `parseRegionMapPayload`: bilinmeyen bölge, çift metin, çok uzun/
 * çok kısa metin ve 50'den fazla kayıt reddedilir — sessiz yutma yok.
 */
export async function GET(req: NextRequest) {
  const a = await authorize(req);
  if ("error" in a) return a.error;
  enterTenantScope(scopeForUser(a.user)); // kurum kapsamı → bağlantı GUC'u (RLS)
  const map = await loadRegionMap(a.user.org);
  return NextResponse.json(
    {
      ...map,
      canEdit: (REGION_MAP_EDIT_ROLES as readonly string[]).includes(a.user.role),
      note: map.broken
        ? "Kayıtlı eşleme okunamadı (bozuk JSON); sözlük kullanılıyor. Yeniden kaydedin."
        : map.scope === "yok"
          ? "Kurum eşlemesi tanımlı değil; sözlük anahtarları kullanılıyor."
          : undefined,
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function PUT(req: NextRequest) {
  // Rol listesi **birebir** yazılır (RBAC testi uç dosyalarını tarar).
  const a = await authorize(req, ["yonetici", "radyolog"]);
  if ("error" in a) return a.error;
  enterTenantScope(scopeForUser(a.user)); // kurum kapsamı → bağlantı GUC'u (RLS)
  const body = (await req.json().catch(() => null)) as unknown;
  if (!body) return NextResponse.json({ error: "Gövde okunamadı (JSON bekleniyor)" }, { status: 400 });
  const parsed = parseRegionMapPayload(body);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });

  const before = await loadRegionMap(a.user.org);
  const saved = await saveRegionMap({
    entries: parsed.entries,
    previous: before.entries,
    actor: { id: a.user.id, username: a.user.username },
    org: a.user.org,
  });
  if (!saved) return NextResponse.json({ error: "Eşleme kaydedilemedi (ayar deposu yazılamıyor)" }, { status: 503 });

  return NextResponse.json(
    { ...saved, scope: before.scope === "genel" && a.user.org ? "kurum" : before.scope, canEdit: true },
    { headers: { "Cache-Control": "no-store" } }
  );
}
