import { createHash } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import type { Role, UserInfo } from "@/lib/types";
import { sessionFromRequest } from "./session";
import { checkSession } from "./sessionStore";
import { activeOrgForSession, listMemberships } from "./membershipRepo";
import { effectiveRole } from "@/lib/membership";
import { dbDownRecently, markDbDown } from "./dbGuard";
import { can } from "@/lib/rbac";
import { metricsRegistry } from "@/lib/metricsRegistry";
import { authPosture } from "@/lib/authPosture";

/**
 * KİMLİK DOĞRULAMA KATMANI.
 *
 * İki mod vardır:
 *  - `demo` (varsayılan): oturum çerezinde kullanıcı yoksa id=1 "operatör" profiline
 *    düşülür (ACCESS_TOKEN kapısı access.ts'te hâlâ geçerliyse kapıyı onun belirler).
 *  - `hesap` (AUTH_MODE=hesap): her istek geçerli bir oturum çerezine ve etkin hesaba
 *    sahip olmalıdır; oturum yoksa 401 döner.
 *
 * `authorize(req, roles)` gerçekten rol kontrolü yapar: verilen rollerden biri
 * kullanıcının rolüne uymalı; "yonetici" her role yetişir. Geçemeyen istek 403 döner.
 */
export const OPERATOR_ID = 1;

const FALLBACK: UserInfo = {
  id: OPERATOR_ID,
  username: "operator",
  fullName: "Radyolog",
  title: "Uzm. Dr.",
  regNo: "",
  role: "yonetici",
};

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/**
 * Kimlik her zaman oturum gerektiriyor mu?
 *
 * `AUTH_MODE=hesap` **veya** `REQUIRE_ACCOUNT_AUTH=1` (w-audit). Değer büyük/
 * küçük harf duyarsız okunur; tanınmayan değer demo sayılır ama sağlık
 * ekranında **kritik** görünür (sessiz yapılandırma hatası olmaz).
 */
export function authRequired(): boolean {
  return authPosture(process.env).requiresSession;
}

let ensured = false;

/** Operatör profili satırını (id=1) garanti eder; atama gibi yabancı anahtarlar buna bağlıdır. */
async function ensureOperator(): Promise<void> {
  if (ensured) return;
  // Veritabanı erişilemezse buraya hiç girmeyiz: hata sayfayı düşürmesin,
  // çağıran demo profiliyle (FALLBACK) devam eder. `ensured` yalnız gerçek
  // yazma başarılı olduğunda işaretlenir; DB gelince yeniden denenir.
  if (dbDownRecently()) return;
  try {
    await db
      .insert(users)
      .values({
        id: OPERATOR_ID,
        username: FALLBACK.username,
        passwordHash: "-", // parolasız demo satırı
        fullName: FALLBACK.fullName,
        title: FALLBACK.title,
        regNo: FALLBACK.regNo,
        role: "yonetici",
      })
      .onConflictDoNothing();
    ensured = true;
  } catch (e) {
    markDbDown(e);
  }
}

function toUserInfo(r: {
  id: number;
  username: string;
  fullName: string;
  title: string;
  regNo: string;
  role: string;
}): UserInfo {
  return { id: r.id, username: r.username, fullName: r.fullName, title: r.title, regNo: r.regNo, role: r.role as Role };
}

/** Etkin kullanıcıyı id ile okur; yok/pasifse null. */
export async function getUserById(id: number | null): Promise<UserInfo | null> {
  if (!id) return null;
  // Veritabanı yeni hata verdiyse denemeden dön (sayfa asılı kalmasın).
  if (dbDownRecently()) return null;
  try {
    const r = (
      await db
        .select({ id: users.id, username: users.username, fullName: users.fullName, title: users.title, regNo: users.regNo, role: users.role, active: users.active })
        .from(users)
        .where(eq(users.id, id))
        .limit(1)
    )[0];
    return r && r.active ? toUserInfo(r) : null;
  } catch (e) {
    markDbDown(e);
    return null;
  }
}

/**
 * Geçerli kullanıcıyı döndürür.
 *  - oturum varsa ve hesabı etkinse → o kullanıcı;
 *  - oturum yoksa: `hesap` modunda null (kapı 401 verir), demo modunda operatör profili.
 */
export async function getCurrentUser(sessionUid?: number | null): Promise<UserInfo | null> {
  if (sessionUid != null) {
    // Veritabanı yeni hata verdiyse hiç denemeden dön (sayfa asılı kalmasın).
    if (dbDownRecently()) return null;
    return getUserById(sessionUid);
  }
  if (authRequired()) {
    // Hesap modunda oturumsuz istek kabul edilmez.
    return null;
  }
  try {
    await ensureOperator();
    return (await getUserById(OPERATOR_ID)) ?? FALLBACK;
  } catch (e) {
    markDbDown(e);
    return FALLBACK;
  }
}

/**
 * İstekteki oturum çerezinden kullanıcıyı döndürür.
 *
 * Sunucu taraflı oturum kaydı varsa **iptal/süre sonu** da denetlenir: yönetici
 * bir oturumu kapattığında imzalı çerez hâlâ geçerli olsa bile istek reddedilir.
 */
