import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { reports, studies } from "@/db/schema";
import { audit } from "@/lib/server/audit";
import { authorize } from "@/lib/server/auth";
import { decryptText, encryptText, encryptionKeyId, getKeyring, isEncrypted, keyringInfo, resetKeyring } from "@/lib/server/crypto";
import {
  appendKey, describeRotation, dropOldKeys, generateKey, planRotation, validateKey,
} from "@/lib/keyRotation";
import {
  collectRotationRows, currentKid, rotationScope, runKeyRotation, verifyNewKey,
} from "@/lib/server/keyRotationRun";

export const dynamic = "force-dynamic";

/**
 * Anahtar halkası ve rotasyon (g-kms) — yalnız yönetici.
 *
 * GET  → `{ current, keys[], source, rotation: {...} }` (sır yok; yalnız kimlik).
 * POST { action: "status" }        → rotasyon planı (kaç kayıt eski anahtarda).
 * POST { action: "rotate", keys? } → yeni anahtar önerisi/doğrulaması ve
 *      yeniden şifreleme (sıralı, tek işlemde 200 kayıt; kalanı tekrar çağrı).
 * POST { action: "drop-old", currentKey } → eski anahtarları ortamdan çıkarma
 *      komutu üretir (ortam değişkeni dosyasını uygulama yazmaz — operatör uygular).
 *
 * Neden ortam değişkeni: anahtar halkası süreç ortamından okunur ve `.env`
 * dosyası uygulama tarafından yazılmaz (konteyner/PM2 yönetimi dışarıdadır).
 * Uç yalnız hazır `DATA_ENCRYPTION_KEYS` değerini üretip gösterir.
 */
export async function GET(req: NextRequest) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;
  return NextResponse.json(await buildStatus());
}

export async function POST(req: NextRequest) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;
  const b = (await req.json().catch(() => ({}))) as { action?: string; currentKey?: string; newKey?: string; limit?: number };
  const action = b.action ?? "status";

  if (action === "generate") {
    const key = generateKey();
    const v = validateKey(key);
    await audit(a.user, "security.key_generated", "system", "", { kid: v.kid });
    return NextResponse.json({
      key,
      kid: v.kid,
      // Operatörün ortam değişkenine yazacağı değer: mevcut anahtarlar + yeni.
      dataEncryptionKeys: appendKey(process.env.DATA_ENCRYPTION_KEYS ?? process.env.DATA_ENCRYPTION_KEY ?? "", key),
      note: "Yeni anahtarı .env → DATA_ENCRYPTION_KEYS içine ekleyip uygulamayı yeniden başlatın, sonra 'rotate' çağırın.",
    });
  }

  if (action === "status") {
    return NextResponse.json(await buildStatus());
  }

  if (action === "rotate") {
    // Yeni anahtar doğrulaması (gizli değer denetime yazılmaz).
    let newKey: { kid: string; valid: boolean } | undefined;
    if (b.newKey) {
      const v = verifyNewKey(b.newKey);
      if (!v.ok) return NextResponse.json({ error: `Yeni anahtar geçersiz: ${v.error}` }, { status: 400 });
      newKey = { kid: v.kid!, valid: true };
    }
    // Yürütme tek yoldan: panel, zamanlanmış uç ve cron aynı fonksiyonu çağırır.
    const run = await runKeyRotation({ limit: b.limit });
    if (!run.ok) {
      await audit(a.user, "security.rotation_blocked", "system", "", {
        unreadable: run.blocked?.unreadable.length ?? 0,
      });
      return NextResponse.json(
        { error: run.blocked?.reason ?? "Rotasyon durduruldu", unreadable: run.blocked?.unreadable ?? [] },
        { status: 409 },
      );
    }
    await audit(a.user, "security.key_rotate", "system", "", {
      planned: run.pending, written: run.written, remaining: run.remaining, currentKid: currentKid(),
    });
    return NextResponse.json({
      ok: true, written: run.written, remaining: run.remaining, percent: run.percent,
      safeToDropOldKeys: run.safeToDropOldKeys, plan: run.summary, note: run.note,
      ...(newKey ? { newKey } : {}),
      scope: rotationScope(),
    });
  }

  if (action === "drop-old") {
    const cur = (b.currentKey ?? "").trim();
    const v = validateKey(cur);
    if (!v.ok) return NextResponse.json({ error: "currentKey base64 32 bayt olmalı" }, { status: 400 });
    if (v.kid !== getKeyring().current) {
      return NextResponse.json({ error: `currentKey aktif anahtar değil (aktif: ${getKeyring().current})` }, { status: 400 });
    }
    const rows = await collectRotationRows();
    const plan = planRotation(rows, { currentKid: v.kid!, isEncrypted, keyIdOf: encryptionKeyId, decrypt: decryptText });
    if (plan.pending.length || plan.unreadable.length) {
      return NextResponse.json(
        { error: `Eski anahtarlar atılamaz: ${plan.pending.length} kayıt hâlâ eski anahtarda.` },
        { status: 409 },
      );
    }
    await audit(a.user, "security.key_drop_old", "system", "", { kid: v.kid });
    return NextResponse.json({
      ok: true,
      dataEncryptionKeys: dropOldKeys(process.env.DATA_ENCRYPTION_KEYS ?? process.env.DATA_ENCRYPTION_KEY ?? "", cur),
      note: "Eski anahtarlar çıkarıldı; yeni değeri .env'e yazıp servisi yeniden başlatın. Verinin bir kopyasını eski anahtarlarla saklamayı sürdürün (DR).",
    });
  }

  return NextResponse.json({ error: "Bulunamadı" }, { status: 404 });
}

async function buildStatus() {
  // Ayar kaydındaki şifreli değerler de halkaya bağlı; halka bilgisi yeterli.
  resetKeyring();
  const info = keyringInfo();
  const rows = await collectRotationRows();
  const plan = planRotation(rows, { currentKid: info.current, isEncrypted, keyIdOf: encryptionKeyId, decrypt: decryptText });
  return {
    ...info,
    scope: rotationScope(),
    rotation: {
      summary: describeRotation(plan),
      pending: plan.pending.length,
      current: plan.current,
      plaintext: plan.plaintext.length,
      unreadable: plan.unreadable.length,
    },
  };
}
