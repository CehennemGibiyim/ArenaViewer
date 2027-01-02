import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { audit } from "@/lib/server/audit";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { scopeForUser } from "@/lib/server/tenantRepo";
import { COHORT_MAX_ROWS, MANIFEST_HEADER, manifestCsvRow } from "@/lib/cohort";
import { countCohort, getCohort, queryCohort, streamCohortRows } from "@/lib/server/cohortRepo";
import { loadPacsConfig } from "@/lib/server/pacsConfig";
import { qidoInstances, wadoInstance } from "@/lib/server/pacs";
import { buildCohortDicomZip } from "@/lib/server/cohortDicomZip";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

/**
 * Kohort manifesti dışa aktarımı (**de-identified**).
 *
 * CSV/JSON DB'den akışla yazılır (keyset sayfalama; satırlar bellekte
 * malzemeleştirilmez); hasta adı/numarası yoktur. UID PACS'te yeniden
 * kimliklendirilebilir olduğundan uç yalnız radyolog/yöneticide, kurum kapsamlı
 * ve denetim kayıtlıdır. Sınır aşılırsa `x-cohort-truncated: 1` başlığı yazılır.
 *
 * `format=dicom-zip`: PACS'ten (QIDO/WADO) çekilen görüntü örnekleri
 * anonimleştirilip tek ZIP olarak döner (sınırlı ve kırpması görünür;
 * orkestrasyon `cohortDicomZip.ts`). PACS yapılandırılmamışsa 503.
 */
export async function GET(req: NextRequest, { params }: Ctx) {
  const a = await authorize(req, ["radyolog", "yonetici"]);
  if ("error" in a) return a.error;
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "Geçersiz kohort" }, { status: 400 });
  const formatParam = req.nextUrl.searchParams.get("format");
  const format = formatParam === "json" ? "json" : formatParam === "dicom-zip" ? "dicom-zip" : "csv";
  const scope = scopeForUser(a.user);
  enterTenantScope(scope);
  const cohort = await getCohort(id, scope);
  if (!cohort) return NextResponse.json({ error: "Kohort bulunamadı" }, { status: 404 });

  if (format === "dicom-zip") {
    const r = await queryCohort(cohort.definition, scope);
    const cfg = await loadPacsConfig();
    if (!cfg) {
      return NextResponse.json(
        { error: "PACS yapılandırılmamış (Yönetim → Entegrasyon → PACS) — anonim DICOM ZIP için QIDO/WADO bağlantısı gerekir." },
        { status: 503 },
      );
    }
    try {
      const out = await buildCohortDicomZip(r.rows, {
        fetchStudyInstances: async (studyUid) =>
          (await qidoInstances(cfg, studyUid)).map((i) => ({ seriesUid: i.seriesUid, sopUid: i.sopUid })),
        fetchInstanceBytes: (studyUid, seriesUid, sopUid) => wadoInstance(cfg, studyUid, seriesUid, sopUid),
      });
      await audit(a.user, "cohort.export_zip", "cohort", id, {
        name: cohort.name, studies: out.studies, instances: out.instances,
        files: out.files, bytes: out.sourceBytes, truncated: out.truncated,
        failures: out.failures.length, skipped: out.skippedInstances,
        suspect: out.suspectInstances, scanned: out.scannedInstances,
      });
      return new NextResponse(new Uint8Array(out.zip), {
        headers: {
          "Content-Type": "application/zip",
          "Content-Disposition": `attachment; filename="kohort-${cohort.id}-anon.zip"`,
          "Cache-Control": "no-store",
          "x-cohort-zip-truncated": out.truncated ? "1" : "0",
          "x-cohort-zip-files": String(out.files),
        },
      });
    } catch (e) {
      await audit(a.user, "cohort.export_zip", "cohort", id, {
        name: cohort.name, error: e instanceof Error ? e.message.slice(0, 160) : "bilinmeyen hata",
      });
      return NextResponse.json(
        { error: e instanceof Error ? e.message : "Anonim DICOM ZIP üretilemedi." },
        { status: 502 },
      );
    }
  }

  // Manifest akışı (h-cohort): satırlar keyset sayfalamayla parti parti
  // çekilir (`streamCohortRows`); başlık sayıları satır malzemesi çıkarmadan
  // `countCohort` ile alınır. Akış anındaki eklemeler sayacı küçük ölçüde
  // saptırabilir — dışa aktarma anlık görüntü değildir (repo belgesi).
  const total = await countCohort(cohort.definition, scope);
  const cappedCount = Math.min(total, COHORT_MAX_ROWS);
  const truncated = total > COHORT_MAX_ROWS;

  await audit(a.user, "cohort.export", "cohort", id, {
    name: cohort.name, format, count: cappedCount, truncated,
  });

  const enc = new TextEncoder();
  const iter = streamCohortRows(cohort.definition, scope)[Symbol.asyncIterator]();
  let started = false;
  let batchIndex = 0;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        if (!started) {
          started = true;
          if (format === "csv") {
            controller.enqueue(enc.encode("\uFEFF" + MANIFEST_HEADER.join(",") + "\r\n"));
          } else {
            const head = JSON.stringify({ cohort: { id: cohort.id, name: cohort.name }, count: cappedCount, truncated });
            controller.enqueue(enc.encode(head.slice(0, -1) + ',"rows":[')); // baştaki `}` → `,"rows":[`
          }
          return;
        }
        const { done, value } = await iter.next();
        if (done) {
          if (format === "json") controller.enqueue(enc.encode("]}"));
          controller.close();
          return;
        }
        if (format === "csv") {
          controller.enqueue(enc.encode(value.map(manifestCsvRow).join("\r\n") + "\r\n"));
        } else {
          controller.enqueue(enc.encode((batchIndex++ ? "," : "") + value.map((x) => JSON.stringify(x)).join(",")));
        }
      } catch (e) {
        controller.error(e);
      }
    },
    async cancel() { await iter.return?.(undefined); },
  });

  const filename = `kohort-${cohort.id}.${format}`;
  return new Response(stream, {
    headers: {
      "Content-Type": format === "csv" ? "text/csv; charset=utf-8" : "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
      "x-cohort-truncated": truncated ? "1" : "0",
      "x-cohort-count": String(cappedCount),
    },
  });
}
