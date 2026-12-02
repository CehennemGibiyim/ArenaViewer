/**
 * Çoklu üyelik (f-kimlik-rbac) testi.
 *
 * İki katman:
 *  1) **Saf politika** — kurum kodu doğrulama, üyelik normalizasyonu (sessiz
 *     yutma yok), etkin rol seçimi, geçiş kararı, IdP grup eşlemesi.
 *  2) **Depo** (DATABASE_URL varsa) — tablo/sütun oluşturma, ekle/güncelle,
 *     kaldırma, oturumun etkin kurumu. DB yoksa bu bölüm atlanır; sahte
 *     "geçti" yazılmaz, açıkça "atlandı" denir.
 */
import { randomBytes } from "node:crypto";
process.env.DATA_ENCRYPTION_KEYS ??= randomBytes(32).toString("base64");
process.env.DATABASE_URL ??= "postgresql://postgres:postgres@127.0.0.1:5432/app_db";

import {
  ORG_PATTERN,
  canSwitch,
  effectiveRole,
  isOrgCode,
  membershipFor,
  membershipSummary,
  normalizeMemberships,
  normalizeOrg,
  parseMembershipGroups,
  type Membership,
} from "../src/lib/membership";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};
const eq = (a: unknown, b: unknown, msg: string) => ok(JSON.stringify(a) === JSON.stringify(b), `${msg}${JSON.stringify(a) === JSON.stringify(b) ? "" : ` (beklenen ${JSON.stringify(b)}, gelen ${JSON.stringify(a)})`}`);

// ── Kurum kodu ──────────────────────────────────────────────────────────────
{
  eq(normalizeOrg("  Trabzon EAH  "), "trabzon-eah", "kurum kodu normalleşir (boşluk → -, küçük harf)");
  eq(normalizeOrg("trabzon_eah.2"), "trabzon_eah.2", "alt çizgi/nokta korunur");
  eq(normalizeOrg("İSTANBUL!"), "istanbul", "Türkçe büyük İ ASCII'ye indirilir, geçersiz karakter atılır");
  eq(normalizeOrg("x".repeat(40)), "", "32 karakterden uzun kod kabul edilmez (kırpılmaz)");
  ok(isOrgCode("trabzon-eah") && isOrgCode("a1"), "geçerli kodlar kabul edilir");
  for (const bad of ["", "a", "-abc", "abc-", "Trabzon", "a b", "trabzon eah", "x".repeat(33)]) {
    ok(!isOrgCode(bad), `geçersiz kod reddedilir: "${bad.slice(0, 12)}"`);
  }
  ok(ORG_PATTERN.test("trabzon-eah"), "desen dışa açık (arayüz doğrulaması için)");
}

// ── Normalizasyon: sessiz yutma yok ─────────────────────────────────────────
{
  const { memberships, invalid } = normalizeMemberships([
    { org: "Trabzon EAH", role: "radyolog", source: "oidc" },
    { org: "ankara-onkoloji", role: "arator", source: "boyle-bir-kaynak-yok" },
    { org: "trabzon-eah", role: "yonetici" },            // tekrar → atılır
    { org: "boşluk lu", role: "hacker" },                 // geçersiz rol
    { org: "!!!", role: "radyolog" },                     // geçersiz kurum
    "metin",                                             // nesne değil
  ]);
  eq(memberships.map((m) => `${m.org}:${m.role}:${m.source}`), ["trabzon-eah:radyolog:oidc", "ankara-onkoloji:arator:yerel"],
    "geçerli üyelikler normalize edilir, bilinmeyen kaynak 'yerel'e düşer");
  ok(invalid.includes("tekrar:trabzon-eah"), "aynı kurumun tekrarı raporlanır (ilk kayıt kazanır)");
  ok(invalid.some((x) => x.includes("rol")), "geçersiz rol raporlanır");
  ok(invalid.some((x) => x.startsWith("kurum:")), "geçersiz kurum raporlanır");
  ok(invalid.includes("nesne-değil"), "nesne olmayan satır raporlanır");
  eq(normalizeMemberships(null).memberships, [], "boş girdi boş liste verir");
}

// ── Etkin rol ve geçiş ──────────────────────────────────────────────────────
{
  const ms: Membership[] = [
    { org: "trabzon-eah", role: "radyolog", source: "yerel" },
    { org: "ankara-onkoloji", role: "arator", source: "oidc" },
  ];
  eq(effectiveRole("teknisyen", ms, "trabzon-eah"), "radyolog", "etkin kurumun rolü taban rolü ezer (genişleme)");
  eq(effectiveRole("yonetici", ms, "ankara-onkoloji"), "arator", "etkin üyelik daraltabilir (yönetici bile o kurumda araştırmacı)");
  eq(effectiveRole("teknisyen", ms, ""), "teknisyen", "kurum seçilmemişse taban rol geçerli");
  eq(effectiveRole("teknisyen", ms, "izmir-devlet"), "teknisyen", "üye olunmayan kurum taban role düşer (kilitlenme yok)");
  eq(effectiveRole("bozuk-rol", [], ""), "arator", "bozuk taban rol en dar role düşer (kapalı varsayılan)");
  eq(effectiveRole(null, ms, null), "arator", "rol yoksa en dar rol");

  eq(canSwitch(ms, "Ankara Onkoloji"), { ok: true, membership: ms[1] }, "üye olunan kuruma geçiş onaylanır (normalize edilerek)");
  const denied = canSwitch(ms, "izmir-devlet");
  ok(denied.ok === false && denied.reason.includes("üyeliğiniz yok"), "üye olunmayan kurum reddedilir");
  const invalid = canSwitch(ms, "!!!");
  ok(invalid.ok === false && invalid.reason.startsWith("Geçersiz"), "geçersiz kod ayrı nedenle reddedilir");

  eq(membershipFor(ms, "ANKARA-ONKOLOJI")?.role, "arator", "üyelik araması normalize eder");
  eq(membershipFor(ms, ""), null, "boş kurum üyelik döndürmez");
  ok(membershipSummary("trabzon-eah", "radyolog").includes("Radyolog"), "özet insan-okur rol etiketi taşır");
}

