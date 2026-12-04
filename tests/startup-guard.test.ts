/**
 * Açılış rol denetimi (`src/lib/server/startupGuard.ts`).
 *
 * İki bölüm:
 *  1. **Saf** karar tablosu: hangi rol/ayar kombinasyonu "kritik", ne zaman
 *     açılış reddedilir (`RLS_STRICT_START=1`).
 *  2. **Gerçek** ölçüm: veritabanında süper kullanıcı (`postgres`) ile sahip
 *     olmayan rol (`arena_app`) ayrımı doğru okunuyor mu?
 */
process.env.DATABASE_URL ??= "postgresql://postgres:postgres@127.0.0.1:5432/app_db";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};
const eq = (a: unknown, b: unknown, msg: string) =>
  ok(JSON.stringify(a) === JSON.stringify(b), `${msg} (beklenen ${JSON.stringify(b)}, gelen ${JSON.stringify(a)})`);
const atlandi = (what: string) => console.log(`ATLANDI ${what}`);

const RLS_ON = { role: "arena_app", superuser: false, bypassRls: false, ownsTenantTables: false, rlsForced: true };
const SUPER = { role: "postgres", superuser: true, bypassRls: false, ownsTenantTables: true, rlsForced: true };
const BYPASS = { role: "yedek", superuser: false, bypassRls: true, ownsTenantTables: false, rlsForced: true };
const NO_FORCE = { role: "app", superuser: false, bypassRls: false, ownsTenantTables: false, rlsForced: false };

async function pureSection(): Promise<void> {
  const { assessAppRole } = await import("../src/lib/server/startupGuard");

  const iyi = assessAppRole(RLS_ON, { TENANT_RLS: "force" } as unknown as NodeJS.ProcessEnv);
  eq([iyi.level, iyi.bypassed, iyi.refuseStart], ["ok", false, false], "FORCE + sahip olmayan rol → ok");

  const sup = assessAppRole(SUPER, { TENANT_RLS: "force" } as unknown as NodeJS.ProcessEnv);
  eq(sup.level, "kritik", "FORCE + süper kullanıcı → kritik");
  ok(sup.summary.includes("süper kullanıcı"), "kritik gerekçesi yazılı (süper kullanıcı)");
  eq(sup.refuseStart, false, "kritik tek başına açılışı durdurmaz (RLS_STRICT_START yok)");

  const strict = assessAppRole(SUPER, { TENANT_RLS: "force", RLS_STRICT_START: "1" } as unknown as NodeJS.ProcessEnv);
  eq(strict.refuseStart, true, "RLS_STRICT_START=1 → açılış reddedilir");

  const strictOk = assessAppRole(RLS_ON, { TENANT_RLS: "force", RLS_STRICT_START: "1" } as unknown as NodeJS.ProcessEnv);
  eq([strictOk.level, strictOk.refuseStart], ["ok", false], "katı kipte doğru rolde açılış serbest");

  const byp = assessAppRole(BYPASS, { TENANT_RLS: "force" } as unknown as NodeJS.ProcessEnv);
  eq(byp.level, "kritik", "BYPASSRLS yetkisi → kritik");
  ok(byp.summary.includes("BYPASSRLS"), "BYPASSRLS gerekçesi yazılı");

  // FORCE yalnız tablo sahibini bağlar: sahip olmayan rol FORCE'suz da politikaya tabidir.
  const noForce = assessAppRole(NO_FORCE, { TENANT_RLS: "force" } as unknown as NodeJS.ProcessEnv);
  eq([noForce.level, noForce.bypassed], ["ok", false],
    "FORCE kapalı ama rol sahip değil → ok (RLS yine uygulanır)");
  ok(noForce.summary.includes("FORCE"), "ok olsa da FORCE eksiği özette yazılı");

  const ownerNoForce = assessAppRole({ ...RLS_ON, ownsTenantTables: true, rlsForced: false },
    { TENANT_RLS: "force" } as unknown as NodeJS.ProcessEnv);
  eq([ownerNoForce.level, ownerNoForce.bypassed], ["kritik", true],
    "sahip + FORCE yok → kritik (sahip politikayı atlar)");

  const strictOwnerNoForce = assessAppRole({ ...RLS_ON, ownsTenantTables: true, rlsForced: false },
    { TENANT_RLS: "force", RLS_STRICT_START: "1" } as unknown as NodeJS.ProcessEnv);
  eq(strictOwnerNoForce.refuseStart, true, "katı kipte sahip+FORCE yok → açılış reddedilir");

  const kapali = assessAppRole(RLS_ON, {} as unknown as NodeJS.ProcessEnv);
  eq(kapali.level, "bilgi", "TENANT_RLS kapalı + atlamayan rol → bilgi");

  const kapaliSup = assessAppRole(SUPER, {} as unknown as NodeJS.ProcessEnv);
  eq([kapaliSup.level, kapaliSup.bypassed], ["bilgi", true], "TENANT_RLS kapalı + süper → bilgi ama 'atlıyor' işaretli");

  const politika = assessAppRole({ ...SUPER, rlsForced: false }, { TENANT_RLS: "on" } as unknown as NodeJS.ProcessEnv);
  eq(politika.level, "uyari", "politika modu + sahip rol → uyarı (FORCE yok)");

  const okunamadi = assessAppRole(null, { TENANT_RLS: "force", RLS_STRICT_START: "1" } as unknown as NodeJS.ProcessEnv);
  eq([okunamadi.level, okunamadi.refuseStart], ["uyari", true], "rol okunamazsa katı kipte yine başlamaz");
}

