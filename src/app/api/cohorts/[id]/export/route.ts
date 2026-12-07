import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { audit } from "@/lib/server/audit";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { scopeForUser } from "@/lib/server/tenantRepo";
import { MANIFEST_HEADER, manifestCsvRow } from "@/lib/cohort";
import { getCohort, queryCohort } from "@/lib/server/cohortRepo";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

/**
 * Kohort manifesti dışa aktarımı (**de-identified**).
 *
 * CSV/JSON akışlı yazılır; hasta adı/numarası yoktur. UID PACS'te yeniden
 * kimliklendirilebilir olduğundan uç yalnız radyolog/yöneticide, kurum kapsamlı
 * ve denetim kayıtlıdır. Sınır aşılırsa `x-cohort-truncated: 1` başlığı yazılır.
 */
export async function GET(req: NextRequest, { params }: Ctx) {
  const a = await authorize(req, ["radyolog", "yonetici"]);
  if ("error" in a) return a.error;
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "Geçersiz kohort" }, { status: 400 });
  const format = req.nextUrl.searchParams.get("format") === "json" ? "json" : "csv";
  const scope = scopeForUser(a.user);
  enterTenantScope(scope);
  const cohort = await getCohort(id, scope);
  if (!cohort) return NextResponse.json({ error: "Kohort bulunamadı" }, { status: 404 });
  const r = await queryCohort(cohort.definition, scope);

  await audit(a.user, "cohort.export", "cohort", id, {
    name: cohort.name, format, count: r.count, truncated: r.truncated,
  });

  const enc = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      if (format === "csv") {
        controller.enqueue(enc.encode("\uFEFF" + MANIFEST_HEADER.join(",") + "\r\n"));
        for (let i = 0; i < r.rows.length; i += 100) {
          controller.enqueue(enc.encode(r.rows.slice(i, i + 100).map(manifestCsvRow).join("\r\n") + "\r\n"));
        }
      } else {
        const head = JSON.stringify({ cohort: { id: cohort.id, name: cohort.name }, count: r.count, truncated: r.truncated });
        controller.enqueue(enc.encode(head.slice(0, -1) + ',"rows":[')); // baştaki `}` → `,"rows":[`
        for (let i = 0; i < r.rows.length; i += 100) {
          const chunk = r.rows.slice(i, i + 100).map((x) => JSON.stringify(x)).join(",");
          controller.enqueue(enc.encode((i ? "," : "") + chunk));
        }
        controller.enqueue(enc.encode("]}"));
      }
      controller.close();
    },
  });

  const filename = `kohort-${cohort.id}.${format}`;
  return new Response(stream, {
    headers: {
      "Content-Type": format === "csv" ? "text/csv; charset=utf-8" : "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
      "x-cohort-truncated": r.truncated ? "1" : "0",
      "x-cohort-count": String(r.count),
    },
  });
}
