/**
 * Çoklu üyelik — **uçtan uca yetki** entegrasyon testi (gerçek PostgreSQL).
 *
 * Neden ayrı: `tests/membership.test.ts` politikayı ve depoyu sınar, ama
 * asıl risk **bağlama**dır — `currentUser()` oturumun etkin kurumunu okuyup
 * rolü üyelikten türetmezse ya da `authorize()` bunu yok sayarsa, yetki
 * sessizce taban role döner (yönetici sanılan hesap aslında araştırmacıdır).
 * Bu test gerçek çerez + gerçek oturum kaydı + gerçek DB ile:
 *   1) kurum seçilmeden taban rolün geçerli olduğunu,
 *   2) etkin kurum değişince rolün üyelikten geldiğini (daralma **ve** genişleme),
 *   3) `arator` üyeliğinde yazma ucunun merkezî salt-okunur kapısından 403 aldığını,
 *   4) üyelik kaldırılınca taban role dönüldüğünü (kilitlenme yok)
 * doğrular. Yalnız ayrılmış test veritabanında çalışır.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";

async function main() {
  if (process.env.MEMBERSHIP_INTEGRATION_TEST !== "1" || !process.env.DATABASE_URL) {
    throw new Error("Yalnız ayrılmış test veritabanı için MEMBERSHIP_INTEGRATION_TEST=1 ve DATABASE_URL gerekli.");
  }
  process.env.AUTH_MODE = "hesap";
  process.env.SESSION_SECRET = "ci-only-membership-signing-secret";

  const { db, pool } = await import("../src/db/index");
  const { users } = await import("../src/db/schema");
  const { eq } = await import("drizzle-orm");
  const { hashPassword } = await import("../src/lib/server/passwords");
  const { createSession } = await import("../src/lib/server/sessionStore");
  const { issueSessionCookie, SESSION_COOKIE } = await import("../src/lib/server/session");
  const repo = await import("../src/lib/server/membershipRepo");
  const { currentUser, authorize } = await import("../src/lib/server/auth");

  const username = `uye-${randomUUID()}`;
  let userId: number | undefined;
  try {
    const inserted = await db
      .insert(users)
      .values({ username, passwordHash: hashPassword("Test-parola-2026"), fullName: "Üyelik E2E", role: "radyolog" })
      .returning({ id: users.id });
    userId = inserted[0]!.id;

    const session = await createSession({ userId, ttlMs: 10 * 60_000 });
    assert.ok(session, "oturum kaydı açılmalı (user_sessions şeması uygulanmış olmalı)");
    const cookie = issueSessionCookie(userId, session.id);
    assert.ok(cookie, "imzalı çerez üretilmeli");
    const req = (method: string, path: string) =>
      new NextRequest(`http://localhost${path}`, { method, headers: { cookie: `${SESSION_COOKIE}=${cookie}` } });

    // 1) Üyelik yokken taban rol geçerli
    let who = await currentUser(req("GET", "/api/profile"));
    assert.equal(who?.role, "radyolog", "üyelik yokken taban rol (radyolog) geçerli olmalı");
    assert.equal(who?.org, undefined, "etkin kurum yokken org alanı boş kalmalı");

    // 2) Üyelik tanımla: bir kurumda radyolog, diğerinde araştırmacı
    assert.ok(await repo.setMembership(userId, "trabzon-eah", "radyolog", "yerel"));
    assert.ok(await repo.setMembership(userId, "ankara-onkoloji", "arator", "oidc"));

    // 2a) Kurum seçilmeden taban rol
    who = await currentUser(req("GET", "/api/profile"));
    assert.equal(who?.role, "radyolog", "üyelik olsa da kurum seçilmeden taban rol geçerli");

    // 2b) Araştırmacı kurumuna geçiş → rol DARALIR
    assert.ok(await repo.setActiveOrg(session.id, "ankara-onkoloji"), "etkin kurum yazılmalı");
    who = await currentUser(req("GET", "/api/profile"));
    assert.equal(who?.role, "arator", "etkin kurum araştırmacıysa rol arator olmalı");
    assert.equal(who?.org, "ankara-onkoloji", "etkin kurum kullanıcıya yansımalı");

    // 3) Salt okunur kapısı: arator üyeliğinde yazma ucu 403
    const writeDenied = await authorize(req("POST", "/api/studies"));
    assert.ok("error" in writeDenied, "arator üyeliğinde yazma isteği reddedilmeli");
    if ("error" in writeDenied) assert.equal(writeDenied.error.status, 403, "red kodu 403 olmalı");
    const readAllowed = await authorize(req("GET", "/api/studies"));
    assert.ok(!("error" in readAllowed), "okuma isteği arator üyeliğinde de serbest olmalı");

    // 2c) Hekim kurumuna geçiş → rol GENİŞLER (taban radyolog)
    assert.ok(await repo.setActiveOrg(session.id, "trabzon-eah"));
    who = await currentUser(req("GET", "/api/profile"));
    assert.equal(who?.role, "radyolog", "hekim kurumunda rol radyolog olmalı");
    const writeAllowed = await authorize(req("POST", "/api/studies"));
    assert.ok(!("error" in writeAllowed), "radyolog üyeliğinde yazma isteği geçmeli");

    // 4) Üyelik kaldırılınca: oturumdaki kurum temizlenir, taban role dönülür
    assert.ok(await repo.removeMembership(userId, "trabzon-eah"));
    assert.equal(await repo.activeOrgForSession(session.id), "", "üyelik kaldırılınca oturum kurumu temizlenmeli");
    who = await currentUser(req("GET", "/api/profile"));
    assert.equal(who?.role, "radyolog", "kilitlenme yok: taban rol geçerli");
    assert.equal(who?.org, undefined, "etkin kurum artık yok");

    // 5) Üyelikten çıkarılmış ama oturumda kurum kalmış (eski kayıt) → taban rol
    await db.execute((await import("drizzle-orm")).sql`update user_sessions set active_org = 'izmir-devlet' where id_hash = ${(await import("node:crypto")).createHash("sha256").update(session.id).digest("hex")}`);
    who = await currentUser(req("GET", "/api/profile"));
    assert.equal(who?.role, "radyolog", "üye olunmayan kurum (bayat oturum kaydı) taban role düşmeli — yetki artmaz");

    // 6) İptal edilen oturumda etkin kurum okunmaz (oturum zaten geçersiz)
    assert.equal(await repo.activeOrgForSession("olmayan-oturum-kimligi"), "", "bilinmeyen oturum için kurum boş dönmeli");

    console.log("PASS çoklu üyelik: taban rol, üyelikten gelen rol (daralma/genişleme), salt-okunur kapısı ve üyelikten çıkış doğrulandı.");
  } finally {
    if (userId) await db.delete(users).where(eq(users.id, userId)).catch(() => undefined);
    await pool.end().catch(() => undefined);
  }
}

main().catch((e) => {
  console.error(`FAIL çoklu üyelik entegrasyon testi: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