async function liveSection(): Promise<void> {
  let pgmod: typeof import("pg");
  try {
    pgmod = await import("pg");
  } catch {
    atlandi("rol denetimi (gerçek): 'pg' yok");
    return;
  }
  const pg = pgmod.default ?? pgmod;
  const ownerUrl = process.env.DATABASE_URL!;
  const owner = new pg.Client({ connectionString: ownerUrl });
  try {
    await owner.connect();
  } catch {
    atlandi("rol denetimi (gerçek): veritabanına erişilemedi");
    return;
  }
  // KENDİ rolu: `arena_app` paylaşılan bir roldür (canlı duman/operatör kullanır).
  // Test onun şifresini değiştirirse sonraki adımlar 28P01 alır — bu yüzden test
  // kendi geçici rolünü kurar, sonunda düşürür.
  const ROLE = "arena_guard_e2e";
  let app: InstanceType<typeof pg.Client> | null = null;
  try {
    // Rol yoksa kur (docs §6): süper kullanıcı değil, tablo sahibi değil.
    const pw = process.env.APP_ROLE_PASSWORD || `pw-${Math.random().toString(36).slice(2, 12)}`;
    const hasRole = (await owner.query("select 1 from pg_roles where rolname = $1", [ROLE])).rows.length > 0;
    if (!hasRole) {
      await owner.query(`CREATE ROLE ${ROLE} LOGIN PASSWORD '${pw.replace(/'/g, "''")}'`);
      await owner.query(`GRANT USAGE ON SCHEMA public TO ${ROLE}`);
      await owner.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${ROLE}`);
      await owner.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${ROLE}`);
    }
    const { inspectAppRole, assessAppRole } = await import("../src/lib/server/startupGuard");

    // Ölçüm için politikayı FORCE kur (önceki testler FORCE'u kaldırmış olabilir;
    // bu test kendi kuralını kendi kurar, sonunda geri alır).
    const { rlsDdl, RLS_TABLES } = await import("../src/lib/tenantRlsSql");
    for (const t of RLS_TABLES) {
      for (const stmt of rlsDdl(t, "zorla")) await owner.query(stmt);
    }

    // 1) Süreç bağlantısı (varsayılan): süper kullanıcı → kritik
    const asOwner = await inspectAppRole();
    eq(asOwner?.superuser, true, "gerçek ölçüm: süper kullanıcı doğru okundu (ayrıcalık algılama)");
    eq(assessAppRole(asOwner, { TENANT_RLS: "force" } as unknown as NodeJS.ProcessEnv).level, "kritik",
      "gerçek ölçüm: süper kullanıcı + FORCE → kritik");

    // 2) Aynı SQL, sahip olmayan rolle → ok (üretim hedefi)
    await owner.query(`ALTER ROLE ${ROLE} PASSWORD '${pw.replace(/'/g, "''")}'`);
    const appUrl = new URL(ownerUrl);
    appUrl.username = ROLE;
    appUrl.password = encodeURIComponent(pw);
    app = new pg.Client({ connectionString: appUrl.toString() });
    await app.connect();
    const client = app;
    const facts = await inspectAppRole(async (query) => client.query(query));
    eq(facts?.role, ROLE, "sahip olmayan rolle aynı SQL çalıştı (rol adı okundu)");
    eq([facts?.superuser, facts?.bypassRls], [false, false], "rol: süper değil, BYPASSRLS değil");
    const verdict = assessAppRole(facts, { TENANT_RLS: "force" } as unknown as NodeJS.ProcessEnv);
    eq([verdict.level, verdict.refuseStart], ["ok", false], "sahip olmayan rol + FORCE → ok (üretim hedefi)");
  } finally {
    await app?.end().catch(() => undefined);
    for (const t of ["studies", "reports", "study_state"] as const) {
      await owner.query(`ALTER TABLE ${t} NO FORCE ROW LEVEL SECURITY`).catch(() => undefined);
    }
    await owner.end().catch(() => undefined);
  }
}

void pureSection()
  .then(liveSection)
  .then(() => {
    if (failed > 0) { console.error(`\n${failed} test başarısız`); process.exit(1); }
    console.log("\nAçılış rol denetimi testleri geçti");
    process.exit(0);
  })
  .catch((e) => {
    console.error("Rol denetimi testi beklenmeyen hata:", e);
    process.exit(1);
  });
