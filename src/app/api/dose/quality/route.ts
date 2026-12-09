import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { scopeForUser } from "@/lib/server/tenantRepo";
import { loadDoseQuality } from "@/lib/server/doseQualityRepo";
import { parseQualityDays } from "@/lib/doseQuality";

export const dynamic = "force-dynamic";

/**
 * Kurum doz kalitesi (DRL aşım panosu).
 *
 * GET /api/dose/quality?days=90 → pencere içindeki kayıtlı çalışmaların bölge
 * bazlı DRL aşım oranları, medyan/en yüksek DLP, eşlenemeyen kayıt sayıları.
 *
 * Neden oturumlu herkese açık: yalnız **toplam sayaç** döner — hasta kimliği,
 * çalışma UID'si, cihaz/teknisyen adı yok. Kalite oranı bölümün ortak metriği.
 * `days` geçersizse 400 (sessizce varsayılana düşüp yanlış pencere göstermez).
 */
export async function GET(req: NextRequest) {
  const a = await authorize(req);
  if ("error" in a) return a.error;
  enterTenantScope(scopeForUser(a.user)); // kurum kapsamı → bağlantı GUC'u (RLS)

  const days = parseQualityDays(req.nextUrl.searchParams.get("days"));
  if (days === null) {
    return NextResponse.json({ error: "Geçersiz gün sayısı (7–730 arası tam sayı)" }, { status: 400 });
  }

  const quality = await loadDoseQuality({ org: a.user.org, days });
  if (!quality) {
    return NextResponse.json(
      { error: "Doz kaydı deposu hazır değil (şema kurulmamış ya da veritabanı erişilemiyor)" },
      { status: 503 }
    );
  }

  return NextResponse.json({ ...quality, days, generatedAt: new Date().toISOString() }, {
    headers: { "Cache-Control": "no-store" },
  });
}
