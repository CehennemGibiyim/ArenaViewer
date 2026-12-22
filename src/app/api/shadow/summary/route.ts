import { NextRequest, NextResponse } from "next/server";
import { desc, sql } from "drizzle-orm";
import { db } from "@/db";
import { shadowFindings } from "@/db/schema";
import { authorize } from "@/lib/server/auth";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { scopeForUser, studyOrgConditionFor } from "@/lib/server/tenantRepo";
import { summarizeShadow } from "@/lib/shadowMode";

export const dynamic = "force-dynamic";

/** Gölge mod özeti: motor/model bazında kayıt ve bulgu sayısı (yalnızca yönetici, kendi kurumunun çalışmaları). */
export async function GET(req: NextRequest) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;

  const scope = scopeForUser(a.user);
  enterTenantScope(scope); // kurum kapsamı → bağlantı GUC'u (RLS)
  const org = studyOrgConditionFor(scope, sql`s.org`);
  try {
    const rows = await db
      .select({
        engine: shadowFindings.engine,
        model: shadowFindings.model,
        finding_count: shadowFindings.findingCount,
        createdAt: shadowFindings.createdAt,
      })
      .from(shadowFindings)
      .where(org && sql`${shadowFindings.studyUid} in (select s.study_uid from studies s where ${org})`)
      .orderBy(desc(shadowFindings.id))
      .limit(500);
    return NextResponse.json({ ok: true, total: rows.length, summary: summarizeShadow(rows) });
  } catch (e) {
    return NextResponse.json(
      { error: `gölge özeti alınamadı: ${e instanceof Error ? e.message : "hata"}` },
      { status: 500 },
    );
  }
}
