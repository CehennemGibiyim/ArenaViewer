import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { scopeForUser } from "@/lib/server/tenantRepo";
import { getCohort, getCohortExport, listCohortExports, readCohortExportBytes } from "@/lib/server/cohortRepo";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

const EXPORT_MIME: Record<string, string> = {
  csv: "text/csv; charset=utf-8",
  json: "application/json; charset=utf-8",
};

async function guard(req: NextRequest, id: number) {
  const a = await authorize(req, ["radyolog", "yonetici"]);
  if ("error" in a) return { error: a.error };
  const scope = scopeForUser(a.user);
  enterTenantScope(scope);
  const cohort = await getCohort(id, scope);
  if (!cohort) return { error: NextResponse.json({ error: "Kohort bulunamadı" }, { status: 404 }) };
  return { user: a.user };
}

/**
 * Zamanlanmış dışa aktarım kayıtları (h-cohort): GET listeler (meta, içerik
 * yok), `?download=<exportId>` denetimli + şifre çözer + kartal gibi isimli
 * dosyayı döner. Kaydın kohortu çağrıcının kapsamıyla görünür değilse 404.
 */
export async function GET(req: NextRequest, { params }: Ctx) {
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "Geçersiz kohort" }, { status: 400 });
  const g = await guard(req, id);
  if ("error" in g) return g.error;
  const download = new URL(req.url).searchParams.get("download");
  if (!download) {
    const rows = await listCohortExports(id);
    return NextResponse.json({
      exports: rows.map((r) => ({
        id: r.id, format: r.format, fileName: r.fileName, size: r.size, sha256: r.sha256,
        rowCount: r.rowCount, truncated: r.truncated,
        createdAt: r.createdAt instanceof Date ? r.createdAt.toISOString() : String(r.createdAt),
      })),
    });
  }
  const exportId = Number(download);
  if (!Number.isInteger(exportId) || exportId <= 0) {
    return NextResponse.json({ error: "Geçersiz kayıt" }, { status: 400 });
  }
  const row = await getCohortExport(exportId);
  if (!row || row.cohortId !== id) return NextResponse.json({ error: "Dışa aktarım kaydı bulunamadı" }, { status: 404 });
  const bytes = await readCohortExportBytes(row);
  if (!bytes) return NextResponse.json({ error: "İçerik depoda bulunamadı" }, { status: 404 });
  return new NextResponse(new Uint8Array(bytes), {
    status: 200,
    headers: {
      "Content-Type": EXPORT_MIME[row.format] ?? "application/octet-stream",
      "Content-Disposition": `attachment; filename="${row.fileName}"`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
    },
  });
}
