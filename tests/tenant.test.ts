/**
 * Kurum izolasyonu (f-kimlik-rbac devamı) testi.
 *
 * İki katman:
 *  1) **Saf politika** (`src/lib/tenant.ts`): varsayılan kapalı, kapsam çözümü,
 *     atanmamış satır kuralı (`TENANT_FALLBACK`), alımda kurum ataması.
 *  2) **Depo** (DATABASE_URL varsa): `studies.org` sütununun açılması, SQL
 *     koşulunun gerçekten filtrelemesi, tek kayıt erişimi ve "yalnız boş kurumu
 *     sahiplen" kuralı. DB yoksa bölüm açıkça "ATLANDI" der.
 */
import { randomBytes } from "node:crypto";
process.env.DATA_ENCRYPTION_KEYS ??= randomBytes(32).toString("base64");
process.env.DATABASE_URL ??= "postgresql://postgres:postgres@127.0.0.1:5432/app_db";

import {
  TENANT_DISABLED, canAccessStudyLookup, canSeeStudyOrg, ingestOrg, tenantConfig, tenantDeniedMessage, tenantScope, tenantScopeLabel,
  type TenantConfig,
} from "../src/lib/tenant";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};
const eq = (a: unknown, b: unknown, msg: string) => ok(JSON.stringify(a) === JSON.stringify(b), `${msg}${JSON.stringify(a) === JSON.stringify(b) ? "" : ` (beklenen ${JSON.stringify(b)}, gelen ${JSON.stringify(a)})`}`);

const ON: TenantConfig = { enabled: true, fallback: "atanmamis" };
const ON_STRICT: TenantConfig = { enabled: true, fallback: "hicbiri" };

// ── Yapılandırma ────────────────────────────────────────────────────────────
{
  eq(tenantConfig({}), { enabled: false, fallback: "atanmamis" }, "varsayılan: izolasyon KAPALI (tek kurumlu kurulum etkilenmez)");
  eq(tenantConfig({ TENANT_ISOLATION: "org" }), { enabled: true, fallback: "atanmamis" }, "TENANT_ISOLATION=org açar");
  eq(tenantConfig({ TENANT_ISOLATION: "1" }).enabled, true, "TENANT_ISOLATION=1 açar");
  eq(tenantConfig({ TENANT_ISOLATION: "ACIK" }).enabled, true, "büyük harf yazım da açılır (acik)");
eq(tenantConfig({ TENANT_ISOLATION: "belki" }).enabled, false, "tanınmayan değer kapalı kalır (güvenli varsayılan)");
  eq(tenantConfig({ TENANT_ISOLATION: "org", TENANT_FALLBACK: "hicbiri" }).fallback, "hicbiri", "TENANT_FALLBACK=hicbiri okunur");
  eq(tenantConfig({ TENANT_ISOLATION: "org", TENANT_FALLBACK: "ne-olsun" }).fallback, "atanmamis", "bilinmeyen fallback → atanmamis");
  eq(Object.keys(TENANT_DISABLED).sort(), ["enabled", "fallback"], "kapalı sabit yalnız yapılandırma taşır");
}

// ── Kapsam ──────────────────────────────────────────────────────────────────
{
  eq(tenantScope({ org: "trabzon-eah" }, TENANT_DISABLED), { mode: "tum" }, "kapalıyken kapsam 'tum'");
  eq(tenantScope({ org: "trabzon-eah" }, ON), { mode: "org", org: "trabzon-eah", includeUnassigned: true },
    "açıkken etkin kurum kapsamı + geçiş döneminde atanmamışlar görünür");
  eq(tenantScope({ org: "Trabzon EAH" }, ON), { mode: "org", org: "trabzon-eah", includeUnassigned: true }, "kurum kodu normalize edilir");
  eq(tenantScope({ org: "" }, ON), { mode: "org", org: "", includeUnassigned: true }, "kurum yok + fallback atanmamis → yalnız atanmamışlar");
  eq(tenantScope({}, ON_STRICT), { mode: "yok", reason: "Etkin kurum seçili değil; çalışma listesi boş." },
    "sıkı modda etkin kurum yoksa hiçbir satır görünmez");
  eq(tenantScope(null, ON_STRICT).mode, "yok", "kullanıcı yoksa sıkı modda erişim yok");
}

