import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { userPreferences } from "@/db/schema";
import { authorize } from "@/lib/server/auth";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { scopeForUser } from "@/lib/server/tenantRepo";
import { safeGetOrgPolicy } from "@/lib/server/orgPolicyRepo";
import {
  ORG_DISPLAY_POLICY_KEY, displayPolicyFromRow, displayValuesFromPrefs, effectiveDisplay, storedDisplayFields,
} from "@/lib/displayPolicy";
import type { UserPrefs } from "@/lib/prefs";

export const dynamic = "force-dynamic";

/**
 * f-prefs: oturumdaki kullanıcının **etkin görünümü** (tema, yazı tipi ölçeği,
 * bölgesel kontrast) — kurum politikası uygulanmış hâlde.
 *
 * Neden ayrı ve küçük uç: `DisplayScaleInit` her sayfa açılışında çalışır;
 * `/api/profile/preferences` yanıtı kısayollar/çalışma listesi gibi gereksiz
 * veri taşır. Bu uç yalnız üç değer + kaynak/kilit bilgisi döner (PHI yok).
 * Politika okunamazsa (`policyAvailable: false`) kullanıcıya **kurum değil**
 * varsayılan uygulanır ve bu yanıtta bildirilir — sessiz varsayım yok.
 */
export async function GET(req: NextRequest) {
  const a = await authorize(req);
  if ("error" in a) return a.error;
  enterTenantScope(scopeForUser(a.user));
  const org = a.user.org ?? "";
  const row = (await db.select().from(userPreferences).where(eq(userPreferences.userId, a.user.id)).limit(1))[0];
  const personal = displayValuesFromPrefs(row?.prefs as UserPrefs | undefined);
  const policyRead = await safeGetOrgPolicy(org, ORG_DISPLAY_POLICY_KEY);
  const policy = policyRead.row ? displayPolicyFromRow(policyRead.row) : null;
  const eff = effectiveDisplay({ personal, personalFields: storedDisplayFields(row?.prefs), policy });
  return NextResponse.json({
    ok: true,
    org,
    values: eff.values,
    sources: eff.sources,
    locked: eff.locked,
    policyApplied: eff.policyApplied,
    policyAvailable: policyRead.ok,
    policyUpdatedByName: policy?.updatedByName ?? "",
  }, { headers: { "Cache-Control": "no-store" } });
}
