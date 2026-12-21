import { randomBytes } from "node:crypto";
import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { reports, shareLinks, studies } from "@/db/schema";
import { mapReport } from "@/lib/server/studyRepo";
import { isUsable, ttlToExpiresAt, type ShareKind, type ShareRow, type SharedImagePayload, type SharedPayload } from "@/lib/share";
import { registerFailure, remainingAttempts, shareRequiresCode, unlockBlocked } from "@/lib/shareAccess";
import { verifyAccessCode, verifyShareAccessCookie } from "@/lib/server/shareAccess";
import { shareImageKey, type ShareImagePackage } from "@/lib/shareImage";
import { encryptBuffer, decryptBuffer } from "@/lib/server/crypto";
import { fileStorage } from "@/lib/server/storage";

/** 192 bitlik öngörülemez token (hex). */
export const newShareToken = () => randomBytes(24).toString("hex");

export interface CreateShareInput {
  kind: ShareKind;
  reportId?: number;
  studyId?: number;
  createdBy: number | null;
  createdByName: string;
  ttlHours: number;
  /** scrypt özeti; verilirse bağlantı erişim kodu ister (f-share). */
  accessHash?: string | null;
}

/** Yeni paylaşım bağlantısı oluşturur. */
export async function createShare(input: CreateShareInput): Promise<ShareRow> {
  const [row] = await db
    .insert(shareLinks)
    .values({
      token: newShareToken(),
      kind: input.kind,
      reportId: input.reportId ?? null,
      studyId: input.studyId ?? null,
      createdBy: input.createdBy,
      createdByName: input.createdByName,
      expiresAt: ttlToExpiresAt(input.ttlHours),
      accessHash: input.accessHash ?? null,
    })
    .returning();
  return row as unknown as ShareRow;
}

/**
 * Kullanıcının (veya tüm) bağlantıları.
 * Dönen satırlarda **erişim kodu özeti ve deneme sayaçları yoktur** (sızıntı olmasın);
 * arayüz yalnız `protected` bilgisini görür.
 */
export async function listShares(userId: number | "all" = "all"): Promise<(ShareRow & { protected: boolean })[]> {
  const q = db
    .select({
      id: shareLinks.id,
      token: shareLinks.token,
      kind: shareLinks.kind,
      reportId: shareLinks.reportId,
      studyId: shareLinks.studyId,
      createdBy: shareLinks.createdBy,
      createdByName: shareLinks.createdByName,
      expiresAt: shareLinks.expiresAt,
      revokedAt: shareLinks.revokedAt,
      accessCount: shareLinks.accessCount,
      lastAccessAt: shareLinks.lastAccessAt,
      accessHash: shareLinks.accessHash,
      createdAt: shareLinks.createdAt,
    })
    .from(shareLinks)
    .orderBy(desc(shareLinks.id));
  const rows = userId === "all" ? await q : await q.where(eq(shareLinks.createdBy, userId));
  return rows.map(({ accessHash, ...row }) => ({ ...row, protected: shareRequiresCode({ accessHash }) })) as unknown as (ShareRow & { protected: boolean })[];
}

/** Bağlantıyı kapatır; zaten kapalıysa son kaydı döndürür. */
export async function revokeShare(token: string, actorId: number | null): Promise<ShareRow | null> {
  const cur = (await db.select().from(shareLinks).where(eq(shareLinks.token, token)).limit(1))[0];
  if (!cur) return null;
  if (cur.revokedAt || (actorId !== null && cur.createdBy !== null && cur.createdBy !== actorId)) return cur as unknown as ShareRow;
  const [row] = await db.update(shareLinks).set({ revokedAt: new Date() }).where(eq(shareLinks.token, token)).returning();
  return row as unknown as ShareRow;
}

// ───────────── Alıcı doğrulaması (f-share) ─────────────

