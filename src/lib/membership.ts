/**
 * Çoklu üyelik (f-kimlik-rbac kalanı) — **saf politika**.
 *
 * Neden: bir hekim birden çok kurumda (ör. Trabzon eğitim-araştırma + özel
 * görüntüleme merkezi) farklı rollerle çalışabilir. Tek `users.role` alanı bu
 * durumda ya fazla yetki verir (her yerde yönetici) ya da hekimi kilitler.
 * Bu modül üyeliği (kurum → rol) tanımlar; **hangi** üyeliğin etkin olduğu
 * oturumda saklanır ve `authorize()` etkin üyeliğin rolünü kullanır.
 *
 * Sınır: karar üretir, veritabanına/oturuma yazmaz (bkz. `server/membershipRepo`).
 * Kimlik doğrulama ve rol yükseltmesi burada **yapılmaz** — üyelik ataması
 * yönetici ya da IdP grup iddiasıyla yapılır.
 */
import { isRole } from "./rbac";
import type { Role } from "./types";

/** Üyeliğin nereden geldiği (denetim/arayüz için; yetki farkı yaratmaz). */
export type MembershipSource = "yerel" | "ldap" | "oidc";

export interface Membership {
  /** Kurum kodu: küçük harf, `[a-z0-9._-]`, 2–32 karakter (ör. `trabzon-eah`). */
  org: string;
  role: Role;
  source: MembershipSource;
}

export const ORG_PATTERN = /^[a-z0-9][a-z0-9._-]{0,30}[a-z0-9]$/;

const SOURCES: readonly MembershipSource[] = ["yerel", "ldap", "oidc"];

/** Kurum kodunu normalleştirir: kırpar, küçük harfe indirir, boşlukları `-` yapar. */
export function normalizeOrg(value: unknown): string {
  const v = String(value ?? "").trim().toLowerCase().replace(/\s+/g, "-").replace(/[^a-z0-9._-]/g, "");
  return v.length <= 32 ? v : "";
}

/** Geçerli kurum kodu mu? (2–32 karakter; baş/son `_ . -` olamaz.) */
export function isOrgCode(value: unknown): boolean {
  const v = String(value ?? "");
  return v === normalizeOrg(v) && ORG_PATTERN.test(v);
}

/**
 * Ham (DB/istek) veriden üyelik listesi üretir.
 *
 * Kurallar:
 *  - geçersiz kurum/rol **atılmaz**, `invalid` altında raporlanır (sessiz yutma yok);
 *  - aynı kurum birden çok kez gelirse **ilk kayıt** kazanır, tekrar `invalid`e düşer;
 *  - kaynak bilinmiyorsa `yerel` sayılır.
 */
export function normalizeMemberships(input: unknown): { memberships: Membership[]; invalid: string[] } {
  const rows = Array.isArray(input) ? input : [];
  const out: Membership[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (!row || typeof row !== "object") {
      invalid.push("nesne-değil");
      continue;
    }
    const r = row as Record<string, unknown>;
    const org = normalizeOrg(r.org);
    if (!isOrgCode(org)) {
      invalid.push(`kurum:${String(r.org ?? "").slice(0, 24)}`);
      continue;
    }
    if (!isRole(r.role)) {
      invalid.push(`${org}:rol:${String(r.role ?? "").slice(0, 16)}`);
      continue;
    }
    if (seen.has(org)) {
      invalid.push(`tekrar:${org}`);
      continue;
    }
    seen.add(org);
    const rawSource = String(r.source ?? "").trim().toLowerCase();
    const source = (SOURCES as readonly string[]).includes(rawSource) ? (rawSource as MembershipSource) : "yerel";
    out.push({ org, role: r.role, source });
  }
  return { memberships: out, invalid };
}

export function membershipFor(memberships: readonly Membership[], org: string | null | undefined): Membership | null {
  const o = normalizeOrg(org);
  if (!o) return null;
  return memberships.find((m) => m.org === o) ?? null;
}

/** Oturumdaki etkin kurumun üyeliği; kurum yok/üyelikten çıkılmışsa `null`. */
export function activeMembership(memberships: readonly Membership[], activeOrg: string | null | undefined): Membership | null {
  return membershipFor(memberships, activeOrg);
}