export async function currentUser(req: NextRequest): Promise<UserInfo | null> {
  const payload = sessionFromRequest(req);
  if (!payload) return getCurrentUser(null);
  let org = "";
  if (payload.sid) {
    const check = await checkSession(payload.sid, payload.uid);
    if (!check.ok) return null;
    // Çoklu üyelik: etkin kurum oturumda tutulur; rol **üyelikten** gelir.
    org = await activeOrgForSession(payload.sid);
  }
  const user = await getCurrentUser(payload.uid);
  if (!user || !org) return user;
  const { memberships } = await listMemberships(user.id);
  const role = effectiveRole(user.role, memberships, org);
  // Üyelikten çıkarılmışsa taban role dönülür (kilitlenme yok, yetki artmaz).
  return role === user.role ? { ...user, org } : { ...user, role, org };
}

/** İsteğin oturum kimliği (iptal etmek / "bu cihaz" işareti için). */
export function requestSessionId(req: NextRequest): string | null {
  return sessionFromRequest(req)?.sid ?? null;
}

export async function updateOperator(p: { fullName?: string; title?: string; regNo?: string }): Promise<UserInfo> {
  await ensureOperator();
  const set: Record<string, string> = {};
  if (typeof p.fullName === "string") set.fullName = p.fullName.trim().slice(0, 120) || FALLBACK.fullName;
  if (typeof p.title === "string") set.title = p.title.trim().slice(0, 60);
  if (typeof p.regNo === "string") set.regNo = p.regNo.trim().slice(0, 40);
  if (Object.keys(set).length > 0) await db.update(users).set(set).where(eq(users.id, OPERATOR_ID));
  return (await getUserById(OPERATOR_ID)) ?? FALLBACK;
}

/** Okuma yöntemleri: salt-okunur rol kısıtı bunlara uygulanmaz. */
const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Salt-okunur rolün (arator) kendi hesabına dokunan yazma uçları. Bunlar klinik
 * kayıt üretmez: kendi parolası, TOTP'si, tercihleri, bildirim işaretleri ve
 * oturum kapatma.
 */
const SELF_SERVICE_PREFIXES = ["/api/profile", "/api/auth/", "/api/notifications", "/api/preferences"];

const selfServicePath = (pathname: string): boolean => SELF_SERVICE_PREFIXES.some((p) => pathname.startsWith(p));

/**
 * Rol denetimi. `roles` boşsa yalnız oturum/sistem varlığı aranır (demo'da operatör).
 * "yonetici" her isteğe yetişir; diğer rollerden biri seçili olmalı.
 *
 * **Salt-okunur kapısı:** rol listesi belirtilmemiş bir **yazma** isteğinde
 * `study.write` izni olmayan rol (arator, tanınmayan rol) 403 alır. Böylece
 * yeni bir yazma ucu eklenirken rol listesi unutulsa bile salt-okunur rol
 * kendiliğinden korunur; kendi hesap işlemleri (SELF_SERVICE_PREFIXES) hariçtir.
 */
export async function authorize(
  req: NextRequest,
  roles?: Role[]
): Promise<{ user: UserInfo } | { error: NextResponse }> {
  const started = performance.now();
  const result = await authorizeDecision(req, roles);
  recordAuthMetric(req, result, performance.now() - started);
  return result;
}

/**
 * Yetki kararının kendisi. Ölçüm ayrı sarmalayıcıda: karar mantığı değişmeden
 * kalır, metrik kaydı isteği asla bozmaz (kayıt kendi içinde yutulur).
 */
async function authorizeDecision(
  req: NextRequest,
  roles?: Role[]
): Promise<{ user: UserInfo } | { error: NextResponse }> {
  const user = await currentUser(req);
  if (!user) return { error: NextResponse.json({ error: "Oturum gerekli" }, { status: 401 }) };
  const explicitRoles = !!(roles && roles.length > 0);
  if (!explicitRoles && !READ_METHODS.has(req.method) && !can(user.role, "study.write")) {
    const pathname = req.nextUrl?.pathname ?? "";
    if (!selfServicePath(pathname)) {
      return {
        error: NextResponse.json(
          { error: "Salt okunur rol bu işlemi yapamaz (yazma izni yok)." },
          { status: 403 }
        ),
      };
    }
  }
  if (roles && roles.length > 0) {
    if (user.role !== "yonetici" && !roles.includes(user.role)) {
      return { error: NextResponse.json({ error: "Bu işlem için yetkiniz yok" }, { status: 403 }) };
    }
  }
  return { user };
}

/** Yetki kararını metrik kayıt defterine yazar (rota + sonuç + rol + kurum). */
function recordAuthMetric(
  req: NextRequest,
  result: { user: UserInfo } | { error: NextResponse },
  elapsedMs: number,
): void {
  try {
    const route = req.nextUrl?.pathname ?? "";
    if ("error" in result) {
      const status = result.error.status;
      metricsRegistry().recordAuth({
        route,
        outcome: status === 401 ? "oturum-yok" : "yetki-yok",
        seconds: elapsedMs / 1000,
      });
      return;
    }
    metricsRegistry().recordAuth({
      route,
      outcome: "ok",
      role: result.user.role,
      tenant: result.user.org,
      seconds: elapsedMs / 1000,
    });
  } catch {
    /* metrik kaydı yetkilendirmeyi bozmaz */
  }
}