/** Token ile bağlantı satırı (özet ve deneme sayaçları dâhil). */
export async function getShareLink(token: string): Promise<ShareRow | null> {
  if (!/^[0-9a-f]{48}$/.test(token)) return null;
  const row = (await db.select().from(shareLinks).where(eq(shareLinks.token, token)).limit(1))[0];
  return (row as unknown as ShareRow | undefined) ?? null;
}

export type CodeCheck =
  | { ok: true; link: ShareRow }
  | { ok: false; status: number; error: string; remaining?: number; retryAfterMs?: number; locked?: boolean };

/**
 * Erişim kodunu doğrular.
 *
 * - Kodsuz bağlantıda kod istenmez (eski davranış korunur).
 * - Kilitliyken kod **denenmez** (429 + kalan süre); yanlış kod 401 + kalan hak.
 * - Eşiğe ulaşınca sayaç sıfırlanır, kilit başlar (deneme kilidi bilinçli olarak
 *   "5 hak / 15 dk" penceresidir).
 * - Kod hiçbir yere yazılmaz; yalnız scrypt karşılaştırması yapılır.
 */
export async function verifyShareCode(
  token: string,
  code: string,
  now?: Date,
): Promise<CodeCheck> {
  if (!/^[0-9a-f]{48}$/.test(token)) return { ok: false, status: 404, error: "Bağlantı bulunamadı." };
  // Tek token üzerindeki tüm denemeler DB satır kilidiyle serileşir. Okuma,
  // doğrulama, sayaç ve kilit güncellemesi aynı transaction içindedir; ayrı
  // uygulama süreçleri de aynı kilidi paylaşır.
  return db.transaction(async (tx) => {
    const link = (await tx.select().from(shareLinks).where(eq(shareLinks.token, token)).limit(1).for("update"))[0] as ShareRow | undefined;
    if (!link) return { ok: false, status: 404, error: "Bağlantı bulunamadı." };
    // Kilit beklenirken bağlantı veya deneme kilidi süresi değişmiş olabilir.
    const checkedAt = now ?? new Date();
    if (link.revokedAt) return { ok: false, status: 410, error: "Bu paylaşım bağlantısı kapatılmış." };
    if (!isUsable(link, checkedAt)) return { ok: false, status: 410, error: "Bu paylaşım bağlantısının süresi dolmuş." };
    if (!shareRequiresCode(link)) return { ok: true, link };

    const blocked = unlockBlocked(link, checkedAt);
    if (blocked.blocked) {
      return {
        ok: false, status: 429, locked: true, retryAfterMs: blocked.retryAfterMs, remaining: 0,
        error: `Çok fazla yanlış deneme. ${Math.ceil(blocked.retryAfterMs / 60000)} dakika sonra tekrar deneyin.`,
      };
    }

    if (!verifyAccessCode(code, link.accessHash)) {
      const next = registerFailure(link, checkedAt);
      await tx.update(shareLinks).set(next).where(eq(shareLinks.token, token));
      const remaining = remainingAttempts({ ...link, ...next }, checkedAt);
      return {
        ok: false, status: 401, remaining, locked: next.lockedUntil !== null,
        retryAfterMs: next.lockedUntil ? Math.max(0, next.lockedUntil.getTime() - checkedAt.getTime()) : undefined,
        error: next.lockedUntil
          ? "Yanlış kod. Deneme hakkı doldu; 15 dakika sonra tekrar deneyin."
          : `Kod hatalı. Kalan deneme: ${remaining}.`,
      };
    }

    await tx.update(shareLinks).set({ failedAttempts: 0, lockedUntil: null }).where(eq(shareLinks.token, token));
    return { ok: true, link };
  });
}

export type ShareGate =
  | { ok: true; link: ShareRow }
  | { ok: false; status: number; error: string; needsCode?: boolean };

