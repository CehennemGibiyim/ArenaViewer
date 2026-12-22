import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { storedFiles } from "@/db/schema";
import { audit } from "@/lib/server/audit";
import { authorize } from "@/lib/server/auth";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { decryptBuffer } from "@/lib/server/crypto";
import { fileStorage } from "@/lib/server/storage";
import { APP_VERSION } from "@/lib/version";
import {
  backupFileName,
  createManifest,
  manifestInputFromStored,
  parseManifest,
  planRestore,
  stringifyManifest,
  summarizeBackup,
  storedDigestForPlan,
  verifyManifest,
  type BackupManifest,
} from "@/lib/storageAdapter";

export const dynamic = "force-dynamic";

/**
 * Yedekleme ve geri yükleme (g-backup-dr) — yalnız yönetici.
 *
 * GET  ?dry=1        → yedek manifestini üretir (depodan baytları okuyup özetler),
 *                      ancak dosya indirmez. `?download=1` ile manifest JSON'u iner.
 * POST { restore: manifest } → yalnız plan üretir; hiçbir bayt yazmaz veya silmez.
 * POST { verify: manifest }  → depodaki dosyaları manifeste karşı doğrular.
 *
 * Neden manifest ve dosyalar ayrı: hasta görüntüsü 300 MB'lık dosyalarda
 * olabilir; tek bir ZIP'te toplamak belleği tüketir. Manifest küçük bir
 * JSON'dur ve depo (S3/MinIO) dosyaları zaten taşır; DR senaryosunda "hangi
 * dosyalar, hangi özetle" sorusuna yanıt verir. Veritabanı yedeği `pg_dump`
 * ile alınır (bkz. docs/YEDEK_VE_DR.md).
 */
export async function GET(req: NextRequest) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;
  // Sistem geneli yedek/tatbikat: kurum filtresi bilinçli olarak YOK (yalnız yönetici);
  // RLS açıkken `stored_files` politikası yüzünden sessiz boş yedek oluşmasın diye
  // kapsam açıkça "tum" bildirilir.
  enterTenantScope({ mode: "tum" });
  const sp = req.nextUrl.searchParams;
  const store = fileStorage();

  const rows = await db.select({ id: storedFiles.id, name: storedFiles.name, path: storedFiles.path }).from(storedFiles);
  if (rows.length === 0) {
    await audit(a.user, "backup.manifest", "storage", "", { ok: false, reason: "empty_inventory", total: 0 });
    return NextResponse.json({ error: "Kayıtlı dosya bulunamadı; boş manifest üretilmedi.", code: "BACKUP_INVENTORY_EMPTY" }, { status: 409, headers: { "Cache-Control": "no-store" } });
  }
  const files: { key: string; plaintext?: Buffer; encryptedBytes?: Buffer; storeEncrypted?: boolean }[] = [];
  for (const r of rows) {
    let enc: Buffer | null;
    try {
      enc = await store.get(r.path);
    } catch {
      // Yol veya depo hata metnini yanıta/denetime taşımayın; kısmi manifest üretmeyin.
      await audit(a.user, "backup.manifest", "storage", "", { ok: false, reason: "read_error", checked: files.length, total: rows.length });
      return NextResponse.json({ error: "Kayıtlı bir depo nesnesi okunamadı; manifest üretilmedi.", code: "BACKUP_STORE_READ_FAILED" }, { status: 503, headers: { "Cache-Control": "no-store" } });
    }
    if (enc === null) {
      await audit(a.user, "backup.manifest", "storage", "", { ok: false, reason: "missing_object", checked: files.length, total: rows.length });
      return NextResponse.json({ error: "Kayıtlı bir depo nesnesi bulunamadı; manifest üretilmedi.", code: "BACKUP_OBJECT_MISSING" }, { status: 409, headers: { "Cache-Control": "no-store" } });
    }
    // Başarılı çözüm, manifestte depodaki şifreli biçimin işaretini korur.
    files.push(manifestInputFromStored(r.path, enc, decryptBuffer));
  }

  const manifest = createManifest(files, { source: store.describe(), appVersion: APP_VERSION });
  await audit(a.user, "backup.manifest", "storage", "", {
    ok: true,
    files: manifest.entries.length,
    bytes: manifest.totalBytes,
    source: store.describe(),
  });

  if (sp.get("download") === "1") {
    return new NextResponse(stringifyManifest(manifest), {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="${backupFileName(APP_VERSION)}"`,
        "Cache-Control": "no-store",
      },
    });
  }
  return NextResponse.json({
    manifest,
    summary: summarizeBackup(manifest),
    ...(sp.get("dry") === "1" ? { dry: true } : {}),
  }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: NextRequest) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;
  // Sistem geneli yedek/tatbikat: kurum filtresi bilinçli olarak YOK (yalnız yönetici);
  // RLS açıkken `stored_files` politikası yüzünden sessiz boş yedek oluşmasın diye
  // kapsam açıkça "tum" bildirilir.
  enterTenantScope({ mode: "tum" });
  const body = (await req.json().catch(() => null)) as { restore?: unknown; verify?: unknown } | null;
  if (!body) return NextResponse.json({ error: "Geçersiz gövde" }, { status: 400 });
  const store = fileStorage();

  let manifest: BackupManifest;
  try {
    const raw = body.restore ?? body.verify;
    manifest = parseManifest(typeof raw === "string" ? raw : JSON.stringify(raw ?? {}));
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Yedek okunamadı" }, { status: 400 });
  }

  if (body.verify !== undefined) {
    const r = await verifyManifest(manifest, (k) => store.get(k), decryptBuffer);
    await audit(a.user, "backup.verify", "storage", "", { ok: r.ok, checked: r.checked, errors: r.errors.length });
    return NextResponse.json({ ...r, summary: summarizeBackup(manifest, r) });
  }

  // Manifest yalnız liste içerir; bu uç hiçbir bayt yazmadan mevcut depoya
  // göre plan çıkarır. Depolar arası taşıma veya geri yükleme yapılmaz.
  const existing = await Promise.all(
    manifest.entries.map(async (e) => {
      const b = await store.get(e.key);
      return { key: e.key, sha256: b ? storedDigestForPlan(e, b, decryptBuffer) : "" };
    }),
  );
  const plan = planRestore(manifest, existing.filter((e) => e.sha256));
  await audit(a.user, "backup.restore", "storage", "", {
    files: manifest.entries.length,
    write: plan.write.length,
    skip: plan.skip.length,
    extra: plan.extra.length,
  });
  return NextResponse.json({
    ok: true,
    plan,
    // Yalnız manifestteki anahtarlar okundu; depo envanteri taranmadı.
    extraScope: "not-enumerated",
    // Depoda eksik olanlar geri yüklenemez: içerik manifestte yoktur.
    missing: plan.write.filter((k) => !existing.some((e) => e.key === k && e.sha256)),
    summary: summarizeBackup(manifest),
  });
}
