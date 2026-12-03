import { NextRequest, NextResponse } from "next/server";
import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { reportAddenda, reportVersions, reports } from "@/db/schema";
import { audit } from "@/lib/server/audit";
import { authorize } from "@/lib/server/auth";
import { reportAccessFor } from "@/lib/server/privacyRepo";
import { evaluateAddendum } from "@/lib/reportAddendum";
import { scopeForUser } from "@/lib/server/tenantRepo";
import { enterTenantScope } from "@/lib/server/tenantContext";

export const dynamic = "force-dynamic";

/**
 * Ek rapor (r-version): onaylı rapor değiştirilmez, düzeltme ek olarak yazılır.
 * Uzunluk denetimine ek olarak «anlamsız ek» ve «raporla aynı ek» reddedilir
 * (saf politika: `src/lib/reportAddendum.ts`); yinelenen denetimi için son
 * sürümün anlık görüntüsü de okunur.
 */

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const a = await authorize(req, ["radyolog", "yonetici"]);
  if ("error" in a) return a.error;
  const id = Number((await params).id);

  // Satır düzeyi erişim matrisi (f-kimlik-rbac): raporu göremeyen kullanıcı 404 alır.
  enterTenantScope(scopeForUser(a.user)); // istek boyunca kapsam bağlantıya bildirilir (RLS hazırlığı)
  const acc = await reportAccessFor(a.user, id);
  if (!acc.ok) return NextResponse.json({ error: "Rapor bulunamadı" }, { status: 404 });
  const b = (await req.json().catch(() => ({}))) as { text?: string };
  const r = (await db.select({
    status: reports.status, technique: reports.technique, findingsText: reports.findingsText,
    impression: reports.impression, recommendation: reports.recommendation,
  }).from(reports).where(eq(reports.id, id)).limit(1))[0];
  if (!r) return NextResponse.json({ error: "Rapor bulunamadı" }, { status: 404 });
  const lastSnapshot = (await db.select({ snapshot: reportVersions.snapshot }).from(reportVersions)
    .where(eq(reportVersions.reportId, id)).orderBy(desc(reportVersions.versionNo)).limit(1))[0]?.snapshot ?? null;
  const decision = evaluateAddendum({
    text: b.text, status: r.status,
    reportTexts: [r.technique, r.findingsText, r.impression, r.recommendation],
    snapshotRaw: lastSnapshot,
  });
  if (!decision.ok) {
    // Onaylı olmayan rapor eski davranışla 400 döner (uyumluluk).
    return NextResponse.json({ error: decision.message, reason: decision.reason }, { status: 400 });
  }
  const text = decision.text;
  const ins = await db.insert(reportAddenda).values({ reportId: id, text, createdBy: a.user.id, createdByName: `${a.user.title ? a.user.title + " " : ""}${a.user.fullName}` }).returning({ id: reportAddenda.id });
  await db.update(reports).set({ updatedAt: new Date() }).where(eq(reports.id, id));
  await audit(a.user, "report.addendum", "report", id, { addendumId: ins[0].id, chars: text.length });
  return NextResponse.json({ ok: true, id: ins[0].id });
}
