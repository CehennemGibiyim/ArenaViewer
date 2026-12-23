import { NextRequest, NextResponse } from "next/server";
import { audit } from "@/lib/server/audit";
import { authorize } from "@/lib/server/auth";
import { getKeyring, keyringInfo, keyringProblem, keySource } from "@/lib/server/crypto";
import { appendKey, generateKey, validateKey } from "@/lib/keyRotation";
import {
  currentKid, dropOldKeyBlockers, rotationScope, rotationStatus, runKeyRotation, verifyNewKey,
} from "@/lib/server/keyRotationRun";
import { wrappedConfigFor } from "@/lib/server/kmsKeyring";

export const dynamic = "force-dynamic";

/**
 * Anahtar halkası ve rotasyon (g-kms) — yalnız yönetici.
 *
 * GET  → `{ current, keys[], source, rotation: {...} }` (sır yok; yalnız kimlik).
 * POST { action: "status" }        → rotasyon planı (kaç kayıt eski anahtarda).
 * POST { action: "rotate", keys? } → yeni anahtar önerisi/doğrulaması ve
 *      yeniden şifreleme (sıralı, tek işlemde 200 kayıt; kalanı tekrar çağrı).
 * POST { action: "drop-old", currentKey? } → eski anahtarları ortamdan çıkarma
 *      komutu üretir (ortam değişkeni dosyasını uygulama yazmaz — operatör uygular).
 *      Hangi anahtarın kalacağını halka söyler; `currentKey` verilirse o olduğu doğrulanır.
 *
 * Neden ortam değişkeni: anahtar halkası süreç ortamından okunur ve `.env`
 * dosyası uygulama tarafından yazılmaz (konteyner/PM2 yönetimi dışarıdadır).
 * Uç yalnız hazır `DATA_ENCRYPTION_KEYS` değerini üretip gösterir. Halka harici
 * KMS'ten kuruluysa açık anahtar gösterilmez: yeni anahtar KMS kartından sarmalanır,
 * "drop-old" da `DATA_ENCRYPTION_KEYS_WRAPPED` değerini verir.
 */
export async function GET(req: NextRequest) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;
  const problem = keyringProblem();
  if (problem) return NextResponse.json({ error: problem }, { status: 503 });
  return NextResponse.json(await buildStatus());
}

export async function POST(req: NextRequest) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;
  const b = (await req.json().catch(() => ({}))) as { action?: string; currentKey?: string; newKey?: string; limit?: number };
  const action = b.action ?? "status";
  const problem = keyringProblem();
  if (problem) return NextResponse.json({ error: problem }, { status: 503 });

  if (action === "generate") {
    if (keySource() === "kms") {
      return NextResponse.json({ error: "Halka harici KMS'ten kurulu. Yeni anahtarı «Harici KMS» kartındaki «Yeni DEK üret + sarmala» ile üretin." }, { status: 409 });
    }
    const key = generateKey();
    const v = validateKey(key);
    await audit(a.user, "security.key_generated", "system", "", { kid: v.kid });
    return NextResponse.json({
      key,
      kid: v.kid,
      // Operatörün ortam değişkenine yazacağı değer: halkadaki anahtarlar + yeni. Halkadan
      // okunur, çünkü anahtar `.data/enc.key` dosyasında da olabilir; listeye girmezse
      // yeniden başlatınca eski kayıtlar açılmaz.
      dataEncryptionKeys: appendKey(ringAsEnv(), key),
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
    const ring = getKeyring();
    const asked = (b.currentKey ?? "").trim();
    if (asked) {
      const v = validateKey(asked);
      if (!v.ok) return NextResponse.json({ error: "currentKey base64 32 bayt olmalı" }, { status: 400 });
      if (v.kid !== ring.current) {
        return NextResponse.json({ error: `currentKey aktif anahtar değil (aktif: ${ring.current})` }, { status: 400 });
      }
    }
    if (ring.keys.size < 2) return NextResponse.json({ error: "Halkada çıkarılacak eski anahtar yok." }, { status: 400 });
    const blockers = await dropOldKeyBlockers();
    if (blockers.length) {
      return NextResponse.json({ error: `Eski anahtarlar atılamaz: ${blockers.join("; ")}.` }, { status: 409 });
    }
    await audit(a.user, "security.key_drop_old", "system", "", { kid: ring.current });
    return NextResponse.json({
      ok: true,
      kid: ring.current,
      ...(keySource() === "kms"
        ? { dataEncryptionKeysWrapped: wrappedConfigFor(ring.current) }
        : { dataEncryptionKeys: ring.keys.get(ring.current)!.key.toString("base64") }),
      note: "Yeni değeri .env'e yazıp servisi yeniden başlatın; eski anahtar o zaman halkadan çıkar. Eski anahtarları, onlarla alınmış yedekler durdukça kasada saklayın (DR).",
    });
  }

  return NextResponse.json({ error: "Bulunamadı" }, { status: 404 });
}

/** Halkadaki anahtarlar `DATA_ENCRYPTION_KEYS` biçiminde (en sağdaki yazar). */
function ringAsEnv(): string {
  return [...getKeyring().keys.values()].map((k) => k.key.toString("base64")).join(",");
}

async function buildStatus() {
  return { ...keyringInfo(), scope: rotationScope(), rotation: await rotationStatus() };
}
