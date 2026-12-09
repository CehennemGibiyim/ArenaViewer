import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { scopeForUser } from "@/lib/server/tenantRepo";
import { audit } from "@/lib/server/audit";
import { loadDrlHistory } from "@/lib/server/doseDrlRepo";
import {
  MAX_EXPORT_ROWS, drlExportFilename, drlExportSummary, drlHistoryCsv, drlHistoryJson,
} from "@/lib/doseExport";

export const dynamic = "force-dynamic";

/**
 * DRL sürüm geçmişi dışa aktarımı (r-dose).
 *
 * `GET /api/dose/drl/history/export?format=csv|json[&limit=1–50][&at=ISO][&notes=1]`
 *
 * Neden ayrı uç: panel geçmişi gösterir ama kurum kalite denetimi **dosya**
 * ister. Dosya hasta verisi taşımaz (bölge, sayı, kullanıcı adı, zaman).
 * Serbest metin gerekçeler **varsayılan olarak dışa aktarılmaz**; `notes=1`
 * ile kırpılmış olarak eklenir (operatör yazımı olabilir).
 *
 * Yetki: radyolog/yönetici (geçmiş «kim değiştirdi» bilgisi taşır).
 * Denetim: `dose.drl_export` — yalnız format, satır sayısı, kesilme ve `notes`
 * bayrağı; dosya içeriği denetime kopyalanmaz.
 */
const noStore = { "Cache-Control": "no-store" } as const;

export async function GET(req: NextRequest) {
  const a = await authorize(req, ["yonetici", "radyolog"]);
  if ("error" in a) return a.error;
  enterTenantScope(scopeForUser(a.user)); // kurum kapsamı → bağlantı GUC'u (RLS)

  const sp = req.nextUrl.searchParams;
  const format = (sp.get("format") ?? "csv").trim().toLowerCase();
  if (format !== "csv" && format !== "json") {
    return NextResponse.json({ error: "Geçersiz format (csv|json)" }, { status: 400, headers: noStore });
  }
  const rawLimit = (sp.get("limit") ?? "").trim();
  const limit = rawLimit === "" ? MAX_EXPORT_ROWS : /^\d+$/.test(rawLimit) ? Number(rawLimit) : NaN;
  if (!Number.isFinite(limit) || limit < 1 || limit > MAX_EXPORT_ROWS) {
    return NextResponse.json({ error: `Geçersiz limit (1–${MAX_EXPORT_ROWS} arası tam sayı)` }, { status: 400, headers: noStore });
  }
  const at = (sp.get("at") ?? "").trim();
  if (at && !Number.isFinite(Date.parse(at))) {
    return NextResponse.json({ error: "Geçersiz tarih (ISO 8601 bekleniyor)" }, { status: 400, headers: noStore });
  }
  const includeNotes = sp.get("notes") === "1";

  // Kesilmeyi **sessiz** yapmamak için bir fazla satır istenir (yükleyici en çok
  // 50 verir; limit 50 iken fazlası zaten görülemez ve bu belgede yazılıdır).
  const fetchLimit = Math.min(limit + 1, MAX_EXPORT_ROWS);
  const hist = await loadDrlHistory({ org: a.user.org, limit: fetchLimit, ...(at ? { at } : {}) });
  const more = hist.rows.length > limit;
  const rows = more ? hist.rows.slice(0, limit) : hist.rows;
  if (!hist.ready) {
    return NextResponse.json(
      { error: "DRL geçmişi deposu hazır değil (şema kurulmamış ya da veritabanı erişilemiyor)" },
      { status: 503, headers: noStore },
    );
  }

  const summary = drlExportSummary(rows);
  await audit(a.user, "dose.drl_export", "dose_drl_history", a.user.org ?? "genel", {
    format,
    rows: rows.length,
    truncated: more,
    limit,
    notes: includeNotes,
    skipped: hist.skipped,
  });

  const filename = drlExportFilename(format);
  const disposition = `attachment; filename="${filename}"`;

  if (format === "json") {
    const { json, rows: written } = drlHistoryJson(rows, { includeNotes, truncated: more }, {
      kind: "drl-history",
      scope: a.user.org ? "kurum" : "genel",
      generatedAt: new Date().toISOString(),
      summary,
      notesIncluded: includeNotes,
      note: "DRL sürüm geçmişi; hasta verisi yoktur. Gerekçe metinleri yalnız notes=1 ile ve kırpılmış olarak eklenir.",
    });
    return new NextResponse(json, {
      headers: {
        ...noStore,
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": disposition,
        "X-Export-Rows": String(written),
        "X-Export-Truncated": more ? "1" : "0",
      },
    });
  }

  const { csv } = drlHistoryCsv(rows, { includeNotes });
  return new NextResponse(csv, {
    headers: {
      ...noStore,
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": disposition,
      "X-Export-Rows": String(rows.length),
      "X-Export-Truncated": more ? "1" : "0",
    },
  });
}
