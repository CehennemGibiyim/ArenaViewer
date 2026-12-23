import { NextRequest, NextResponse } from "next/server";
import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import { audit } from "@/lib/server/audit";
import { authorize, requestSessionId } from "@/lib/server/auth";
import { revokeAllForUser } from "@/lib/server/sessionStore";
import { checkPasswordStrength, findAccountByUsername, makePasswordHash } from "@/lib/server/accounts";
import { getUserEmail, setUserEmail } from "@/lib/server/emailIdentityRepo";
import { listMemberships, removeMembership, setMembership } from "@/lib/server/membershipRepo";
import { isOrgCode, normalizeOrg } from "@/lib/membership";
import { tenantConfig } from "@/lib/tenant";
import { maskEmail } from "@/lib/emailIdentity";
import type { Role } from "@/lib/types";

export const dynamic = "force-dynamic";

const ROLES: Role[] = ["yonetici", "radyolog", "teknisyen", "arator"];

/** Kimlik bilgilerini asla döndürmez. */
const safeUser = (u: typeof users.$inferSelect) => ({
  id: u.id,
  username: u.username,
  fullName: u.fullName,
  title: u.title,
  regNo: u.regNo,
  role: u.role,
  active: u.active,
  twoFactorEnabled: u.twoFactorEnabled,
  lastLoginAt: u.lastLoginAt,
  /** Kurumsal dizin (LDAP/AD) bağlantısı: parola yerel değil, dizinde. */
  ldap: !!u.ldapDn,
  ldapDn: u.ldapDn || "",
});

export async function GET(req: NextRequest) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;
  const rows = await db.select().from(users).orderBy(desc(users.id));
  // E-posta **çözülüp maskelenir**; tam adres istemciye hiç gitmez.
  const withEmail = await Promise.all(
    rows.map(async (u) => {
      const email = await getUserEmail(u.id).catch(() => "");
      // Üyelikler: yönetici kimin hangi kurumda hangi rolde olduğunu görsün.
      const { memberships } = await listMemberships(u.id).catch(() => ({ memberships: [] }));
      return {
        ...safeUser(u),
        emailMasked: email ? maskEmail(email) : "",
        memberships: memberships.map((m) => ({ org: m.org, role: m.role, source: m.source })),
      };
    })
  );
  return NextResponse.json({ users: withEmail });
}

export async function POST(req: NextRequest) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;
  const b = (await req.json().catch(() => null)) as {
    username?: string;
    fullName?: string;
    title?: string;
    regNo?: string;
    role?: string;
    password?: string;
    email?: string;
  } | null;
  const username = (b?.username ?? "").trim().toLocaleLowerCase("tr-TR");
  const fullName = (b?.fullName ?? "").trim();
  if (!/^[a-z0-9._-]{3,40}$/.test(username)) return NextResponse.json({ error: "Kullanıcı adı 3–40 karakter ve yalnız küçük harf/rakam/._- içermeli." }, { status: 400 });
  if (fullName.length < 3) return NextResponse.json({ error: "Ad soyad gerekli (en az 3 karakter)." }, { status: 400 });
  const role = (ROLES.includes(b?.role as Role) ? b?.role : "radyolog") as Role;
  const strength = checkPasswordStrength(b?.password ?? "", b?.username ?? "");
  if (!strength.ok) return NextResponse.json({ error: strength.reason }, { status: 400 });
  if (await findAccountByUsername(username)) return NextResponse.json({ error: "Bu kullanıcı adı zaten var." }, { status: 409 });

  const ins = await db
    .insert(users)
    .values({
      username,
      passwordHash: makePasswordHash(b?.password ?? ""),
      fullName: fullName.slice(0, 120),
      title: (b?.title ?? "").slice(0, 60),
      regNo: (b?.regNo ?? "").slice(0, 40),
      role,
      active: true,
    })
    .returning({ id: users.id });
  // İzolasyon açıkken üyeliksiz hesap hiçbir çalışma göremez: yeni kullanıcı,
  // hesabı açan yöneticinin etkin kurumuna eklenir (Kurum sütunundan değiştirilir).
  const org = tenantConfig().enabled ? normalizeOrg(a.user.org) : "";
  const joined = isOrgCode(org) && (await setMembership(ins[0].id, org, role));
  if (typeof b?.email === "string" && b.email.trim()) {
    const setEmail = await setUserEmail(ins[0].id, b.email);
    if (!setEmail.ok) {
      await audit(a.user, "user.email_rejected", "user", ins[0].id, { username });
      return NextResponse.json({ ok: true, id: ins[0].id, emailWarning: setEmail.error });
    }
  }
  await audit(a.user, "user.create", "user", ins[0].id, { username, role, org: joined ? org : "" });
  return NextResponse.json({ ok: true, id: ins[0].id, org: joined ? org : "" });
}