// ── IdP grup iddiası → üyelik ───────────────────────────────────────────────
{
  const { memberships, ignored } = parseMembershipGroups([
    "atik:trabzon-eah:radyolog",
    "ATIK:Ankara Onkoloji:arator",
    "atik:trabzon-eah:radyolog",     // tekrar → yutulur
    "atik:boşluk lu:hacker",         // geçersiz
    "baska-onek:trabzon-eah:radyolog",
    "domain users",
  ]);
  eq(memberships.map((m) => `${m.org}:${m.role}`), ["trabzon-eah:radyolog", "ankara-onkoloji:arator"],
    "önek/kurum/rol üçlüsü üyeliğe dönüşür, önek büyük harf duyarsız");
  ok(memberships.every((m) => m.source === "oidc"), "IdP kaynaklı üyelik 'oidc' işaretlenir");
  ok(ignored.length === 4, `eşleşmeyen gruplar raporlanır (${ignored.length})`);
  eq(parseMembershipGroups(["atik:trabzon-eah:radyolog"], "kurum").ignored.length, 1, "önek değişince eski biçim eşleşmez");
  eq(parseMembershipGroups([], "atik"), { memberships: [], ignored: [] }, "grup yoksa üyelik yok");
}

// ── Depo (DB varsa) ─────────────────────────────────────────────────────────
async function repoSection(): Promise<void> {
  const { db } = await import("../src/db");
  const { users } = await import("../src/db/schema");
  const { eq: drizzleEq } = await import("drizzle-orm");
  const repo = await import("../src/lib/server/membershipRepo");
  const { createSession } = await import("../src/lib/server/sessionStore");

  const supported = await repo.ensureMembershipSchema();
  if (!supported) {
    console.log("ATLANDI depo testleri: veritabanına erişilemedi (DATABASE_URL) — sahte 'geçti' yazılmaz");
    return;
  }

  const username = `uyelik-test-${Date.now().toString(36)}`;
  const inserted = await db.insert(users).values({ username, passwordHash: "-", fullName: "Üyelik Testi", role: "teknisyen" }).returning({ id: users.id });
  const userId = inserted[0]!.id;
  try {
    ok(await repo.setMembership(userId, "trabzon-eah", "radyolog", "yerel"), "üyelik eklenir");
    await repo.setMembership(userId, "ankara-onkoloji", "arator", "oidc");
    let list = await repo.listMemberships(userId);
    eq(list.memberships.map((m) => `${m.org}:${m.role}`).sort(), ["ankara-onkoloji:arator", "trabzon-eah:radyolog"], "iki üyelik okunur");

    await repo.setMembership(userId, "trabzon-eah", "teknisyen", "yerel");
    list = await repo.listMemberships(userId);
    eq(list.memberships.filter((m) => m.org === "trabzon-eah").map((m) => m.role), ["teknisyen"], "aynı kurumda rol güncellenir (satır çoğalmaz)");

    const sync = await repo.syncMembershipsFromGroups(userId, ["atik:izmir-devlet:radyolog", "gecersiz-grup"], "atik");
    eq(sync.applied, 1, "grup iddiasından üyelik yazılır");
    list = await repo.listMemberships(userId);
    ok(list.memberships.some((m) => m.org === "izmir-devlet" && m.source === "oidc"), "IdP üyeliği kaynağıyla saklanır");

    // Oturumun etkin kurumu (çerez sid'i → user_sessions.active_org)
    const session = await createSession({ userId, ttlMs: 60_000 });
    ok(!!session, "test oturumu açılır");
    if (session) {
      eq(await repo.activeOrgForSession(session.id), "", "yeni oturumda etkin kurum boş");
      ok(await repo.setActiveOrg(session.id, "trabzon-eah"), "etkin kurum yazılır");
      eq(await repo.activeOrgForSession(session.id), "trabzon-eah", "etkin kurum okunur");
      ok(!(await repo.setActiveOrg("olmayan-oturum", "trabzon-eah")), "olmayan oturuma kurum yazılmaz");
    }

    ok(await repo.removeMembership(userId, "trabzon-eah"), "üyelik kaldırılır");
    if (session) eq(await repo.activeOrgForSession(session.id), "", "üyelik kaldırılınca oturumdaki etkin kurum temizlenir");
    list = await repo.listMemberships(userId);
    ok(!list.memberships.some((m) => m.org === "trabzon-eah"), "kaldırılan üyelik listede yok");
  } finally {
    // Kullanıcı silinince üyelikler ve oturumlar cascade ile gider.
    await db.delete(users).where(drizzleEq(users.id, userId)).catch(() => undefined);
  }
}

// tsx CJS çıktısında top-level `await` yok: sonda kapanış ile yürütülür.
void repoSection()
  .catch((e) => {
    failed++;
    console.error(`FAIL depo bölümü çalıştırılamadı: ${e instanceof Error ? e.message : String(e)}`);
  })
  .finally(() => {
    if (failed > 0) {
      console.error(`\n${failed} çoklu üyelik testi başarısız`);
      process.exit(1);
    }
    console.log("\nTüm çoklu üyelik testleri geçti");
    // Havuz açık kalırsa süreç asılı kalır; açıkça kapatılır.
    process.exit(0);
  });
