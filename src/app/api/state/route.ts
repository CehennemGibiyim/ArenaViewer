import { NextRequest, NextResponse } from "next/server";
import { and, eq, or } from "drizzle-orm";
import { db } from "@/db";
import { studyState } from "@/db/schema";
import { authorize } from "@/lib/server/auth";
import { decryptText, encryptionRefusal, encryptText, UNREADABLE_TEXT } from "@/lib/server/crypto";
import { canAccessStudyUid, scopeForUser } from "@/lib/server/tenantRepo";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { ingestOrg, tenantConfig, tenantDeniedMessage } from "@/lib/tenant";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const a = await authorize(req);
  if ("error" in a) return a.error;
  const sp = req.nextUrl.searchParams;
  const studyUid = sp.get("studyUid") ?? "";
  const seriesKey = sp.get("seriesKey") ?? "";
  // Kurum izolasyonu: ek açıklama/anahtar görüntü başka kuruma okutulmaz.
  const scope = scopeForUser(a.user);
  enterTenantScope(scope); // istek boyunca kapsam bağlantıya bildirilir (RLS hazırlığı)
  if (studyUid && !(await canAccessStudyUid(studyUid, scope))) {
    return NextResponse.json({ error: tenantDeniedMessage(scope) }, { status: 404 });
  }
  // Satır **kurum kapsamlıdır** (`(org, study_uid, series_key)`): aynı UID iki
  // kurumda iki ayrı ek açıklama kümesi taşır. RLS kapalıyken de süzülür.
  const orgCond = scope.mode === "org"
    ? scope.includeUnassigned
      ? or(eq(studyState.org, scope.org), eq(studyState.org, ""))
      : eq(studyState.org, scope.org)
    : undefined;
  const r = (await db.select().from(studyState)
    .where(and(eq(studyState.studyUid, studyUid), eq(studyState.seriesKey, seriesKey), orgCond))
    .limit(1))[0];
  const keyImages = decryptText(r?.keyImages ?? "");
  // Boş liste dönseydi istemci ilk değişiklikte onu kaydeder, asıl kesitler silinirdi.
  if (keyImages === UNREADABLE_TEXT) return NextResponse.json({ error: "Kayıtlı anahtar kesitler çözülemedi; şifreleme anahtarı için yöneticinize başvurun." }, { status: 503 });
  const parse = (s: string) => { try { return s ? JSON.parse(s) : []; } catch { return []; } };
  return NextResponse.json({ annotations: parse(r?.annotations ?? ""), keyImages: parse(keyImages) });
}

export async function PUT(req: NextRequest) {
  const a = await authorize(req);
  if ("error" in a) return a.error;
  const b = (await req.json().catch(() => null)) as { studyUid?: string; seriesKey?: string; annotations?: unknown[]; keyImages?: unknown[] } | null;
  if (!b?.studyUid || !b.seriesKey || !Array.isArray(b.annotations) || !Array.isArray(b.keyImages)) return NextResponse.json({ error: "Eksik veri" }, { status: 400 });
  const ann = JSON.stringify(b.annotations);
  const ki = JSON.stringify(b.keyImages);
  if (ann.length > 1_000_000 || ki.length > 4_000_000) return NextResponse.json({ error: "Veri çok büyük" }, { status: 413 });
  // Kurum izolasyonu: başka kurumun çalışmasına ek açıklama yazılamaz.
  const scope = scopeForUser(a.user);
  enterTenantScope(scope); // istek boyunca kapsam bağlantıya bildirilir (RLS hazırlığı)
  if (!(await canAccessStudyUid(b.studyUid, scope))) {
    return NextResponse.json({ error: tenantDeniedMessage(scope) }, { status: 404 });
  }
  // Satır kurumu **baştan** yazılır (RLS `WITH CHECK`): eski `org=''` satır
  // sahiplenilmez, kendi kurumunun satırı açılır/güncellenir.
  const org = ingestOrg({ userOrg: a.user.org, envOrg: process.env.INGEST_ORG, cfg: tenantConfig() });
  let sealed: string;
  try {
    sealed = encryptText(ki);
  } catch (e) {
    const refusal = encryptionRefusal(e);
    if (refusal) return NextResponse.json({ error: refusal.error }, { status: refusal.status });
    throw e;
  }
  const values = { studyUid: b.studyUid, seriesKey: b.seriesKey, annotations: ann, keyImages: sealed, org, updatedBy: a.user.id, updatedAt: new Date() };
  await db.insert(studyState).values(values).onConflictDoUpdate({ target: [studyState.org, studyState.studyUid, studyState.seriesKey], set: values });
  return NextResponse.json({ ok: true });
}
