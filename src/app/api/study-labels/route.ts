import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { scopeForUser } from "@/lib/server/tenantRepo";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { labelCounts } from "@/lib/server/studyLabelRepo";
import { vocabularyForOrg } from "@/lib/server/studyLabelVocabularyRepo";
import { offeredLabels } from "@/lib/studyLabels";

export const dynamic = "force-dynamic";

/**
 * Etiket sözlüğü + sayaçlar (h-label kalanı).
 *
 * `GET /api/study-labels` → yerleşik **ve kuruma özel** etiketler (emekliler
 * `retired:true` ile gelir), yeni işaretlemede önerilenler (`offered`) ve etkin
 * etiket başına **çalışma sayısı** (iş listesi rozetleri).
 *
 * Sayaçlar kurum kapsamlıdır (oturumun etkin kurumu); etiket kimliği dışında
 * hasta/çalışma bilgisi dönmez.
 */
export async function GET(req: NextRequest) {
  const a = await authorize(req);
  if ("error" in a) return a.error;

  const scope = scopeForUser(a.user);
  enterTenantScope(scope); // istek boyunca kapsam bağlantıya bildirilir (RLS hazırlığı)
  // İzolasyon açık ama etkin kurum yoksa hiçbir satır görünmez (sayaç da dönmez).
  if (scope.mode === "yok") {
    return NextResponse.json(
      { ok: true, vocabulary: [], offered: [], badges: [], total: 0, note: "Etkin kurum yok; etiket görünümü boş." },
      { headers: { "cache-control": "no-store" } },
    );
  }
  const org = scope.mode === "org" ? scope.org : "";
  const [vocabulary, counts] = await Promise.all([vocabularyForOrg(org), labelCounts(org)]);
  const badges = vocabulary.map((d) => ({ id: d.id, label: d.label, tone: d.tone, custom: d.custom, retired: d.retired, count: counts.get(d.id) ?? 0 }));

  return NextResponse.json(
    {
      ok: true,
      vocabulary,
      offered: offeredLabels(vocabulary),
      badges,
      total: [...counts.values()].reduce((s, n) => s + n, 0),
      note: "Etiketler iş akışı işaretidir; serbest metin/not yoktur. Kurum etiketleri Yönetim → İş akışı'ndan tanımlanır.",
    },
    { headers: { "cache-control": "no-store" } },
  );
}
