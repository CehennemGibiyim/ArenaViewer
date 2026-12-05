import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { DRL_EDIT_ROLES, loadDrl, saveDrl } from "@/lib/server/doseDrlRepo";
import { parseDrlPayload } from "@/lib/doseDrl";

export const dynamic = "force-dynamic";

/**
 * Kurumsal DRL seti (tanısal referans düzeyi).
 *
 * GET  — oturumlu herkes okur (doz karşılaştırması klinik okuma akışının parçası).
 * PUT  — yalnız radyolog/yönetici; değerler denetlenir ve `dose.drl_save`
 *        kaydına **yalnız sayısal** değişiklikler yazılır (hasta verisi yok).
 *
 * Kurum kapsamı oturumun etkin üyeliğinden gelir (`user.org`); kurum yoksa
 * genel anahtar kullanılır. Sunucu değeri tarayıcıdaki kişisel değerden
 * **önceliklidir** — panelin `resolveDrl` sırası budur.
 */
export async function GET(req: NextRequest) {
  const a = await authorize(req);
  if ("error" in a) return a.error;
  const drl = await loadDrl(a.user.org);
  return NextResponse.json(
    {
      ...drl,
      canEdit: (DRL_EDIT_ROLES as readonly string[]).includes(a.user.role),
      note: drl.scope === "yok" ? "Kurum DRL'si tanımlı değil; panel örnek/yerel değerleri kullanır." : undefined,
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function PUT(req: NextRequest) {
  // Rol listesi **birebir** yazılır: RBAC testi uç dosyalarındaki `authorize(req, ...)`
  // çağrılarını tarar; yayılmış sabit liste "boş rol listesi" gibi görünür.
  const a = await authorize(req, ["yonetici", "radyolog"]);
  if ("error" in a) return a.error;
  const body = (await req.json().catch(() => null)) as unknown;
  if (!body) return NextResponse.json({ error: "Gövde okunamadı (JSON bekleniyor)" }, { status: 400 });
  const parsed = parseDrlPayload(body);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });

  const saved = await saveDrl({ entries: parsed.entries, actor: { id: a.user.id, username: a.user.username, org: a.user.org } });
  return NextResponse.json({ ...saved, canEdit: true }, { headers: { "Cache-Control": "no-store" } });
}