// ── Görünürlük kararı ──────────────────────────────────────────────────────
{
  const scope = tenantScope({ org: "trabzon-eah" }, ON);
  ok(canSeeStudyOrg(scope, "trabzon-eah"), "aynı kurum görünür");
  ok(!canSeeStudyOrg(scope, "ankara-onkoloji"), "başka kurum görünmez");
  ok(canSeeStudyOrg(scope, ""), "geçiş döneminde atanmamış satır görünür");
  ok(canSeeStudyOrg({ mode: "tum" }, "herhangi"), "kapalıyken her satır görünür");

  const strict = tenantScope({ org: "trabzon-eah" }, ON_STRICT);
  ok(!canSeeStudyOrg(strict, ""), "sıkı modda atanmamış satır görünmez");
  ok(!canSeeStudyOrg({ mode: "yok", reason: "x" }, "trabzon-eah"), "kapsam yoksa hiçbir satır görünmez");

  const noOrg = tenantScope({}, ON);
  ok(canSeeStudyOrg(noOrg, ""), "etkin kurum yok + atanmamis fallback → atanmamışlar görünür");
  ok(!canSeeStudyOrg(noOrg, "trabzon-eah"), "etkin kurum yok → kurumlu satır görünmez");
}

// ── Alımda kurum ataması ───────────────────────────────────────────────────
{
  eq(ingestOrg({ userOrg: "trabzon-eah", envOrg: "ankara-onkoloji", cfg: TENANT_DISABLED }), "", "izolasyon kapalıyken kurum yazılmaz");
  eq(ingestOrg({ userOrg: "trabzon-eah", envOrg: "ankara-onkoloji", cfg: ON }), "trabzon-eah", "kullanıcı oturumu etkin kurumu kazanır");
  eq(ingestOrg({ userOrg: "", envOrg: "Ankara Onkoloji", cfg: ON }), "ankara-onkoloji", "makine alımında INGEST_ORG normalize edilir");
  eq(ingestOrg({ cfg: ON }), "", "kurum bilgisi yoksa boş (atanmamış)");
}

// ── Tek kayda erişim: "yok" ile "hata" ayrımı (fail-closed) ────────────────
{
  const scope = tenantScope({ org: "trabzon-eah" }, ON);
  ok(canAccessStudyLookup({ mode: "tum" }, { status: "hata" }), "izolasyon kapalıyken hata erişimi engellemez");
  ok(canAccessStudyLookup(scope, { status: "ok", org: "trabzon-eah" }), "kendi kurumu → erişim var");
  ok(!canAccessStudyLookup(scope, { status: "ok", org: "ankara-onkoloji" }), "başka kurum → erişim yok");
  ok(canAccessStudyLookup(scope, { status: "yok" }), "satır yok → çağıran 404 verir (varlık sızdırmaz)");
  ok(!canAccessStudyLookup(scope, { status: "hata" }), "kurum okunamadı → **fail-closed** (DB arızası veri açmaz)");
  ok(!canAccessStudyLookup({ mode: "yok", reason: "x" }, { status: "ok", org: "trabzon-eah" }), "kapsam yok → hiçbir kurumlu satır");
  ok(canAccessStudyLookup({ mode: "yok", reason: "x" }, { status: "yok" }), "kapsam yok + satır yok → yine 404 akışı");
}

// ── Etiketler ──────────────────────────────────────────────────────────────
{
  eq(tenantScopeLabel({ mode: "tum" }), "tum", "kapalı kapsam etiketi");
  eq(tenantScopeLabel({ mode: "org", org: "trabzon-eah", includeUnassigned: true }), "org:trabzon-eah+atanmamis", "kurum kapsamı etiketi");
  eq(tenantScopeLabel({ mode: "org", org: "", includeUnassigned: true }), "org:(atanmamis)+atanmamis", "kurumsuz kapsam etiketi");
  eq(tenantScopeLabel({ mode: "yok", reason: "x" }), "yok", "boş kapsam etiketi");
  ok(tenantDeniedMessage({ mode: "yok", reason: "x" }).includes("Etkin kurum"), "kapsam yoksa mesaj kurum seçmeyi söyler");
  ok(tenantDeniedMessage({ mode: "org", org: "a", includeUnassigned: true }).includes("kurumunuzda"), "kurum uyuşmazlığı mesajı");
}

