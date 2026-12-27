import { NextRequest, NextResponse } from "next/server";
import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { reports, scoreEntries } from "@/db/schema";
import { audit } from "@/lib/server/audit";
import { authorize } from "@/lib/server/auth";
import { reportAccessFor } from "@/lib/server/privacyRepo";
import { evaluateScoreEntry } from "@/lib/scoreHistory";
import { scopeForUser } from "@/lib/server/tenantRepo";
import { enterTenantScope } from "@/lib/server/tenantContext";

export const dynamic = "force-dynamic";

/**
 * Yapılandırılmış skorlama kayıt öğesi (r-structured-score kademesi).
 *
 * Her skor satırının rapora eklenmesi bir kayıt öğesi olarak saklanır:
 * sistem, kategori, metin, ekleyen, zaman ve raporun o anki durumu. Rapor
 * onaylıysa kayıt `eklendi-ek` (satır bir ek olarak eklenir); taslaksa
 * `taslak`. Politika saf modülde: `src/lib/scoreHistory.ts`.
 */

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const a = await authorize(req, ["radyolog", "yonetici"]);
  if ("error" in a) return a.error;
  const id = Number((await params).id);

  enterTenantScope(scopeForUser(a.user));
  const acc = await reportAccessFor(a.user, id);
  if (!acc.ok) return NextResponse.json({ error: "Rapor bulunamadı" }, { status: 404 });

  const b = (await req.json().catch(() => ({}))) as {
    text?: string; system?: string; category?: string;
  };
  const r = (await db.select({ status: reports.status }).from(reports)
    .where(eq(reports.id, id)).limit(1))[0];
  if (!r) return NextResponse.json({ error: "Rapor bulunamadı" }, { status: 404 });

  const decision = evaluateScoreEntry({
    text: b.text, system: b.system ?? "", category: b.category ?? "",
    author: `${a.user.title ? a.user.title + " " : ""}${a.user.fullName}`,
    reportStatus: r.status,
  });
  if (!decision.ok) {
    return NextResponse.json({ error: decision.message, reason: decision.reason }, { status: 400 });
  }
  const ins = await db.insert(scoreEntries).values({
    reportId: id,
    system: (b.system ?? "").trim(),
    category: (b.category ?? "").trim(),
    text: decision.text,
    createdBy: a.user.id,
    createdByName: `${a.user.title ? a.user.title + " " : ""}${a.user.fullName}`,
    reportStatus: r.status,
    status: decision.status,
  }).returning({ id: scoreEntries.id });
  await db.update(reports).set({ updatedAt: new Date() }).where(eq(reports.id, id));
  await audit(a.user, "report.score-entry", "report", id, {
    entryId: ins[0].id, system: (b.system ?? "").trim(), category: (b.category ?? "").trim(), chars: decision.text.length, status: decision.status,
  });
  return NextResponse.json({ ok: true, id: ins[0].id });
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const a = await authorize(req);
  if ("error" in a) return a.error;
  const id = Number((await params).id);
  enterTenantScope(scopeForUser(a.user));
  const acc = await reportAccessFor(a.user, id);
  if (!acc.ok) return NextResponse.json({ error: "Rapor bulunamadı" }, { status: 404 });
  const rows = await db.select({
    id: scoreEntries.id,
    system: scoreEntries.system,
    category: scoreEntries.category,
    text: scoreEntries.text,
    createdByName: scoreEntries.createdByName,
    reportStatus: scoreEntries.reportStatus,
    status: scoreEntries.status,
    revisionNote: scoreEntries.revisionNote,
    createdAt: scoreEntries.createdAt,
  }).from(scoreEntries)
    .where(eq(scoreEntries.reportId, id))
    .orderBy(desc(scoreEntries.createdAt));
  return NextResponse.json({ entries: rows });
}
