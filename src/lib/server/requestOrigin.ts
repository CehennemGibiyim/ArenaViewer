/**
 * İsteğin geldiği adres, uygulamanın dış adresi ve istemci IP'si — tek kaynak.
 *
 * `req.nextUrl.origin` dış adres **değildir**: Next.js üretimde onu sunucunun
 * dinlediği adresten kurar (`http://0.0.0.0:3000`, `http://127.0.0.1:3000`).
 * Ondan üretilen yönlendirme ve bağlantılar kullanıcının tarayıcısında açılmaz.
 *
 * Üç ayrı soru, üç ayrı işlev:
 *  - aynı sitede yönlendirme → `redirectLocal()`: göreli adres, tahmin yok;
 *  - dış sisteme verilen adres (IdP dönüşü, yönetici bağlantısı) → `externalOrigin()`;
 *  - e-postaya yazılan adres → `mailOrigin()`: istek başlığına güvenilmez.
 */
import { NextResponse, type NextRequest } from "next/server";

type Env = Record<string, string | undefined>;

const first = (v: string | null) => (v ?? "").split(",")[0]!.trim();

/** `APP_URL` kökeni (yol atılır); tanımsız ya da bozuksa `""`. */
export function appOrigin(env: Env = process.env): string {
  try {
    const u = new URL((env.APP_URL ?? "").trim());
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : "";
  } catch {
    return "";
  }
}

/** Tarayıcının açtığı köken: ters vekil başlıkları, yoksa `Host`. */
export function requestOrigin(req: NextRequest): string {
  const host = first(req.headers.get("x-forwarded-host")) || first(req.headers.get("host"));
  if (!host) return req.nextUrl.origin;
  const proto = first(req.headers.get("x-forwarded-proto")) || req.nextUrl.protocol.replace(":", "");
  return `${proto}://${host}`;
}

/** Dış sisteme ya da kullanıcıya verilecek mutlak adresin kökeni. */
export const externalOrigin = (req: NextRequest, env: Env = process.env): string => appOrigin(env) || requestOrigin(req);

/**
 * E-postadaki bağlantının kökeni; bilinmiyorsa `""` (gönderim yapılmaz).
 *
 * `Host` başlığı burada kullanılmaz: sıfırlama talebini gönderen kişi başlığı
 * kendisi yazabilir ve kurbana giden bağlantı onun sitesini gösterirdi.
 */
export function mailOrigin(req: NextRequest, env: Env = process.env): string {
  return appOrigin(env) || (env.NODE_ENV === "production" ? "" : req.nextUrl.origin);
}

/** Aynı kökende yönlendirme. `path` çağıran tarafından `returnPathOr` ile süzülmüş olmalı. */
export function redirectLocal(path: string, status: 303 | 307 = 303): NextResponse {
  return new NextResponse(null, { status, headers: { Location: path } });
}

/** İstemci IP'si: yalnız güvenilir ters vekil arkasında (`TRUST_PROXY=1`) okunur, yoksa `""`. */
export function clientIp(req: NextRequest, env: Env = process.env): string {
  if (env.TRUST_PROXY !== "1") return "";
  return (first(req.headers.get("x-forwarded-for")) || (req.headers.get("x-real-ip") ?? "").trim()).slice(0, 64);
}
