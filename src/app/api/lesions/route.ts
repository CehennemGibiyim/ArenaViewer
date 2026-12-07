import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { audit } from "@/lib/server/audit";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { scopeForUser } from "@/lib/server/tenantRepo";
import { deleteLesion, listLesions, upsertLesion } from "@/lib/server/lesionRepo";
import { normalizeLesion, normalizePatientKey } from "@/lib/lesionRegistry";

export const dynamic = "force-dynamic";

/**
 * Hasta bazlı nodül/lezyon kayıt defteri (a-track).
 *
 *  GET    /api/lesions?patientKey=…   → kurum kapsamlı liste (tüm oturumlu roller)
 *  POST   /api/lesions                → ekle/güncelle (radyolog + yönetici)
 *  DELETE /api/lesions                → sil (radyolog + yönetici; `updatedAt` verilirse çakışma denetimi)
 *
 * Denetim: `lesion.create`, `lesion.update`, `lesion.import`, `lesion.delete`.
 * **Hasta anahtarı denetime yazılmaz** (PHI); yalnız kurum + lezyon kimliği.
 * Kurum dışı/olmayan hasta verisi 404 döner (varlık sızıntısı yok).
 */
const MAX_PATIENT_KEY = 64;

export async function GET(req: NextRequest) {
  const a = await authorize(req);
  if ("error" in a) return a.error;
  const key = normalizePatientKey(req.nextUrl.searchParams.get("patientKey"));
  if (!key.ok) return NextResponse.json({ error: key.error, code: key.code }, { status: 400 });
  const scope = scopeForUser(a.user);
  if (scope.mode === "yok") return NextResponse.json({ error: "Etkin kurum yok" }, { status: 403 });
  enterTenantScope(scope);
  const lesions = await listLesions(key.value, scope);
  return NextResponse.json({ patientKey: key.value, lesions, count: lesions.length });
}

interface Body {
  patientKey?: string;
  clientId?: string;
  label?: string;
  location?: string;
  kind?: string;
  points?: unknown;
  updatedAt?: string;
  source?: string;
}

export async function POST(req: NextRequest) {
  const a = await authorize(req, ["radyolog", "yonetici"]);
  if ("error" in a) return a.error;
  const b = (await req.json().catch(() => null)) as Body | null;
  if (!b) return NextResponse.json({ error: "Eksik veri" }, { status: 400 });
  const key = normalizePatientKey(b.patientKey);
  if (!key.ok) return NextResponse.json({ error: key.error, code: key.code }, { status: 400 });
  const rec = normalizeLesion(b);
  if (!rec.ok) return NextResponse.json({ error: rec.error, code: rec.code }, { status: 400 });
  const source = b.source === "local-import" ? "import" : "create";
  const scope = scopeForUser(a.user);
  if (scope.mode === "yok") return NextResponse.json({ error: "Etkin kurum yok" }, { status: 403 });
  enterTenantScope(scope);
  const res = await upsertLesion(
    key.value,
    rec.value,
    scope,
    { id: a.user.id ?? null, name: a.user.fullName ?? a.user.username ?? "" },
    source,
  );
  if (!res.ok) {
    if (res.conflict) {
      return NextResponse.json(
        { error: "Lezyon başka bir kullanıcı tarafından güncellendi; en son sürümü yükleyin.", code: "cakisma", lesion: res.lesion },
        { status: 409 },
      );
    }
    return NextResponse.json({ error: res.reason, code: "sunucu" }, { status: 503 });
  }
  const org = a.user.org ?? "";
  await audit(a.user, res.created ? (source === "import" ? "lesion.import" : "lesion.create") : "lesion.update", "lesion", rec.value.clientId, {
    org,
    label: rec.value.label.slice(0, 40),
    points: rec.value.points.length,
  });
  return NextResponse.json({ lesion: res.lesion, created: res.created });
}

export async function DELETE(req: NextRequest) {
  const a = await authorize(req, ["radyolog", "yonetici"]);
  if ("error" in a) return a.error;
  const b = (await req.json().catch(() => null)) as Body | null;
  if (!b) return NextResponse.json({ error: "Eksik veri" }, { status: 400 });
  const key = normalizePatientKey(b.patientKey);
  if (!key.ok) return NextResponse.json({ error: key.error, code: key.code }, { status: 400 });
  const clientId = String(b.clientId ?? "").trim();
  if (!clientId || clientId.length > MAX_PATIENT_KEY) return NextResponse.json({ error: "Lezyon kimliği gerekli." }, { status: 400 });
  const scope = scopeForUser(a.user);
  if (scope.mode === "yok") return NextResponse.json({ error: "Etkin kurum yok" }, { status: 403 });
  enterTenantScope(scope);
  const res = await deleteLesion(key.value, clientId, b.updatedAt, scope);
  if (res.conflict) {
    return NextResponse.json(
      { error: "Lezyon başka bir kullanıcı tarafından güncellendi; silme yapılmadı.", code: "cakisma", lesion: res.conflict },
      { status: 409 },
    );
  }
  if (!res.deleted) return NextResponse.json({ error: "Lezyon bulunamadı." }, { status: 404 });
  await audit(a.user, "lesion.delete", "lesion", clientId, { org: a.user.org ?? "" });
  return NextResponse.json({ deleted: true });
}