// ── Depo (DB varsa) ─────────────────────────────────────────────────────────
async function repoSection(): Promise<void> {
  const { db } = await import("../src/db");
  const { studies } = await import("../src/db/schema");
  const { and, inArray, sql } = await import("drizzle-orm");
  const tenant = await import("../src/lib/server/tenantRepo");

  const ready = await tenant.ensureTenantSchema();
  if (!ready) {
    console.log("ATLANDI depo testleri: veritabanına erişilemedi (DATABASE_URL) — sahte 'geçti' yazılmaz");
    return;
  }
  tenant.resetTenantSchemaCache();

  const prefix = `1.9.9.${Date.now()}`;
  const mk = (suffix: string, org: string) => ({
    studyUid: `${prefix}.${suffix}`, modality: "CT", bodyPart: "CHEST", seriesDescription: "tenant test", org,
  });
  const ids: Record<string, number> = {};
  try {
    for (const [key, org] of [["a", "trabzon-eah"], ["b", "ankara-onkoloji"], ["u", ""]] as const) {
      const ins = await db.insert(studies).values(mk(key, org)).returning({ id: studies.id });
      ids[key] = ins[0]!.id;
    }

    const idsFor = async (scope: Parameters<typeof tenant.studyOrgCondition>[0]) => {
      const cond = tenant.studyOrgCondition(scope);
      const rows = await db.select({ id: studies.id }).from(studies).where(sql`${studies.studyUid} like ${`${prefix}%`}${cond ? sql` and ${cond}` : sql``}`);
      return rows.map((r) => r.id).sort((x, y) => x - y);
    };

    const openScope = await idsFor({ mode: "tum" });
    eq(openScope, Object.values(ids).sort((x, y) => x - y), "izolasyon kapalıyken üç satır da görünür");

    const orgScope = await idsFor({ mode: "org", org: "trabzon-eah", includeUnassigned: true });
    eq(orgScope, [ids.a!, ids.u!].sort((x, y) => x - y), "kurum kapsamı: kendi kurumu + atanmamış");

    const strictScope = await idsFor({ mode: "org", org: "trabzon-eah", includeUnassigned: false });
    eq(strictScope, [ids.a!], "sıkı kapsam: yalnız kendi kurumu");

    eq(await idsFor({ mode: "yok", reason: "x" }), [], "kapsam yoksa hiç satır dönmez (koşul false)");

    ok(await tenant.canAccessStudyId(ids.a!, { mode: "org", org: "trabzon-eah", includeUnassigned: true }), "kendi kurumundaki çalışmaya erişim");
    ok(!(await tenant.canAccessStudyId(ids.b!, { mode: "org", org: "trabzon-eah", includeUnassigned: false })), "başka kurumun çalışmasına erişim reddedilir");
    ok(await tenant.canAccessStudyId(ids.b!, { mode: "tum" }), "izolasyon kapalıyken erişim serbest");
    ok(await tenant.canAccessStudyId(999_999_999, { mode: "org", org: "trabzon-eah", includeUnassigned: false }),
      "olmayan satır → 'yok' (çağıran 404 verir)");
    eq(await tenant.studyOrgLookupById(ids.b!), { status: "ok", org: "ankara-onkoloji", orgs: ["ankara-onkoloji"] }, "lookup: kurum durumu 'ok'");
    eq(await tenant.studyOrgLookupById(999_999_999), { status: "yok" }, "lookup: olmayan satır 'yok'");
    eq(await tenant.studyOrgLookupByUid(`${prefix}.yok`), { status: "yok" }, "lookup (UID): olmayan satır 'yok'");
    eq(await tenant.studyOrgOf(ids.b!), "ankara-onkoloji", "çalışmanın kurumu okunur");
    eq(await tenant.studyOrgOfUid(`${prefix}.b`), "ankara-onkoloji", "UID ile kurum okunur");

    // Bildirimler `study_uid` üzerinden kuruma bağlanır; boş UID = sistem bildirimi.
    const { notifications } = await import("../src/db/schema");
    const nIds: number[] = [];
    for (const [uid, msg] of [[`${prefix}.a`, "A bulgusu"], [`${prefix}.b`, "B bulgusu"], ["", "kanal hatası"]] as const) {
      const ins = await db.insert(notifications).values({ kind: "finding", severity: "orta", studyUid: uid, message: msg }).returning({ id: notifications.id });
      nIds.push(ins[0]!.id);
    }
    const notifFor = async (scope: Parameters<typeof tenant.notificationScopeCondition>[0]) => {
      const cond = tenant.notificationScopeCondition(scope);
      const rows = await db.select({ id: notifications.id, msg: notifications.message }).from(notifications)
        .where(cond ? and(inArray(notifications.id, nIds), cond) : inArray(notifications.id, nIds));
      return rows.map((r) => r.msg).sort();
    };
    eq(await notifFor({ mode: "tum" }), ["A bulgusu", "B bulgusu", "kanal hatası"], "bildirim: izolasyon kapalıyken hepsi");
    eq(await notifFor({ mode: "org", org: "trabzon-eah", includeUnassigned: true }), ["A bulgusu", "kanal hatası"],
      "bildirim: kendi kurumu + sistem bildirimi (boş UID) görünür, diğer kurum görünmez");
    eq(await notifFor({ mode: "org", org: "trabzon-eah", includeUnassigned: false }), ["A bulgusu", "kanal hatası"],
      "bildirim: sıkı kapsamda da sistem bildirimi görünür");
    eq(await notifFor({ mode: "yok", reason: "x" }), [], "bildirim: kapsam yoksa hiçbiri");
    await db.delete(notifications).where(inArray(notifications.id, nIds));

    // Kapanış defteri (closure ledger) kurumla sınırlanır.
    const { closureLedger } = await import("../src/lib/server/closeLoopSweep");
    const nIds2: number[] = [];
    for (const [uid, msg] of [[`${prefix}.a`, "A defter"], [`${prefix}.b`, "B defter"], ["", "sistem defter"]] as const) {
      const ins = await db.insert(notifications).values({ kind: "finding", severity: "yuksek", studyUid: uid, message: msg }).returning({ id: notifications.id });
      nIds2.push(ins[0]!.id);
    }
    const ledA = await closureLedger(Date.now(), { mode: "org", org: "trabzon-eah", includeUnassigned: true });
    eq(ledA.rows.length, 2, "defter: kendi kurumu + sistem bildirimi (2 satır), diğer kurum yok");
    const ledAll = await closureLedger(Date.now());
    ok(ledAll.rows.length >= 3, "defter: kapsam verilmezse sistem defteri tümünü kapsar");
    await db.delete(notifications).where(inArray(notifications.id, nIds2));

    // MPPS köprüsü: izolasyon açıkken INGEST_ORG zorunlu, yabancı kurum reddedilir.
    const { applyMppsEvent } = await import("../src/lib/server/mppsRepo");
    const ev = (uid: string) => ({ status: "IN PROGRESS" as const, mppsUid: "1.2.3", accession: "", studyUid: uid, warnings: [] });
    process.env.TENANT_ISOLATION = "org";
    delete process.env.INGEST_ORG;
    const noOrg = await applyMppsEvent(ev(`${prefix}.a`), "test");
    ok(!noOrg.applied && noOrg.reason.includes("INGEST_ORG"), "MPPS: INGEST_ORG yoksa olay uygulanmaz (fail-closed)");
    process.env.INGEST_ORG = "ankara-onkoloji";
    const wrongOrg = await applyMppsEvent(ev(`${prefix}.a`), "test");
    ok(!wrongOrg.applied && wrongOrg.reason.includes("başka kurum"), "MPPS: başka kurumun çalışmasına yazılmaz");
    process.env.INGEST_ORG = "trabzon-eah";
    const goodOrg = await applyMppsEvent(ev(`${prefix}.a`), "test");
    ok(goodOrg.applied && goodOrg.workStatus === "okunuyor", "MPPS: kendi kurumunda olay uygulanır (IN PROGRESS → okunuyor)");
    delete process.env.TENANT_ISOLATION;
    delete process.env.INGEST_ORG;

    // "Yalnız boş kurumu sahiplen": dolu kurum sessizce değişmez.
    ok(await tenant.adoptStudyOrg(ids.u!, "trabzon-eah"), "boş kurum sahiplenilir");
    eq(await tenant.studyOrgOf(ids.u!), "trabzon-eah", "atanmamış satır kuruma bağlandı");
    await tenant.adoptStudyOrg(ids.b!, "trabzon-eah");
    eq(await tenant.studyOrgOf(ids.b!), "ankara-onkoloji", "dolu kurum sahiplenme ile DEĞİŞMEZ (yanlış kuruma taşınmaz)");
  } finally {
    await db.delete(studies).where(sql`${studies.studyUid} like ${`${prefix}%`}`).catch(() => undefined);
  }
}

void repoSection()
  .catch((e) => {
    failed++;
    console.error(`FAIL depo bölümü çalıştırılamadı: ${e instanceof Error ? e.message : String(e)}`);
  })
  .finally(() => {
    if (failed > 0) {
      console.error(`\n${failed} kurum izolasyonu testi başarısız`);
      process.exit(1);
    }
    console.log("\nTüm kurum izolasyonu testleri geçti");
    process.exit(0);
  });
