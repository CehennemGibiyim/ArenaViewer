import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { scopeForUser } from "@/lib/server/tenantRepo";
import { audit } from "@/lib/server/audit";
import {
  createCustomLabel,
  listCustomLabels,
  renameCustomLabel,
  setCustomLabelRetired,
} from "@/lib/server/studyLabelVocabularyRepo";
import { CUSTOM_LABEL_LIMIT, STUDY_LABEL_TONES, mergeLabelVocabulary } from "@/lib/studyLabels";

export const dynamic = "force-dynamic";

const NO_STORE = { headers: { "cache-control": "no-store" } } as const;

/**
 * Kuruma özel etiket sözlüğü yönetimi (h-label kalanı) — yalnız yönetici.
 *
 * GET   → yerleşik + kurum etiketleri, sınırlar ve renk listesi
 * POST  → `{ label, tone?, id? }` yeni etiket (kimlik metinden slug üretilir)
 * PATCH → `{ id, retired? | label? }` emekliye ayır / geri aç / adı düzelt
 *
 * **Silme yoktur:** etiket olayları append-only olduğu için tanım silinirse
 * geçmiş kayıtlar tanımsız kalırdı; emekli etiket yalnız yeni işaretlemede
 * önerilmez. Kurum kapsamı oturumun etkin kurumudur.
 */
export async function GET(req: NextRequest) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;
  enterTenantScope(scopeForUser(a.user)); // kurum kapsamı → bağlantı GUC'u (RLS)
  const org = a.user.org ?? "";
  const custom = await listCustomLabels(org);
  return NextResponse.json(
    {
      ok: true,
      org,
      custom,
      vocabulary: mergeLabelVocabulary(custom),
      tones: STUDY_LABEL_TONES,
      limit: CUSTOM_LABEL_LIMIT,
      note: "Etiketler silinmez, emekliye ayrılır: geçmiş kayıtlar görünür kalır. Serbest metin/not alanı yoktur (hasta kimliği taşımaz).",
    },
    NO_STORE,
  );
}

export async function POST(req: NextRequest) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;
  enterTenantScope(scopeForUser(a.user)); // kurum kapsamı → bağlantı GUC'u (RLS)
  const body = await req.json().catch(() => null);
  const res = await createCustomLabel(a.user.org ?? "", body, { id: a.user.id, name: a.user.fullName || a.user.username });
  if (!res.ok) return NextResponse.json({ error: res.error }, { status: 400 });
  await audit(a.user, "admin.study_label_add", "study_label", res.value.id, { label: res.value.label, tone: res.value.tone });
  return NextResponse.json({ ok: true, label: res.value, custom: res.rows ?? [] }, { status: 201, ...NO_STORE });
}

export async function PATCH(req: NextRequest) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;
  enterTenantScope(scopeForUser(a.user)); // kurum kapsamı → bağlantı GUC'u (RLS)
  const body = (await req.json().catch(() => null)) as { id?: unknown; retired?: unknown; label?: unknown } | null;
  const id = typeof body?.id === "string" ? body.id.trim() : "";
  if (!id) return NextResponse.json({ error: "`id` gerekli" }, { status: 400 });
  const org = a.user.org ?? "";

  if (body && "retired" in body) {
    if (typeof body.retired !== "boolean") return NextResponse.json({ error: "`retired` mantıksal değer olmalı" }, { status: 400 });
    const res = await setCustomLabelRetired(org, id, body.retired);
    if (!res.ok) return NextResponse.json({ error: res.error }, { status: 404 });
    await audit(a.user, body.retired ? "admin.study_label_retire" : "admin.study_label_restore", "study_label", id, {});
    return NextResponse.json({ ok: true, custom: res.rows }, NO_STORE);
  }
  if (body && "label" in body) {
    const res = await renameCustomLabel(org, id, String(body.label ?? ""));
    if (!res.ok) return NextResponse.json({ error: res.error }, { status: 400 });
    await audit(a.user, "admin.study_label_rename", "study_label", id, { label: String(body.label ?? "").trim() });
    return NextResponse.json({ ok: true, custom: res.rows }, NO_STORE);
  }
  return NextResponse.json({ error: "Güncellenecek alan yok (`retired` veya `label`)" }, { status: 400 });
}

/** Silme bilinçli olarak yoktur: istemci yanlış yola düşerse açık yanıt döner. */
export async function DELETE() {
  return NextResponse.json(
    { error: "Etiket tanımı silinmez; «emekliye ayır» kullanın (geçmiş kayıtlar korunur)." },
    { status: 405 },
  );
}