/**
 * Sayfa/API erişim kapısı: bağlantı geçerli mi ve (kodluysa) çerez geçerli mi?
 * Kodlu bağlantıda çerez yoksa `needsCode` döner — yük **üretilmez** ve erişim
 * sayacı artmaz.
 */
export async function shareGate(
  token: string,
  cookieValue: string | null | undefined,
  now = new Date(),
): Promise<ShareGate> {
  const link = await getShareLink(token);
  if (!link) return { ok: false, status: 404, error: "Bağlantı bulunamadı." };
  if (link.revokedAt) return { ok: false, status: 410, error: "Bu paylaşım bağlantısı kapatılmış." };
  if (!isUsable(link, now)) return { ok: false, status: 410, error: "Bu paylaşım bağlantısının süresi dolmuş." };
  if (!shareRequiresCode(link)) return { ok: true, link };
  if (verifyShareAccessCookie(cookieValue, token, link.expiresAt, now)) return { ok: true, link };
  return { ok: false, status: 401, error: "Bu bağlantı erişim koduyla korunuyor.", needsCode: true };
}

export type OpenResult =
  | { ok: true; payload: SharedPayload; state: string }
  | { ok: false; status: number; error: string };

/**
 * Token ile paylaşım yükünü üretir. Erişim sayacı ve son erişim zamanı yalnızca
 * geçerli (süresi dolmamış, kapatılmamış) bağlantılarda artar.
 */
export async function openShare(token: string, now = new Date()): Promise<OpenResult> {
  const link = (await db.select().from(shareLinks).where(eq(shareLinks.token, token)).limit(1))[0] as ShareRow | undefined;
  if (!link) return { ok: false, status: 404, error: "Bağlantı bulunamadı." };
  if (link.revokedAt) return { ok: false, status: 410, error: "Bu paylaşım bağlantısı kapatılmış." };
  if (!isUsable(link, now)) return { ok: false, status: 410, error: "Bu paylaşım bağlantısının süresi dolmuş." };

  // Geçerli erişim: sayacı artır (okuma-yazma tutarlılığı tek satırda).
  await db.update(shareLinks).set({ accessCount: link.accessCount + 1, lastAccessAt: now }).where(eq(shareLinks.token, token));

  if (!link.reportId) return { ok: false, status: 410, error: "Paylaşılan rapor artık mevcut değil." };
  const rr = (await db.select({ r: reports, s: studies }).from(reports).innerJoin(studies, eq(reports.studyId, studies.id)).where(eq(reports.id, link.reportId)).limit(1))[0];
  if (!rr) return { ok: false, status: 410, error: "Paylaşılan rapor artık mevcut değil." };
  const rep = mapReport(rr.r, rr.s);
  // Anahtar kesit tek veri URL'i olarak saklanır (boş olabilir).
  const ki = rep.keyImageDataUrl.trim();
  const keyImages = /^data:image\/[a-zA-Z+.-]+;base64,[A-Za-z0-9+/=]+$/i.test(ki) ? [ki] : [];

  return {
    ok: true,
    state: "aktif",
    payload: {
      kind: link.kind,
      createdAt: link.createdAt,
      expiresAt: link.expiresAt,
      patient: { name: rep.patientName, id: rep.patientId, sex: rep.patientSex, age: rep.patientAge },
      modality: rep.modality,
      studyDate: rep.studyDate,
      report: {
        status: rep.status,
        technique: rep.technique,
        findings: rep.findingsText,
        impression: rep.impression,
        recommendation: rep.recommendation,
        approvedBy: rep.approvedBy,
        doctorTitle: rep.doctorTitle,
        approvedAt: rep.approvedAt,
        findingCount: rep.findingsJson.length,
      },
      keyImages,
      watermark: "",
    } satisfies SharedPayload,
  };
}


// ───────────── Görüntü paylaşımı (f-share) ─────────────

