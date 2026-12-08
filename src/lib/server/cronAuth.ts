import { timingSafeEqual } from "node:crypto";
import type { NextRequest } from "next/server";
import { authRequired, authorize } from "./auth";
import type { Role } from "@/lib/types";

/**
 * Zamanlanmış (cron) uçlar için **tek** kimlik doğrulama kapısı.
 *
 * İki yol:
 *  1. `Authorization: Bearer <CRON_SECRET>` — sabit zamanlı karşılaştırma.
 *     `CRON_SECRET` tanımlı değilse bu yol **kapalıdır** (parolasız zamanlayıcı
 *     ucu açılmaz).
 *  2. Oturum çerezi + izinli roller — **yalnız hesap modunda**. Demo modunda
 *     `authorize()` herkese sahte operatör döndürdüğü için kimlik kanıtı
 *     sayılmaz; o modda tek yol Bearer'dır.
 *
 * Neden ayrı modül: aynı mantık birden çok cron ucunda kopyalanırsa birinde
 * unutulan kontrol (ör. demo modu kapısı) sessiz güvenlik açığı olur.
 */
export interface CronAuthOk {
  ok: true;
  /** Bearer yolunda `null` (kişi yok); oturum yolunda oturum sahibi. */
  actor: { id: number; username: string; fullName: string; org?: string } | null;
  /** Etkin kurum (oturumdan); Bearer yolunda `""` — kapsam çağıranın açıkça vermesi gerekir. */
  org: string;
  via: "cron" | "session";
}
export interface CronAuthFail {
  ok: false;
  status: number;
  error: string;
}

export async function cronAuth(
  req: NextRequest,
  roles: readonly Role[] = ["radyolog", "yonetici"]
): Promise<CronAuthOk | CronAuthFail> {
  const secret = (process.env.CRON_SECRET ?? "").trim();
  const bearer = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();

  if (secret && bearer) {
    const a = Buffer.from(bearer);
    const b = Buffer.from(secret);
    if (a.length === b.length && timingSafeEqual(a, b)) return { ok: true, actor: null, org: "", via: "cron" };
  }

  if (!authRequired()) {
    return {
      ok: false,
      status: 401,
      error: "Yetkisiz: demo modunda bu uç yalnız Bearer CRON_SECRET ile çağrılabilir (AUTH_MODE=hesap değil).",
    };
  }
  const sess = await authorize(req, [...roles]);
  if ("error" in sess) {
    return {
      ok: false,
      status: 401,
      error: secret
        ? "Yetkisiz: CRON_SECRET eşleşmedi (ve geçerli radyolog/yonetici oturumu yok)."
        : "Yetkisiz: CRON_SECRET tanımlı değil ve oturum yok. Zamanlanmış tarama için CRON_SECRET verin.",
    };
  }
  return {
    ok: true,
    actor: { id: sess.user.id, username: sess.user.username, fullName: sess.user.fullName, org: sess.user.org ?? "" },
    org: (sess.user.org ?? "").trim(),
    via: "session",
  };
}
