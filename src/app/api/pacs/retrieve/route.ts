import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { audit } from "@/lib/server/audit";
import {
  applyRetrievalReportToQueue,
  enqueueRetrieval,
  getRetrievalJob,
  listRetrievalJobs,
  maskQueryText,
  publicRetrievalJob,
} from "@/lib/server/dimseRepo";
import type { CMoveReportInput } from "@/lib/dimse";

export const dynamic = "force-dynamic";

/**
 * PACS geri çekme (DIMSE C-FIND / C-MOVE) ucu — w-pacs.
 *
 * Node içinde DIMSE TCP/PDU yığını yoktur; **sözleşme + köprü süreci**:
 * - **POST** — `{ destinationAet, query: {level,…}, studies: [{studyUid}] }`
 *   doğrulanır (boş sorgu ve geçersiz UID reddedilir), iş kuyruğa yazılır;
 *   `command` alanı köprü sürecinin çalıştıracağı `movescu` komutudur.
 * - **POST** `{ batchId, report: {status, completed, failed, warning, remaining, failures} }`
 *   — köprü raporu sayaçlarla birlikte uygulanır; tutarsız sayaç başarı sayılmaz.
 * - **GET** `?batchId=…` tek iş; `?limit=…` son işler (hasta kimliği dönmez).
 *
 * Kimlik: radyolog/yönetici. Her değişim denetim kaydına yazılır.
 */
export async function POST(req: NextRequest) {
  const a = await authorize(req, ["radyolog", "yonetici"]);
  if ("error" in a) return a.error;

  const body = (await req.json().catch(() => null)) as
    | { batchId?: string; report?: CMoveReportInput; destinationAet?: string; query?: unknown; studies?: unknown }
    | null;
  if (!body || typeof body !== "object") return NextResponse.json({ error: "JSON gerekli" }, { status: 400 });

  // 1) Köprüden gelen C-MOVE raporu.
  if (body.report && typeof body.report === "object" && body.batchId) {
    const r = body.report;
    if (r.status !== undefined && !Number.isInteger(Number(r.status))) {
      return NextResponse.json({ error: "report.status sayı olmalı" }, { status: 400 });
    }
    try {
      const out = await applyRetrievalReportToQueue(body.batchId, r, a.user.username);
      if (!out) return NextResponse.json({ error: "İş bulunamadı" }, { status: 404 });
      await audit(a.user, "pacs.retrieve_report", "pacs_retrieval_jobs", "", {
        batch: body.batchId,
        status: out.job.status,
        percent: out.percent,
        issues: out.issues.length,
      });
      return NextResponse.json({
        ok: true,
        job: publicRetrievalJob(out.job),
        issues: out.issues,
        note: out.issues.length
          ? "Rapor tutarsız/eksik: iş başarılı sayılmadı, uyarılar listelendi."
          : "Rapor sayaçları tutarlı ve kayda işlendi.",
      });
    } catch (e) {
      return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
    }
  }

  // 2) Yeni geri çekme işi.
  try {
    const res = await enqueueRetrieval(body, a.user.username);
    if (!res.ok) return NextResponse.json({ error: res.error }, { status: 400 });
    await audit(a.user, "pacs.retrieve_queue", "pacs_retrieval_jobs", "", {
      batch: res.batchId,
      aet: (body as { destinationAet?: string }).destinationAet ?? "",
      total: res.total,
      duplicate: res.duplicate,
      query: maskQueryText((body as { query?: unknown }).query),
    });
    const job = await getRetrievalJob(res.batchId);
    return NextResponse.json({
      ok: true,
      batchId: res.batchId,
      total: res.total,
      duplicate: res.duplicate,
      command: res.command,
      job: job ? publicRetrievalJob(job) : null,
      note:
        "İş kuyruğa yazıldı. DIMSE taşıması köprü sürecinde (dcm4che movescu) yapılır; " +
        "DICOMweb yedek yolu değildir ve kurum PACS uyumluluğu ayrıca doğrulanmalıdır.",
    });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}

export async function GET(req: NextRequest) {
  const a = await authorize(req, ["radyolog", "yonetici"]);
  if ("error" in a) return a.error;
  const batchId = (req.nextUrl.searchParams.get("batchId") ?? "").trim();
  try {
    if (batchId) {
      const job = await getRetrievalJob(batchId);
      if (!job) return NextResponse.json({ error: "İş bulunamadı" }, { status: 404 });
      return NextResponse.json({ ok: true, job: publicRetrievalJob(job) });
    }
    const raw = Number(req.nextUrl.searchParams.get("limit") ?? 20);
    const limit = Number.isFinite(raw) ? raw : 20;
    const jobs = await listRetrievalJobs(limit);
    return NextResponse.json({
      ok: true,
      jobs: jobs.map((j) => publicRetrievalJob(j)),
      note: "Yalnız meta veri listelenir; hasta kimliği ve görüntü baytı bu uçtan dönmez.",
    });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