/**
 * Paketi nesne deposuna **uygulama anahtarıyla şifreli** yazar (AES-256-GCM,
 * `encryptBuffer`). Disk/S3 ele geçse bile hasta görüntüsü okunamaz; anahtar
 * `.data` dışındadır (env ya da anahtar dosyası).
 */
export async function putShareImages(token: string, pkg: ShareImagePackage): Promise<void> {
  if (!/^[0-9a-f]{48}$/.test(token)) throw new Error("Geçersiz paylaşım token'ı");
  await fileStorage().put(shareImageKey(token), encryptBuffer(Buffer.from(JSON.stringify(pkg), "utf8")));
}

/**
 * Paketi okur. Bağlantı geçersizse (kapatıldı/süresi doldu) **okunmaz** — ayrıca
 * süresi dolmuş paket bulunursa silinir (veri bekletilmez). Bozuk paket `null`.
 */
export async function readShareImages(token: string, now = new Date()): Promise<ShareImagePackage | null> {
  if (!/^[0-9a-f]{48}$/.test(token)) return null;
  const link = (await db.select().from(shareLinks).where(eq(shareLinks.token, token)).limit(1))[0] as ShareRow | undefined;
  if (!link) return null;
  if (!isUsable(link, now)) {
    await deleteShareImages(token);
    return null;
  }
  const buf = await fileStorage().get(shareImageKey(token));
  if (!buf) return null;
  let plain: Buffer;
  try {
    plain = decryptBuffer(buf);
  } catch {
    return null; // anahtar döndürülmüş/eski biçim → okunamaz paket sessizce yok sayılır
  }
  const { parseShareImagePackage } = await import("@/lib/shareImage");
  return parseShareImagePackage(plain.toString("utf8"));
}

/** Görüntü blob'unu siler (kapatma / süre dolumu / kayıt silme). Yoksa sessiz geçer. */
export async function deleteShareImages(token: string): Promise<void> {
  if (!/^[0-9a-f]{48}$/.test(token)) return;
  try { await fileStorage().delete(shareImageKey(token)); } catch { /* depo hatası kapatmayı engellemez */ }
}

/**
 * Görüntü paylaşımı için sayfa yükü. Erişim sayacı ve son erişim zamanı **yalnız**
 * geçerli bağlantıda artar (rapor paylaşımıyla aynı kural).
 */
export async function openImageShare(
  token: string,
  now = new Date(),
): Promise<{ ok: true; payload: SharedImagePayload } | { ok: false; status: number; error: string }> {
  const link = (await db.select().from(shareLinks).where(eq(shareLinks.token, token)).limit(1))[0] as ShareRow | undefined;
  if (!link) return { ok: false, status: 404, error: "Bağlantı bulunamadı." };
  if (link.revokedAt) return { ok: false, status: 410, error: "Bu paylaşım bağlantısı kapatılmış." };
  if (!isUsable(link, now)) {
    await deleteShareImages(token);
    return { ok: false, status: 410, error: "Bu paylaşım bağlantısının süresi dolmuş." };
  }
  const pkg = await readShareImages(token, now);
  if (!pkg) return { ok: false, status: 410, error: "Paylaşılan görüntüler artık mevcut değil." };

  await db.update(shareLinks).set({ accessCount: link.accessCount + 1, lastAccessAt: now }).where(eq(shareLinks.token, token));
  return {
    ok: true,
    payload: {
      kind: "image",
      createdAt: link.createdAt,
      expiresAt: link.expiresAt,
      label: pkg.label,
      modality: pkg.modality,
      studyDate: pkg.studyDate,
      frames: pkg.frames.map((f, i) => ({ n: i + 1, slice: f.slice, width: f.width, height: f.height, bytes: f.bytes })),
      note: "Bu paylaşım JPEG kesitler içerir (ham DICOM değildir). Pikseller kimlik içerebilir ve anonimlik doğrulanmaz; bağlantı sürelidir ve her açılış kayda geçer. Tanı için kullanılamaz.",
    },
  };
}
