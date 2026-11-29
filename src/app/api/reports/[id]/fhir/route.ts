import { NextRequest, NextResponse } from "next/server";
import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { reportAddenda, reports, studies } from "@/db/schema";
import { audit } from "@/lib/server/audit";
import { authorize } from "@/lib/server/auth";
import { mapReport } from "@/lib/server/studyRepo";
import { buildFhirReport } from "@/lib/fhir";

export const dynamic = "force-dynamic";

/** HL7 FHIR R4 DiagnosticReport dışa aktarımı. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const a = await authorize(req);
  if ("error" in a) return a.error;
  const id = Number((await params).id);
  const rr = (await db.select({ r: reports, s: studies }).from(reports).innerJoin(studies, eq(reports.studyId, studies.id)).where(eq(reports.id, id)).limit(1))[0];
  if (!rr) return NextResponse.json({ error: "Rapor bulunamadı" }, { status: 404 });
  const r = mapReport(rr.r, rr.s);
  // Ekler dışa aktarıma girer; sayı denetim kaydına yazılır (kaç ek dışa gitti).
  const addenda = await db.select({ text: reportAddenda.text, createdByName: reportAddenda.createdByName, createdAt: reportAddenda.createdAt })
    .from(reportAddenda).where(eq(reportAddenda.reportId, id)).orderBy(desc(reportAddenda.id));
  const fhir = buildFhirReport(r, addenda.map((a) => ({ text: a.text, createdByName: a.createdByName, createdAt: a.createdAt.toISOString() })));
  await audit(a.user, "report.export_fhir", "report", id, { addenda: addenda.length });
  return new NextResponse(JSON.stringify(fhir, null, 2), { headers: { "Content-Type": "application/fhir+json; charset=utf-8", "Content-Disposition": `attachment; filename="rapor-${id}.fhir.json"` } });
}
