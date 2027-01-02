import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { reports, shareLinks } from "@/db/schema";
import { audit } from "@/lib/server/audit";
import { authorize } from "@/lib/server/auth";
import { SHARE_TTL_HOURS, isShareKind, parseMaxViews } from "@/lib/share";
import { accessCodeError, normalizeAccessCode } from "@/lib/shareAccess";
import { hashAccessCode } from "@/lib/server/shareAccess";
import { createShare, listShares, putShareImages } from "@/lib/server/shareRepo";
import { loadSharePolicy } from "@/lib/server/sharePolicyRepo";
import { sharePolicyError, shareRequiresCode } from "@/lib/sharePolicy";
import { MAX_SHARE_IMAGES, buildShareImagePackage, formatBytes } from "@/lib/shareImage";
import { reportAccessFor } from "@/lib/server/privacyRepo";
import { scopeForUser } from "@/lib/server/tenantRepo";
import { enterTenantScope } from "@/lib/server/tenantContext";

export const dynamic = "force-dynamic";

/** Paylaşım bağlantısı listesi (yalnızca oluşturan kullanıcı; yönetici kendi kurumunun tümü). */
export async function GET(req: NextRequest) {
  const a = await authorize(req, ["radyolog", "yonetici"]);
  if ("error" in a) return a.error;
  const scope = scopeForUser(a.user);
  enterTenantScope(scope); // kurum kapsamı → bağlantı GUC'u (RLS)
  const rows = await listShares(a.user.role === "yonetici" ? { scope } : { userId: a.user.id });
  return NextResponse.json({ shares: rows });
}

/** Yeni paylaşım bağlantısı: `report` (metin + anahtar kesit) ya da `image` (JPEG kesitler). */
export async function POST(req: NextRequest) {
  const a = await authorize(req, ["radyolog", "yonetici"]);
  if ("error" in a) return a.error;
  const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;

  if (!isShareKind(b.kind)) {
    return NextResponse.json({ error: "Paylaşım türü 'report' ya da 'image' olmalı" }, { status: 400 });
  }

  // Alıcı erişim kodu (f-share): isteğe bağlı; verilirse yalnız scrypt özeti saklanır.
  const codeError = accessCodeError(b.accessCode);
  if (codeError) return NextResponse.json({ error: codeError }, { status: 400 });
  const accessCode = normalizeAccessCode(b.accessCode);
  const accessHash = accessCode ? hashAccessCode(accessCode) : null;

  // Bağlantı düzeyi kod zorunluluğu (f-share): kurum politikasına **eklenir**,
  // onu gevşetemez. Kod yoksa ve etkin zorunluluk varsa politika katmanı
  // reddeder (istemciye güvenilmez); burada yalnız tip doğrulanır.
  if (b.requireCode !== undefined && typeof b.requireCode !== "boolean") {
    return NextResponse.json({ error: "requireCode mantıksal değer olmalı", code: "gecersiz-kod-zorunlulugu" }, { status: 400 });
  }
  const linkRequireCode = b.requireCode === true;

  // Link başına azami görüntüleme (f-share): boş → sınırsız; geçersiz değer
  // sessizce sınırsıza düşürülmez, reddedilir.
  const maxViews = parseMaxViews(b.maxViews);
  if (!maxViews.ok) return NextResponse.json({ error: maxViews.error, code: "gecersiz-goruntuleme" }, { status: 400 });

  // Kurum politikası (f-share): kod zorunluluğu, TTL tavanı ve görüntüleme
  // tavanı **sunucuda** uygulanır; istemciye güvenilmez. Politika yalnız yeni
  // bağlantıları kapsar (tavan varken sınırsız da reddedilir).
  const policy = await loadSharePolicy();
  const policyErr = sharePolicyError(policy, {
    accessCode,
    ttlHours: Number(b.ttlHours ?? 24),
    maxViews: maxViews.value,
    requireCode: linkRequireCode,
  });
  if (policyErr) return NextResponse.json({ error: policyErr.error, code: policyErr.code }, { status: 400 });
  const codeRequired = shareRequiresCode(policy, linkRequireCode);

  if (b.kind === "image") return createImageShare(req, a.user, b, accessHash, maxViews.value, codeRequired);

  const reportId = Number(b.reportId);
  if (!Number.isInteger(reportId) || reportId <= 0) return NextResponse.json({ error: "Geçersiz rapor kimliği" }, { status: 400 });
  const ttlHours = Number(b.ttlHours ?? 24);
  if (!(SHARE_TTL_HOURS as readonly number[]).includes(ttlHours)) {
    return NextResponse.json({ error: `Süre şunlardan biri olmalı: ${SHARE_TTL_HOURS.join(", ")} saat` }, { status: 400 });
  }

  // Satır düzeyi erişim + kurum kapsamı: başka kurumun/erişilemeyen raporun
  // kimliği bilinse bile paylaşım bağlantısı üretilmez (varlık sızdırmaz → 404).
  enterTenantScope(scopeForUser(a.user));
  const acc = await reportAccessFor(a.user, reportId);
  if (!acc.ok) return NextResponse.json({ error: "Rapor bulunamadı" }, { status: 404 });
  const r = { id: acc.row.r.id, status: acc.row.r.status };
  if (r.status !== "onaylandi") return NextResponse.json({ error: "Yalnızca onaylı rapor paylaşılabilir" }, { status: 409 });

  const link = await createShare({
    kind: "report",
    reportId,
    createdBy: a.user.id,
    createdByName: `${a.user.title ? a.user.title + " " : ""}${a.user.fullName}`,
    ttlHours,
    accessHash,
    maxAccessCount: maxViews.value,
  });
  await audit(a.user, "share.create", "report", reportId, { tokenPrefix: link.token.slice(0, 8), ttlHours, expiresAt: link.expiresAt, protected: !!accessHash, codeRequired, maxViews: link.maxAccessCount ?? null });
  return NextResponse.json({
    ok: true,
    token: link.token,
    url: `/paylas/${link.token}`,
    expiresAt: link.expiresAt,
    protected: !!accessHash,
    maxViews: link.maxAccessCount ?? null,
  }, { status: 201 });
}