/**
 * Etkin rol: geçerli üyelik varsa **onun rolü**, yoksa hesabın taban rolü.
 *
 * Neden taban role düşülüyor: üyelikten çıkarılan ya da kurumu kapatılan
 * kullanıcı oturumunda kalabilir; burada reddetmek onu iş yapamaz hale getirirdi.
 * Yetki **artmaz** — taban rol hesabın kendi rolüdür, üyelik rolü ondan
 * bağımsız olarak yönetici tarafından atanır.
 */
export function effectiveRole(baseRole: string | null | undefined, memberships: readonly Membership[], activeOrg: string | null | undefined): Role {
  const m = activeMembership(memberships, activeOrg);
  if (m) return m.role;
  return isRole(baseRole) ? baseRole : "arator";
}

/**
 * Girişte kendiliğinden etkinleşecek kurum. Tek üyeliği olan kullanıcı için seçilecek
 * başka kurum yoktur; seçim beklenirse boş liste görür ve kayıt yapamaz. Birden çok
 * üyelikte tahmin edilmez.
 *
 * Etkin rol üyelikten geldiği için, taban rolü yönetici olup kurumda daha dar rolü
 * olan hesap otomatik geçirilmez: her girişte yönetim yetkisini kaybederdi.
 */
export function defaultActiveOrg(baseRole: string | null | undefined, memberships: readonly Membership[]): string {
  const only = memberships.length === 1 ? memberships[0] : undefined;
  if (!only) return "";
  return baseRole === "yonetici" && only.role !== "yonetici" ? "" : only.org;
}

/** Kurum değiştirme kararı: yalnız **üye olunan** kuruma geçilebilir. */
export function canSwitch(memberships: readonly Membership[], org: string | null | undefined):
  | { ok: true; membership: Membership }
  | { ok: false; reason: string } {
  const o = normalizeOrg(org);
  if (!isOrgCode(o)) return { ok: false, reason: "Geçersiz kurum kodu (2–32 karakter, küçük harf)." };
  const m = membershipFor(memberships, o);
  if (!m) return { ok: false, reason: "Bu kurumda üyeliğiniz yok." };
  return { ok: true, membership: m };
}

/**
 * IdP grup iddialarından üyelik üretir.
 *
 * Biçim: `<önek>:<kurum>:<rol>`, ör. `atik:trabzon-eah:radyolog`. Önek
 * varsayılan `atik` (`SSO_MEMBERSHIP_PREFIX` ile değiştirilir). Eşleşmeyen her
 * grup `ignored` altında **döner** (yanlış grup yapılandırması sessiz kalmasın);
 * grup metni kırpılır, denetime yazılmaz.
 */
export function parseMembershipGroups(
  groups: readonly string[],
  prefix = "atik"
): { memberships: Membership[]; ignored: string[] } {
  const p = String(prefix ?? "").trim().toLowerCase() || "atik";
  const memberships: Membership[] = [];
  const ignored: string[] = [];
  for (const raw of groups) {
    const g = String(raw ?? "").trim();
    const parts = g.split(":");
    if (parts.length !== 3 || parts[0]?.toLowerCase() !== p) {
      ignored.push(g.slice(0, 80));
      continue;
    }
    const org = normalizeOrg(parts[1]);
    const role = String(parts[2] ?? "").trim().toLowerCase();
    if (!isOrgCode(org) || !isRole(role)) {
      ignored.push(g.slice(0, 80));
      continue;
    }
    if (memberships.some((m) => m.org === org && m.role === role)) {
      ignored.push(`tekrar:${g.slice(0, 60)}`);
      continue;
    }
    memberships.push({ org, role, source: "oidc" });
  }
  return { memberships, ignored };
}

/** Arayüz metni: "trabzon-eah · Radyolog". */
export function membershipSummary(org: string, role: string): string {
  const label: Record<string, string> = {
    yonetici: "Yönetici",
    radyolog: "Radyolog",
    teknisyen: "Teknisyen",
    arator: "Araştırmacı",
  };
  return `${normalizeOrg(org) || "—"} · ${label[role] ?? "bilinmeyen rol"}`;
}
