import { eq, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import type { Role } from "@/lib/types";
import { getAccountById, type AccountRecord } from "./accounts";
import { dbDownRecently } from "./dbGuard";
import { LdapConnection } from "./ldapClient";
import {
  buildFilter,
  escapeFilterValue,
  fillTemplate,
  inAdminGroup,
  ldapConfig,
  ldapErrorText,
  type LdapConfig,
} from "./ldap";
import { sanitizeUsername } from "./usernames";
import { ensureLdapColumn } from "./ldapSchema";

/**
 * LDAP / Active Directory ile kimlik doğrulama ve hesap eşleme.
 *
 * İki çalışma biçimi:
 *
 *   A) **Arama modu** (`LDAP_BIND_DN` dolu — AD için tipik):
 *      1. Servis hesabıyla bind → kullanıcıyı `LDAP_USER_FILTER` ile ara
 *         (DN + ad + e-posta + gruplar)
 *      2. Kullanıcının **kendi DN'i ve parolasıyla** yeniden bind → parola
 *         yalnız dizinde doğrulanır, uygulamada saklanmaz.
 *
 *   B) **Şablon modu** (`LDAP_USER_DN_TEMPLATE` dolu): DN doğrudan şablondan
 *      üretilir ve bind edilir; gruplar (girişi engellemeden) okunmaya çalışılır.
 *      Servis hesabı ve parolası gerekmez — OpenLDAP kurulumlarında yaygın.
 *
 * Hesap eşleme sırası (`resolveLdapAccount`):
 *   1. `users.ldap_dn` birebir eşleşmesi
 *   2. Aynı kullanıcı adına sahip ve henüz bir dizin kimliğine bağlı OLMAYAN
 *      hesap (devralma; başka bir DN'e bağlıysa reddedilir)
 *   3. `LDAP_AUTO_PROVISION` açıksa yeni hesap, kapalıysa reddet
 *   4. Yönetici grubu üyeliği rolü **yükseltir**; otomatik düşürme yapılmaz.
 *
 * GÜVENLİK: boş parola hiç ağa çıkmadan reddedilir (LDAP'te boş parolalı
 * simple bind "unauthenticated bind" sayılabilir ve bazı sunucular başarı döner).
 */
export interface LdapIdentity {
  username: string;
  fullName: string;
  email: string;
  dn: string;
  groups: string[];
  role: Role;
}

export type LdapOutcome =
  | { ok: true; account: AccountRecord; created: boolean; linked: boolean; roleUpgraded: boolean; dn: string; groups: string[] }
  | { ok: false; reason: "kapali" | "bicim" | "kimlik" | "hesap" | "sunucu"; detail?: string };

const first = (v: string[] | undefined): string => (v && v.length ? v[0] : "");

/** DN'i normalize eder: karşılaştırma ve saklama için küçük harf/trim. */
export const normalizeDn = (dn: string): string => (dn ?? "").trim().toLowerCase();

async function findAccountByLdapDn(dn: string): Promise<AccountRecord | null> {
  if (!dn || dbDownRecently()) return null;
  const row = (await db.select({ id: users.id }).from(users).where(eq(users.ldapDn, dn)).limit(1))[0];
  return row ? getAccountById(row.id) : null;
}

/**
 * Kullanıcı adı üretir: taban ad boşta değilse `.ldap`, `.ldap2` … ekleri
 * denenir (var olan yerel hesabın üzerine yazılmaz).
 */
async function uniqueUsername(base: string): Promise<string> {
  const clean = (sanitizeUsername(base) || "ldap").slice(0, 34);
  for (let i = 0; i < 20; i++) {
    const candidate = (i === 0 ? clean : `${clean}.ldap${i === 1 ? "" : i}`).slice(0, 40);
    const hit = await db.select({ id: users.id }).from(users).where(eq(users.username, candidate)).limit(1);
    if (!hit.length) return candidate;
  }
  return `${clean.slice(0, 30)}.${Date.now().toString(36).slice(-6)}`;
}

/**
 * Dizin kimliğini uygulama hesabına çözer.
 * Başarısızlık `Error` olarak fırlatılır; çağıran `ldapAuthenticate` nedeni
 * sınıflandırır (kullanıcıya "hesap" olarak döner).
 */
export async function resolveLdapAccount(
  ident: LdapIdentity,
  opts: { autoProvision: boolean }
): Promise<{ account: AccountRecord; created: boolean; linked: boolean; roleUpgraded: boolean }> {
  // Sütun yoksa dizin hesaplaması yapılamaz → sessizce yerel girişe düşmesin,
  // açık hata ver (çağıran "hesap" olarak raporlar, audit'e yazılır).
  if (!(await ensureLdapColumn())) throw new Error("Dizin şeması hazır değil (users.ldap_dn) — veritabanı erişilemiyor");
  let acc = await findAccountByLdapDn(ident.dn);
  let created = false;
  let linked = false;

  if (!acc) {
    const row = (
      await db.select({ id: users.id, ldapDn: users.ldapDn }).from(users).where(eq(users.username, ident.username)).limit(1)
    )[0];
    if (row) {
      if (row.ldapDn && normalizeDn(row.ldapDn) !== normalizeDn(ident.dn)) {
        throw new Error("Bu kullanıcı adı başka bir dizin kimliğine bağlı");
      }
      if (!row.ldapDn) {
        await db.update(users).set({ ldapDn: normalizeDn(ident.dn) }).where(eq(users.id, row.id));
        linked = true;
      }
      acc = await getAccountById(row.id);
    }
  }

  if (!acc) {
    if (!opts.autoProvision) throw new Error("Bu dizin kimliği için tanımlı hesap yok (LDAP_AUTO_PROVISION=0)");
    const username = await uniqueUsername(ident.username);
    const ins = await db
      .insert(users)
      .values({
        username,
        passwordHash: "-", // parola yalnız dizinde; uygulamada tutulmaz
        fullName: (ident.fullName || username).slice(0, 120),
        title: "",
        regNo: "",
        role: ident.role,
        active: true,
        ldapDn: normalizeDn(ident.dn),
      })
      .returning({ id: users.id });
    acc = await getAccountById(ins[0].id);
    created = true;
  }

  if (!acc) throw new Error("Hesap oluşturulamadı");
  if (!acc.active) throw new Error("Hesap pasif");

  let roleUpgraded = false;
  if (ident.role === "yonetici" && acc.role !== "yonetici") {
    await db.update(users).set({ role: "yonetici" }).where(eq(users.id, acc.id));
    roleUpgraded = true;
  }
  return { account: roleUpgraded ? { ...acc, role: "yonetici" } : acc, created, linked, roleUpgraded };
}

function identityFrom(cfg: LdapConfig, raw: string, dn: string, attrs: Record<string, string[]>, groups: string[]): LdapIdentity {
  const fullName = first(attrs[cfg.attrName.toLowerCase()]) || raw;
  return {
    username: sanitizeUsername(raw),
    fullName: fullName.slice(0, 120),
    email: first(attrs[cfg.attrMail.toLowerCase()]).slice(0, 200),
    dn: normalizeDn(dn),
    groups,
    role: inAdminGroup(groups, cfg.adminGroup) ? "yonetici" : cfg.defaultRole,
  };
}

/** Dizin sunucusunda parola doğrulaması + hesap eşleme. */
/**
 * Dizin sunucusunda parola doğrulaması + hesap eşleme (gerçek DB).
 * Karar mantığı `ldapLogin` içindedir; burası onu varsayılan bağımlılıklarla
 * çağırır — iki kopya mantık yoktur.
 */
export function ldapAuthenticate(rawUsername: string, password: string): Promise<LdapOutcome> {
  return ldapLogin(rawUsername, password);
}

/**
 * Dizin kimliğiyle giriş — UÇ NOKTA/DB BAĞIMSIZ karar katmanı.
 *
 * `(resolve → MFA → DB)` akışını, dizin doğrulaması ile hesap eşlemesini ayırarak
 * test edilebilir kılar: `resolver` verilmezse gerçek `resolveLdapAccount`
 * kullanılır. Kimlik doğrulama kararı (parola doğru mu, boş parola reddi,
 * hata sınıfı) tamamen burada verilir; DB'nin kapalı olması kimlik kararını
 * değiştirmez, yalnız "hesap" adımını etkiler.
 */
export interface LdapLoginDeps {
  /** Dizin kimliğini uygulama hesabına çözer (testte sahte). */
  resolver?: (ident: LdapIdentity, opts: { autoProvision: boolean }) => Promise<{
    account: AccountRecord; created: boolean; linked: boolean; roleUpgraded: boolean;
  }>;
  /** Ortam (testte sahte); varsayılan `process.env`. */
  env?: NodeJS.ProcessEnv;
}

export async function ldapLogin(
  rawUsername: string,
  password: string,
  deps: LdapLoginDeps = {}
): Promise<LdapOutcome> {
  const env = deps.env ?? process.env;
  const cfg = ldapConfig(env);
  if (!cfg) return { ok: false, reason: "kapali" };
  const username = (rawUsername ?? "").trim();
  if (!username || !password) return { ok: false, reason: "bicim" };
  const resolveFn = deps.resolver ?? resolveLdapAccount;

  const conn = new LdapConnection(cfg.url, cfg.timeoutMs);
  try {
    await conn.connect();
    let dn = "";
    let attrs: Record<string, string[]> = {};
    let groups: string[] = [];

    if (cfg.bindDn) {
      const svc = await conn.bind(cfg.bindDn, cfg.bindPassword);
      if (svc.code !== 0) return { ok: false, reason: "sunucu", detail: ldapErrorText(svc.code) };
      const found = await conn.search({
        base: cfg.baseDn,
        filter: buildFilter(cfg.userFilter, username),
        attributes: [cfg.attrName, cfg.attrMail, cfg.attrGroups],
      });
      if (found.code !== 0) return { ok: false, reason: "sunucu", detail: ldapErrorText(found.code) };
      if (!found.entries.length) return { ok: false, reason: "kimlik" };
      if (found.entries.length > 1) {
        return { ok: false, reason: "hesap", detail: "Dizinde bu kullanıcı adına birden çok kayıt var; yöneticinize başvurun." };
      }
      const entry = found.entries[0];
      dn = entry.dn;
      attrs = entry.attrs;
      groups = entry.attrs[cfg.attrGroups.toLowerCase()] ?? [];
      const userBind = await conn.bind(dn, password);
      if (userBind.code !== 0) return { ok: false, reason: "kimlik", detail: ldapErrorText(userBind.code) };
    } else {
      dn = fillTemplate(cfg.userDnTemplate, username);
      const userBind = await conn.bind(dn, password);
      if (userBind.code !== 0) return { ok: false, reason: "kimlik", detail: ldapErrorText(userBind.code) };
      if (cfg.baseDn) {
        try {
          const found = await conn.search({
            base: cfg.baseDn,
            filter: `(&(objectClass=*)(|(uid=${escapeFilterValue(username)})(sAMAccountName=${escapeFilterValue(username)})(distinguishedName=${escapeFilterValue(dn)})))`,
            attributes: [cfg.attrName, cfg.attrMail, cfg.attrGroups],
          });
          if (found.entries.length) {
            attrs = found.entries[0].attrs;
            groups = found.entries[0].attrs[cfg.attrGroups.toLowerCase()] ?? [];
          }
        } catch {
          /* grup bilgisi alınamadı: giriş geçerli, rol varsayılan */
        }
      }
    }

    const ident = identityFrom(cfg, username, dn, attrs, groups);
    const resolved = await resolveFn(ident, { autoProvision: cfg.autoProvision });
    // Gruplar üyelik eşlemesi için döner (`<önek>:<kurum>:<rol>`); denetime yazılmaz.
    return { ok: true, ...resolved, dn: ident.dn, groups: ident.groups.slice(0, 100) };
  } catch (e) {
    const msg = e instanceof Error ? e.message : "bilinmeyen hata";
    if (msg.includes("tanımlı hesap yok") || msg.includes("başka bir dizin") || msg.includes("Hesap pasif") || msg.includes("birden çok")) {
      return { ok: false, reason: "hesap", detail: msg };
    }
    return { ok: false, reason: "sunucu", detail: msg };
  } finally {
    conn.close();
  }
}

/** Dizin kimliğine bağlı hesapların sayısı (Yönetim paneli göstergesi). */
export async function ldapLinkedAccountCount(): Promise<number> {
  if (dbDownRecently()) return 0;
  try {
    const rows = await db.select({ n: sql<number>`count(*)::int` }).from(users).where(ne(users.ldapDn, ""));
    return rows[0]?.n ?? 0;
  } catch {
    return 0;
  }
}
