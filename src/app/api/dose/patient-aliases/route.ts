import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { scopeForUser } from "@/lib/server/tenantRepo";
import {
  listPatientAliases,
  removePatientAlias,
  savePatientAlias,
  type PatientAlias,
} from "@/lib/server/patientAliasRepo";
import { PATIENT_ALIAS_MAX } from "@/lib/patientIdentity";

export const dynamic = "force-dynamic";

/**
 * Hasta kimlik eşleştirmesi (r-dose).
 *
 * Aynı hastanın farklı numaralarla girilmiş çalışmalarını kümülatif dozda tek
 * toplamda göstermek için kullanıcı **açıkça** eşleştirme yapar. Otomatik
 * eşleştirme yoktur; `studies`/`dose_records` hasta numaraları değişmez.
 *
 * GET    — kurumun eşleştirmeleri (yalnız radyolog/yönetici).
 * PUT    — `{ alias, canonical, reason }` ekler/günceller (gerekçe zorunlu,
 *          döngü 409).
 * DELETE — `?alias=` eşleştirmeyi kaldırır (toplamlar yeniden ayrışır).
 *
 * Gizlilik: yanıt hasta **numaraları** taşır (ad/doğum tarihi yok) ve bu
 * yüzden yalnız klinik rollere açıktır; denetime numara yazılmaz.
 */
function body(aliases: PatientAlias[] | null) {
  return {
    available: aliases !== null,
    max: PATIENT_ALIAS_MAX,
    count: aliases?.length ?? 0,
    aliases: (aliases ?? []).map((a) => ({
      alias: a.alias,
      canonical: a.canonical,
      createdAt: a.createdAt ?? "",
      createdByName: a.createdByName ?? "",
    })),
    note:
      "Eşleştirme yalnız kümülatif doz toplamını birleştirir: çalışma kayıtlarındaki hasta numaraları değişmez ve eşleştirme her an kaldırılabilir. Otomatik eşleştirme yapılmaz; yanlış birleştirme iki hastanın dozunu tek toplamda gösterir.",
  };
}

const noStore = { "Cache-Control": "no-store" } as const;

export async function GET(req: NextRequest) {
  const a = await authorize(req, ["radyolog", "yonetici"]);
  if ("error" in a) return a.error;
  enterTenantScope(scopeForUser(a.user)); // kurum kapsamı → bağlantı GUC'u (RLS)
  const aliases = await listPatientAliases(a.user.org);
  if (aliases === null) {
    return NextResponse.json(
      { error: "Eşleştirme deposu hazır değil (migration gerekli)", code: "depo-yok" },
      { status: 503 },
    );
  }
  return NextResponse.json(body(aliases), { headers: noStore });
}

export async function PUT(req: NextRequest) {
  const a = await authorize(req, ["radyolog", "yonetici"]);
  if ("error" in a) return a.error;
  enterTenantScope(scopeForUser(a.user)); // kurum kapsamı → bağlantı GUC'u (RLS)
  const raw = await req.json().catch(() => null);
  const res = await savePatientAlias({ input: raw, actor: a.user, org: a.user.org });
  if (!res.ok) {
    return NextResponse.json({ error: res.error, code: res.code }, { status: res.status });
  }
  return NextResponse.json({ ok: true, created: res.created, ...body(res.aliases) }, { headers: noStore });
}

export async function DELETE(req: NextRequest) {
  const a = await authorize(req, ["radyolog", "yonetici"]);
  if ("error" in a) return a.error;
  enterTenantScope(scopeForUser(a.user)); // kurum kapsamı → bağlantı GUC'u (RLS)
  const alias = (req.nextUrl.searchParams.get("alias") ?? "").trim();
  if (!alias) return NextResponse.json({ error: "alias parametresi gerekli" }, { status: 400 });
  const res = await removePatientAlias({ alias, actor: a.user, org: a.user.org });
  if (!res.ok) {
    return NextResponse.json(
      { error: res.status === 404 ? "Eşleştirme bulunamadı" : "Eşleştirme deposu hazır değil", code: res.status === 404 ? "yok" : "depo-yok" },
      { status: res.status === 404 ? 404 : 503 },
    );
  }
  return NextResponse.json({ ok: true, ...body(res.aliases) }, { headers: noStore });
}
