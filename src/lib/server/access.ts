import type { NextRequest } from "next/server";
import { SESSION_COOKIE, verifySessionCookie } from "./session";

/**
 * İsteğe bağlı tek erişim anahtarı (ACCESS_TOKEN).
 *
 * Boş tanımlıysa kapı açıktır (demo varsayılanı): herkes her şeyi görür.
 * Tanımlıysa proxy tüm sayfa/API isteklerini bu anahtara bağlar; doğru
 * oturum çerezine sahip olmayanlar /giris sayfasına yönlendirilir.
 *
 * Kapıyı anahtar yerine açabilen iki kanıt daha vardır:
 *  - imzalı kullanıcı oturumu: SSO/SAML ile giren kişi anahtarı hiç yazmaz;
 *  - ucun **kendi** anahtarı (`MACHINE_ENDPOINTS`): zamanlayıcı, HBYS ve modalite
 *    `Authorization`/`x-api-key` başlığında o anahtarı taşır, ACCESS_TOKEN'ı değil.
 * İkisi de yalnız kapıyı geçirir; yetkiyi uç yeniden denetler.
 *
 * Not: Bu, tek kullanıcılı/tek anahtarlı bir kapıdır; gerçek çok kullanıcılı
 * yetkilendirme (rol/SSO/MFA) için kurumsal kimlik doğrulama gereklidir.
 */

const TOKEN = process.env.ACCESS_TOKEN ?? "";

export const ACCESS_COOKIE = "atik_session";

export const accessEnabled = () => TOKEN.length > 0;

/** Sabit zamanlı karşılaştırma (uzunluk farkı gizlenmez). */
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function checkToken(token: string): boolean {
  return accessEnabled() && safeEqual(token, TOKEN);
}

/**
 * Kendi anahtarıyla çağrılan uçlar. Listede olmayan uçta makine anahtarı kapıyı
 * açmaz: demo modunda kapı tek korumadır, `CRON_SECRET` bütün API'yi açmamalı.
 * `tests/access-gate.test.ts` listeyi uçların kaynağıyla karşılaştırır.
 */
export const MACHINE_ENDPOINTS: Readonly<Record<string, { header: "authorization" | "x-api-key"; env: string }>> = {
  "/api/admin/keyring/rotate-sweep": { header: "authorization", env: "CRON_SECRET" },
  "/api/ai/registry/rollback": { header: "authorization", env: "CRON_SECRET" },
  "/api/audit/archive/sweep": { header: "authorization", env: "CRON_SECRET" },
  "/api/audit/archive/worm": { header: "authorization", env: "CRON_SECRET" },
  "/api/his/results/sweep": { header: "authorization", env: "CRON_SECRET" },
  "/api/his/mwl/sweep": { header: "authorization", env: "CRON_SECRET" },
  "/api/notifications/outbox/retry": { header: "authorization", env: "CRON_SECRET" },
  "/api/cohorts/schedule/sweep": { header: "authorization", env: "CRON_SECRET" },
  "/api/notifications/sweep": { header: "authorization", env: "CRON_SECRET" },
  "/api/reports/peer-assignments/sweep": { header: "authorization", env: "CRON_SECRET" },
  "/api/dicomweb/studies": { header: "x-api-key", env: "INGEST_API_KEY" },
  "/api/his/adt": { header: "x-api-key", env: "HIS_API_KEY" },
  "/api/his/fhir": { header: "x-api-key", env: "HIS_API_KEY" },
  "/api/his/mpps": { header: "x-api-key", env: "HIS_API_KEY" },
  "/api/his/orders": { header: "x-api-key", env: "HIS_API_KEY" },
  "/api/his/results": { header: "x-api-key", env: "HIS_API_KEY" },
  "/api/his/oru": { header: "x-api-key", env: "HIS_API_KEY" },
  "/api/his/fhir/report": { header: "x-api-key", env: "HIS_API_KEY" },
  "/api/metrics": { header: "authorization", env: "METRICS_TOKEN" },
};

const bearer = (value: string | null) => (value ?? "").replace(/^Bearer\s+/i, "").trim();

/** İstek, çağırdığı ucun kendi anahtarını doğru taşıyor mu? */
function hasMachineKey(req: NextRequest, env: Record<string, string | undefined> = process.env): boolean {
  const rule = MACHINE_ENDPOINTS[req.nextUrl.pathname];
  const expected = rule ? (env[rule.env] ?? "").trim() : "";
  if (!rule || !expected) return false;
  const given = req.headers.get(rule.header);
  return safeEqual(rule.header === "authorization" ? bearer(given) : (given ?? ""), expected);
}

/** Kapı açık mı? Kanıtlar: ACCESS_TOKEN (başlık/çerez), imzalı oturum, ucun kendi anahtarı. */
export function checkAccess(req: NextRequest): boolean {
  if (!accessEnabled()) return true;
  const auth = req.headers.get("authorization");
  if (auth?.startsWith("Bearer ") && checkToken(auth.slice(7).trim())) return true;
  if (checkToken(req.cookies.get(ACCESS_COOKIE)?.value ?? "")) return true;
  return verifySessionCookie(req.cookies.get(SESSION_COOKIE)?.value) !== null || hasMachineKey(req);
}