export async function PATCH(req: NextRequest) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;
  const b = (await req.json().catch(() => null)) as {
    id?: number;
    role?: string;
    active?: boolean;
    fullName?: string;
    title?: string;
    regNo?: string;
    password?: string;
    unlinkLdap?: boolean;
    /** E-posta ata (`""`/null = kaldır). Adres şifreli saklanır, maskeli görünür. */
    email?: string | null;
    /** Çoklu üyelik: kurum/rol ata (aynı kurumda rol güncellenir). */
    membership?: { org?: string; role?: string };
    /** Çoklu üyelik: kurumdan çıkar. */
    membershipRemove?: string;
  } | null;
  if (!b?.id) return NextResponse.json({ error: "id gerekli" }, { status: 400 });
  const cur = (await db.select().from(users).where(eq(users.id, b.id)).limit(1))[0];
  if (!cur) return NextResponse.json({ error: "Kullanıcı bulunamadı" }, { status: 404 });

  const set: Record<string, unknown> = {};
  if (typeof b.fullName === "string" && b.fullName.trim()) set.fullName = b.fullName.trim().slice(0, 120);
  if (typeof b.title === "string") set.title = b.title.trim().slice(0, 60);
  if (typeof b.regNo === "string") set.regNo = b.regNo.trim().slice(0, 40);
  if (b.role && ROLES.includes(b.role as Role)) set.role = b.role;
  if (typeof b.active === "boolean") set.active = b.active;
  if (typeof b.password === "string" && b.password) {
    const strength = checkPasswordStrength(b.password, cur.username);
    if (!strength.ok) return NextResponse.json({ error: strength.reason }, { status: 400 });
    set.passwordHash = makePasswordHash(b.password);
  }
  // E-posta: yalnız açıkça gönderildiğinde değişir (undefined = dokunma).
  let emailOutcome: { ok: true; masked: string } | { ok: false; error: string } | null = null;
  if (b.email !== undefined) {
    emailOutcome = await setUserEmail(cur.id, b.email === null ? null : String(b.email));
    if (!emailOutcome.ok) return NextResponse.json({ error: emailOutcome.error }, { status: 409 });
  }
  // Dizin bağlantısını çözme: yalnız açık istekle (hesap yerel parolaya döner).
  if (b.unlinkLdap === true && cur.ldapDn) set.ldapDn = "";

  // ── Çoklu üyelik (f-kimlik-rbac) ────────────────────────────────────────
  // Üyelik yalnız yönetici tarafından atanır; kullanıcı kendi rolünü yükseltemez.
  let membershipAction: { kind: "set"; org: string; role: string } | { kind: "remove"; org: string } | null = null;
  if (b.membership) {
    const org = normalizeOrg(b.membership.org);
    const role = String(b.membership.role ?? "");
    if (!isOrgCode(org)) return NextResponse.json({ error: "Geçersiz kurum kodu (2–32 karakter, küçük harf)." }, { status: 400 });
    if (!ROLES.includes(role as Role)) return NextResponse.json({ error: "Geçersiz rol" }, { status: 400 });
    membershipAction = { kind: "set", org, role };
  } else if (b.membershipRemove !== undefined) {
    const org = normalizeOrg(b.membershipRemove);
    if (!isOrgCode(org)) return NextResponse.json({ error: "Geçersiz kurum kodu" }, { status: 400 });
    membershipAction = { kind: "remove", org };
  }
  if (Object.keys(set).length === 0 && !emailOutcome && !membershipAction) {
    return NextResponse.json({ error: "Değişiklik yok" }, { status: 400 });
  }

  // Son yöneticiyi pasif yapma/kaldırma: hesap modunda kilitlenmeyi önler.
  if ((set.active === false || set.role !== undefined) && cur.role === "yonetici") {
    const others = await db.select({ id: users.id }).from(users).where(eq(users.active, true));
    const admins = await db.select({ id: users.id, role: users.role }).from(users);
    const activeAdmins = admins.filter((x) => x.role === "yonetici" && others.some((o) => o.id === x.id));
    if (activeAdmins.length <= 1 && activeAdmins.some((x) => x.id === cur.id)) {
      return NextResponse.json({ error: "Son etkin yöneticiyi pasif yapamaz ya da rolünü değiştiremezsiniz." }, { status: 409 });
    }
  }

  const passwordChanged = typeof set.passwordHash === "string";
  // Yalnız e-posta/üyelik gönderildiğinde `set` boş kalır; drizzle boş `set` ile
  // hata fırlatır (500). Güncellenecek alan yoksa sorgu atlanır — e-posta ve
  // üyelik kendi depolarında zaten yazıldı, yanıt yine başarılı döner.
  if (Object.keys(set).length > 0) {
    await db.update(users).set(set).where(eq(users.id, cur.id));
  }
  // Yönetici parola atadıysa hedefin açık oturumları iptal edilir (çalınmış
  // oturum eski parolayla hayatta kalmasın). Yönetici kendine atıyorsa kendi
  // oturumu korunur.
  let revoked = 0;
  if (passwordChanged) {
    revoked = await revokeAllForUser(cur.id, cur.id === a.user.id ? requestSessionId(req) ?? undefined : undefined);
  }
  // Üyelik yazımı hesap güncellemesinden sonra: ikisi de başarısızsa tutarlı kalır.
  if (membershipAction?.kind === "set") {
    const done = await setMembership(cur.id, membershipAction.org, membershipAction.role, "yerel");
    if (!done) return NextResponse.json({ error: "Üyelik yazılamadı (şema uygulanmamış olabilir)." }, { status: 409 });
  } else if (membershipAction?.kind === "remove") {
    const done = await removeMembership(cur.id, membershipAction.org);
    if (!done) return NextResponse.json({ error: "Üyelik kaldırılamadı." }, { status: 409 });
  }

  const fields = Object.keys(set).map((k) => (k === "passwordHash" ? "password" : k));
  if (emailOutcome) fields.push("email");
  if (membershipAction) fields.push(membershipAction.kind === "set" ? `membership:${membershipAction.org}` : `membership-:${membershipAction.org}`);
  await audit(a.user, "user.update", "user", cur.id, {
    fields,
    ...(emailOutcome ? { email: emailOutcome.masked || "" } : {}),
    revokedSessions: revoked,
  });
  return NextResponse.json({ ok: true });
}
