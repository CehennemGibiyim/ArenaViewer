import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { authRequired, authorize } from "@/lib/server/auth";
import { audit } from "@/lib/server/audit";
import { runKeyRotation, currentKid, rotationScope } from "@/lib/server/keyRotationRun";
import { keyringProblem } from "@/lib/server/crypto";

export const dynamic = "force-dynamic";

/**
 * Anahtar rotasyonu — ZAMANLANMIŞ giriş noktası (g-kms).
 *
 * Neden ayrı uç: rotasyon "panelde birinin düğmeye basmasını bekleyen" bir iş
 * olmamalı; yeni anahtar halkaya eklendiğinde kalan kayıtlar kendiliğinden yeni
 * anahtara taşınmalı. Cron (systemd timer / k8s CronJob / `npm run key-rotate`)
 * bu ucu aralıklı çağırır; her çağrı bir grup yeniden şifreler.
 *
 * Kimlik: `Authorization: Bearer <CRON_SECRET>` (sabit zamanlı). `CRON_SECRET`
 * tanımlı değilse uç KAPALIDIR — parolasız zamanlayıcı yoktur. Demo modunda
 * oturum yolu kabul edilmez (demo `authorize()` sahte operatör döndürür).
 *
 * Güvenlik: çözülemeyen kayıt varsa rotasyon durur ve 409 döner; yanıtta
 * sır/anahtar YOKTUR (yalnız sayaçlar ve anahtar kimliği).
 */
export async function POST(req: NextRequest) {
  const secret = (process.env.CRON_SECRET ?? "").trim();
  const bearer = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();

  let authorized = false;
  if (secret && bearer) {
    const a = Buffer.from(bearer);
    const b = Buffer.from(secret);
    authorized = a.length === b.length && timingSafeEqual(a, b);
  }
  if (!authorized) {
    if (!authRequired()) {
      return NextResponse.json(
        { error: "Yetkisiz: demo modunda bu uç yalnız Bearer CRON_SECRET ile çağrılabilir (AUTH_MODE=hesap değil)." },
        { status: 401 },
      );
    }
    const sess = await authorize(req, ["yonetici"]);
    if ("error" in sess) {
      const hint = secret
        ? "Yetkisiz: CRON_SECRET eşleşmedi (ve geçerli yönetici oturumu yok)."
        : "Yetkisiz: CRON_SECRET tanımlı değil ve oturum yok. Zamanlanmış rotasyon için CRON_SECRET verin.";
      return NextResponse.json({ error: hint }, { status: 401 });
    }
  }

  const problem = keyringProblem();
  if (problem) return NextResponse.json({ ok: false, error: problem }, { status: 503 });
  const body = (await req.json().catch(() => ({}))) as { limit?: number };
  const actor = { id: 0, username: "cron", fullName: "Zamanlanmış rotasyon" };
  const run = await runKeyRotation({ limit: body.limit });
  if (!run.ok) {
    await audit(actor, "security.rotation_blocked", "system", "", {
      unreadable: run.blocked?.unreadable.length ?? 0, via: "cron",
    });
    return NextResponse.json(
      { ok: false, error: run.blocked?.reason, unreadable: run.blocked?.unreadable ?? [], currentKid: currentKid() },
      { status: 409 },
    );
  }
  await audit(actor, "security.key_rotate_auto", "system", "", {
    written: run.written, remaining: run.remaining, via: "cron",
  });
  return NextResponse.json({
    ok: true,
    written: run.written,
    remaining: run.remaining,
    percent: run.percent,
    safeToDropOldKeys: run.safeToDropOldKeys,
    currentKid: currentKid(),
    scope: rotationScope(),
    note: run.note,
  });
}

/** Durum: cron/sağlık izleme için (oturumsuz; anahtar kimliği de verilmez). */
export async function GET() {
  const secret = (process.env.CRON_SECRET ?? "").trim();
  return NextResponse.json({
    ok: true,
    cronConfigured: !!secret,
    hint: "POST /api/admin/keyring/rotate-sweep çağırın (Bearer CRON_SECRET).",
    scope: rotationScope(),
  });
}
