import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { audit } from "@/lib/server/audit";
import { purgeReport } from "@/lib/server/auditPurge";

export const dynamic = "force-dynamic";

/**
 * Saklama politikasının silme **planı** (g-audit-export).
 *
 * Bu uç hiçbir şey silmez, hiçbir DDL çalıştırmaz. Yalnız:
 *  - arşiv deposunu doğrular,
 *  - ay bazında canlı satır sayısını okur,
 *  - silinebilir/kilitli ayları ve **imzalı** DBA betiğini döner.
 *
 * Neden `POST /purge` yok: `DELETE` çalıştırmak denetim tablosunun değiştirilemezlik
 * tetikleyicisine takılır, partisyon `DROP` ise geri alınamaz ve kurumun bakım
 * penceresinde DBA tarafından yapılır. "Sil" düğmesi koyup arkasında kırılan bir
 * `DELETE` bırakmak, kullanıcıya yanlış güven verirdi.
 */
export async function GET(req: NextRequest) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;
  const report = await purgeReport();
  // Denetim: yalnız kapsam/sayı — arşiv içeriği veya hasta verisi yazılmaz.
  await audit(a.user, "audit.purge_plan", "audit", 0, {
    enabled: report.plan.enabled,
    months: report.plan.months.length,
    droppable: report.plan.months.filter((m) => m.state === "silinebilir").length,
    signed: !!report.signature,
    archiveOk: report.archive.ok,
  });
  return NextResponse.json(report);
}
