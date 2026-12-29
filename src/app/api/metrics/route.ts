import { NextRequest, NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { prometheusText, type MetricSeries } from "@/lib/server/metrics";
import { foldTenantCounts, metricsRegistry, tenantBreakdownFromEnv } from "@/lib/metricsRegistry";
import { APP_VERSION } from "@/lib/version";
import { withTenantScope } from "@/lib/server/tenantContext";

export const dynamic = "force-dynamic";

/**
 * Prometheus uyumlu toplu sayımlar.
 *
 * Kimlik doğrulaması yoktur (yalnız agrega sayımlar içerir). `METRICS_TOKEN`
 * tanımlıysa `Authorization: Bearer <token>` zorunludur — kurumsal dağıtımda
 * bu değişkeni tanımlayın ve metrik uç noktasını ağ güvenlik duvarıyla sınırlayın.
 *
 * İş sayımları varsayılan olarak tüm kurumları kapsar. Kiracı kırılımı
 * opt-in'dir: `METRICS_TENANT_BREAKDOWN=1` ise çalışma/rapor sayımlarına
 * `tenant` etiketi eklenir (bildirimde kurum, bağlı raporun kurumundan
 * türetilir; raporu olmayan bildirim `-` atanmamış kovadadır). En büyük 50
 * kurum ayrı seri açar, gerisi `__other__` kovasına katlanır.
 */
export async function GET(req: NextRequest) {
  const token = process.env.METRICS_TOKEN;
  if (token && req.headers.get("authorization") !== `Bearer ${token}`) {
    return new NextResponse("unauthorized", { status: 401 });
  }
  const tenantBreakdown = tenantBreakdownFromEnv(process.env).enabled;

  let dbUp = 0;
  try {
    await db.execute(sql`select 1`);
    dbUp = 1;
  } catch {
    dbUp = 0;
  }

  const series: MetricSeries[] = [
    { name: "atik_db_up", help: "Veritabanı bağlantısı 1/0", type: "gauge", points: [{ labels: {}, value: dbUp }] },
    { name: "atik_build_info", help: "Derleme bilgisi (sürüm etiketli)", type: "gauge", points: [{ labels: { version: APP_VERSION }, value: 1 }] },
  ];

  // Sistem metriği: kurum tablolarına **bilerek** global kapsamda dokunur
  // (izolasyon açıkken "kapsamsız" sayılmasın; mutabakat gerektirir: sayımlar
  // tüm kurumları kapsar, panel bunu bilir).
  try {
    const studies = await withTenantScope({ mode: "tum" }, () =>
      tenantBreakdown
        ? db.execute(sql`select work_status as label, org as tenant, count(*)::int as v from studies group by org, work_status`)
        : db.execute(sql`select work_status as label, count(*)::int as v from studies group by work_status`));
    const srows = studies.rows as Array<{ label: string | null; tenant?: string | null; v: number }>;
    series.push({
      name: "atik_studies_total",
      help: "Çalışma sayısı (iş durumu; METRICS_TENANT_BREAKDOWN=1 ise kurum etiketli)",
      type: "gauge",
      points: tenantBreakdown
        ? foldTenantCounts(srows.map((r) => ({ tenant: r.tenant ?? "", labels: { work_status: r.label ?? "bilinmiyor" }, value: Number(r.v) })))
        : srows.map((r) => ({ labels: { work_status: r.label ?? "bilinmiyor" }, value: Number(r.v) })),
    });
  } catch { /* tablolar henüz yok */ }

  try {
    const reports = await withTenantScope({ mode: "tum" }, () =>
      tenantBreakdown
        ? db.execute(sql`select status as label, org as tenant, count(*)::int as v from reports group by org, status`)
        : db.execute(sql`select status as label, count(*)::int as v from reports group by status`));
    const rrows = reports.rows as Array<{ label: string | null; tenant?: string | null; v: number }>;
    series.push({
      name: "atik_reports_total",
      help: "Rapor sayısı (durum; METRICS_TENANT_BREAKDOWN=1 ise kurum etiketli)",
      type: "gauge",
      points: tenantBreakdown
        ? foldTenantCounts(rrows.map((r) => ({ tenant: r.tenant ?? "", labels: { status: r.label ?? "bilinmiyor" }, value: Number(r.v) })))
        : rrows.map((r) => ({ labels: { status: r.label ?? "bilinmiyor" }, value: Number(r.v) })),
    });
  } catch { /* yok */ }

  try {
    // Bildirim tablosunda kurum sütunu yok: kırılım açıkken kurum, bağlı
    // raporun `org` alanından türetilir (raporu olmayan bildirim `-` kovası).
    const notes = tenantBreakdown
      ? await withTenantScope({ mode: "tum" }, () =>
          db.execute(sql`select coalesce(n.kind,'finding') as kind, n.status as label, coalesce(r.org,'') as tenant, count(*)::int as v from notifications n left join reports r on r.id = n.report_id group by n.kind, n.status, r.org`))
      : await db.execute(
          sql`select coalesce(kind,'finding') as kind, status as label, count(*)::int as v from notifications group by kind, status`,
        );
    const nrows = notes.rows as Array<{ kind: string; label: string | null; tenant?: string | null; v: number }>;
    series.push({
      name: "atik_notifications_total",
      help: "Bildirim/takip görevi sayısı (METRICS_TENANT_BREAKDOWN=1 ise kurum etiketli)",
      type: "gauge",
      points: tenantBreakdown
        ? foldTenantCounts(nrows.map((r) => ({ tenant: r.tenant ?? "", labels: { kind: r.kind, status: r.label ?? "acik" }, value: Number(r.v) })))
        : nrows.map((r) => ({
            labels: { kind: r.kind, status: r.label ?? "acik" },
            value: Number(r.v),
          })),
    });
  } catch { /* yok */ }

  try {
    const audit = await db.execute(sql`select count(*)::int as v from audit_logs`);
    const v = Number((audit.rows[0] as { v: number }).v);
    series.push({ name: "atik_audit_events_total", help: "Denetim kaydı sayısı", type: "counter", points: [{ labels: {}, value: v }] });
  } catch { /* yok */ }

  // Süreç içi sayaçlar/histogramlar: rate() ile gerçek hız verir; DB kapalıyken
  // de kazınabilir. Kiracı/rota etiketleri normalize edilir (sınırlı kardinalite).
  series.push(...metricsRegistry().snapshot());

  return new NextResponse(prometheusText(series), {
    headers: { "Content-Type": "text/plain; version=0.0.4; charset=utf-8", "Cache-Control": "no-store" },
  });
}
