import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { decideErasure } from "@/lib/server/erasureRepo";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { scopeForUser } from "@/lib/server/tenantRepo";

export const dynamic = "force-dynamic";

/**
 * Başvuru kararı (yalnız yönetici).
 *
 * Onayda eşleşen çalışmaların kimlik alanları anonimleştirilir; serbest metin
 * raporlar ve DICOM pikselleri **otomatik temizlenmez** — yanıt bu sınırı
 * `manualReviewRequired` ile açıkça bildirir.
 */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;
  enterTenantScope(scopeForUser(a.user));
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id < 1) return NextResponse.json({ error: "Geçersiz başvuru" }, { status: 400 });
  const body = (await req.json().catch(() => null)) as { decision?: unknown; note?: unknown } | null;
  let r: Awaited<ReturnType<typeof decideErasure>>;
  try {
    r = await decideErasure(a.user, id, body?.decision, body?.note);
  } catch (e) {
    console.error("Silme başvurusu kararı uygulanamadı:", e);
    // Karar ile anonimleştirme tek işlemdir: durum hâlâ "talep" ise hiçbir kayıt
    // değişmemiştir. Hata işlemden sonra (doğrulama/denetim yazımı) da oluşabilir.
    return NextResponse.json({
      error: "Karar işlenirken hata oluştu. Listeyi yenileyin: başvuru hâlâ «talep» durumundaysa hiçbir kayıt değişmemiştir, kararı yeniden verin.",
    }, { status: 500 });
  }
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: 400 });
  return NextResponse.json({
    ok: true,
    status: r.status,
    affected: r.affected,
    manualReviewRequired: r.status === "onaylandi",
    ...(r.leak ? { leak: r.leak, leakText: r.leakText } : {}),
    ...(r.residual ? { residual: r.residual } : {}),
    note: r.status === "onaylandi"
      ? `${r.affected} çalışmanın kimlik alanları anonimleştirildi.` +
        (r.leakText ? ` Kimlik taraması: ${r.leakText}` : "") +
        (r.residual ? ` Onay sonrası doğrulama: ${r.residual.text}` : "") +
        " Rapor metni, DICOM pikselleri ve yedekler için elle inceleme gerekir."
      : "Başvuru reddedildi; hiçbir veri değiştirilmedi.",
  });
}
