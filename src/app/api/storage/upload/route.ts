import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { studies } from "@/db/schema";
import { authorize } from "@/lib/server/auth";
import { audit } from "@/lib/server/audit";
import { encryptionRefusal } from "@/lib/server/crypto";
import { canAccessStudyId, scopeForUser } from "@/lib/server/tenantRepo";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { tenantDeniedMessage } from "@/lib/tenant";
import { storeStudyFileBytes } from "@/lib/server/studyFileRepo";

export const dynamic = "force-dynamic";
const MAX = 300 * 1024 * 1024;

export async function POST(req: NextRequest) {
  const a = await authorize(req);
  if ("error" in a) return a.error;
  const sp = req.nextUrl.searchParams;
  const studyId = Number(sp.get("studyId"));
  const name = (sp.get("name") ?? "file").slice(0, 200);
  const buf = Buffer.from(await req.arrayBuffer());
  if (!studyId || buf.length === 0 || buf.length > MAX) return NextResponse.json({ error: "Geçersiz dosya" }, { status: 400 });
  const scope = scopeForUser(a.user);
  enterTenantScope(scope); // ilk sorgudan önce: RLS altında kapsamsız sorgu çalışmayı bulamaz
  const st = await db.select({ id: studies.id }).from(studies).where(eq(studies.id, studyId)).limit(1);
  if (!st[0]) return NextResponse.json({ error: "Çalışma bulunamadı" }, { status: 404 });
  // Kurum izolasyonu: başka kurumun çalışmasına dosya yüklenemez.
  if (!(await canAccessStudyId(studyId, scope))) {
    return NextResponse.json({ error: tenantDeniedMessage(scope) }, { status: 404 });
  }

  // Depolama tek yoldan (studyFileRepo): toplu içe aktarma worker'ı da aynı
  // yolu kullanır; aynı sha256 ikinci kez yazılmaz.
  let stored: Awaited<ReturnType<typeof storeStudyFileBytes>>;
  try {
    stored = await storeStudyFileBytes({ studyId, name, bytes: buf });
  } catch (e) {
    const refusal = encryptionRefusal(e);
    if (refusal) return NextResponse.json({ error: refusal.error }, { status: refusal.status });
    throw e;
  }
  if (sp.get("last") === "1") await audit(a.user, "storage.upload", "study", studyId, { files: Number(sp.get("n") ?? 1) });
  return NextResponse.json({ ok: true, duplicate: stored.duplicate });
}
