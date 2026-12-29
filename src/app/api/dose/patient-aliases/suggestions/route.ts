import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { scopeForUser } from "@/lib/server/tenantRepo";
import { suggestPatientAliasesForStudy } from "@/lib/server/doseRecordRepo";

export const dynamic = "force-dynamic";

/**
 * Yazım-varyantı eşleştirme önerileri (r-dose) — yalnız okuma.
 *
 * GET `?studyUid=` — çalışmanın hastasına biçimce benzeyen (harf katlama /
 * ayırıcı / baştaki sıfırlar) **aday** numaraları döner. Öneri **birleştirme
 * değildir**: hiç kayıt değişmez, toplamlar oynamaz. Onaylamak hekimin
 * gerekçeli `PUT /api/dose/patient-aliases` işlemidir.
 *
 * Yetki eşleştirmelerle aynı: yalnız radyolog/yönetici (yanıt hasta numarası
 * taşır; ad/doğum tarihi yok). Denetime yazılmaz (salt okuma).
 */
export async function GET(req: NextRequest) {
  const a = await authorize(req, ["radyolog", "yonetici"]);
  if ("error" in a) return a.error;
  enterTenantScope(scopeForUser(a.user)); // kurum kapsamı → bağlantı GUC'u (RLS)
  const studyUid = (req.nextUrl.searchParams.get("studyUid") ?? "").trim();
  if (!/^[0-9]+(\.[0-9]+)*$/.test(studyUid) || studyUid.length > 64) {
    return NextResponse.json({ error: "Geçersiz StudyInstanceUID" }, { status: 400 });
  }
  const res = await suggestPatientAliasesForStudy({ studyUid, org: a.user.org });
  if (res === null) {
    return NextResponse.json(
      { error: "Doz kaydı deposu hazır değil (migration gerekli)", code: "depo-yok" },
      { status: 503 },
    );
  }
  return NextResponse.json(
    {
      available: true,
      patientId: res.patientId,
      canonical: res.canonical,
      merged: res.merged,
      cycle: res.cycle,
      suggestions: res.suggestions,
      note: "Öneriler yalnız yazım biçim benzerliğidir; aynı hasta olduklarının kanıtı değildir. Eşleştirmeyi onaylamak gerekçeyle ayrı bir işlemdir ve her an kaldırılabilir.",
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