/**
 * Görüntü paylaşımı: istemci seçilen kesitleri **JPEG** olarak gönderir.
 *
 * Sunucu tarafı zorlamaları (istemciye güvenilmez):
 *  - kesit sayısı, kare boyutu, JPEG imzası ve toplam bayt tavanı (`buildShareImagePackage`),
 *  - aynı kesit iki kez gönderilemez,
 *  - gövdede `patient*` anahtarı varsa 400; bu piksel veya JPEG metaverisinde
 *    kimlik bulunmadığını göstermez. Yeni pakette serbest etiket ve tarih saklanmaz,
 *  - paket nesne deposuna yazılamazsa bağlantı yine de sessizce açık bırakılmaz:
 *    satır silinir ve hata döner.
 */
async function createImageShare(
  req: NextRequest,
  user: { id: number; username: string; role: string; fullName: string; title?: string },
  b: Record<string, unknown>,
  accessHash: string | null,
  maxAccessCount: number | null,
  codeRequired: boolean,
) {
  if (Object.keys(b).some((k) => /^patient/i.test(k))) {
    return NextResponse.json({ error: "Görüntü paylaşımında hasta kimliği alanı kabul edilmez" }, { status: 400 });
  }
  const ttlHours = Number(b.ttlHours ?? 24);
  if (!(SHARE_TTL_HOURS as readonly number[]).includes(ttlHours)) {
    return NextResponse.json({ error: `Süre şunlardan biri olmalı: ${SHARE_TTL_HOURS.join(", ")} saat` }, { status: 400 });
  }
  const frames = Array.isArray(b.frames) ? (b.frames as Record<string, unknown>[]) : [];
  if (frames.length > MAX_SHARE_IMAGES) {
    return NextResponse.json({ error: `Tek paylaşımda en fazla ${MAX_SHARE_IMAGES} kesit` }, { status: 400 });
  }
  const built = buildShareImagePackage({
    label: String(b.label ?? ""),
    modality: String(b.modality ?? ""),
    studyDate: String(b.studyDate ?? ""),
    frames: frames.map((f) => ({
      slice: Number(f.slice),
      width: Number(f.width),
      height: Number(f.height),
      b64: String(f.b64 ?? ""),
    })),
  });
  if (!built.ok) return NextResponse.json({ error: built.error }, { status: 400 });

  const link = await createShare({
    kind: "image",
    createdBy: user.id,
    createdByName: `${user.title ? user.title + " " : ""}${user.fullName}`,
    ttlHours,
    accessHash,
    maxAccessCount,
  });
  try {
    await putShareImages(link.token, built.pkg);
  } catch {
    // Yarım kalan bağlantı açık bırakılmaz (görüntüsüz "çalışan" link sessiz hatadır).
    await db.delete(shareLinks).where(eq(shareLinks.token, link.token));
    return NextResponse.json({ error: "Görüntüler depolanamadı; paylaşım oluşturulmadı" }, { status: 500 });
  }

  const totalBytes = built.pkg.frames.reduce((n, f) => n + f.bytes, 0);
  await audit(user, "share.create", "share", link.token.slice(0, 8), {
    kind: "image", ttlHours, expiresAt: link.expiresAt, frames: built.pkg.frames.length, bytes: totalBytes, protected: !!accessHash, codeRequired, maxViews: link.maxAccessCount ?? null,
  });
  return NextResponse.json({
    ok: true,
    token: link.token,
    url: `/paylas/${link.token}`,
    expiresAt: link.expiresAt,
    frames: built.pkg.frames.length,
    totalLabel: formatBytes(totalBytes),
    protected: !!accessHash,
    maxViews: link.maxAccessCount ?? null,
  }, { status: 201 });
}
