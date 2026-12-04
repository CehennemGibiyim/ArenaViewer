/**
 * Yazma yolu — RLS (`WITH CHECK`) uçtan uca testi.
 *
 * Okuma testi (`tenant-rls-e2e.test.ts`) "göremiyor" tarafını kanıtlıyordu;
 * bu test **yazmanın** klinik akışı kırmadığını ve kurum dışına yazamadığını
 * kanıtlar. Kurulum sahip rolle, uygulama **sahip olmayan** rolle ve
 * `TENANT_RLS=force` + `TENANT_FALLBACK=hicbiri` (sıkı) ile çalışır — en zor
 * durum: atanmamış (`org=''`) satır yazmak bile serbest değildir.
 *
 * Kanıtlanan:
 *  - A hekimi çalışma oluşturur → satır **A kurumuyla** doğar (önce boş yazıp
 *    sonra sahiplenmeye çalışmak sıkı modda RLS'e takılır),
 *  - A hekimi o çalışma için rapor taslağı yazar → raporun kurumu tetikleyiciyle A,
 *  - B hekimi A'nın çalışmasına rapor yazamaz (satır oluşmaz),
 *  - doğrudan SQL ile başka kurum adına yazma `42501` alır,
 *  - yazma sonrası okuma hâlâ yalnız kendi kurumunu gösterir.
 *
 * Sonunda politika/rol/satırlar temizlenir; süper kullanıcı yoksa ATLANDI der.
 */
import { createHash, randomBytes } from "node:crypto";
process.env.DATA_ENCRYPTION_KEYS ??= randomBytes(32).toString("base64");
process.env.DATABASE_URL ??= "postgresql://postgres:postgres@127.0.0.1:5432/app_db";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};
const eq = (a: unknown, b: unknown, msg: string) =>
  ok(JSON.stringify(a) === JSON.stringify(b), `${msg} (beklenen ${JSON.stringify(b)}, gelen ${JSON.stringify(a)})`);
const atlandi = (what: string) => console.log(`ATLANDI ${what}`);

const ROLE = "arena_rls_write_e2e";
const PASSWORD = `pw-${randomBytes(8).toString("hex")}`;
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

async function main(): Promise<void> {
  let Client: typeof import("pg").Client;
  try {
    const mod = await import("pg");
    Client = (mod.default ?? mod).Client;
  } catch {
    atlandi("RLS yazma uçtan uca: 'pg' yok");
    return;
  }
  const ownerUrl = process.env.DATABASE_URL!;
  const owner = new Client({ connectionString: ownerUrl });
  try {
    await owner.connect();
  } catch {
    atlandi("RLS yazma uçtan uca: veritabanına erişilemedi");
    return;
  }

  const tag = randomBytes(4).toString("hex");
  const orgA = `w-e2e-a-${tag}`;
  const orgB = `w-e2e-b-${tag}`;
  const sidA = randomBytes(24).toString("base64url");
  const sidB = randomBytes(24).toString("base64url");
  const uidA = `WRITE-${tag}-a`;
  const uidB = `WRITE-${tag}-b`;
  let prepared = false;
  let appPool: { end: () => Promise<void> } | null = null;

  try {
    const me = (await owner.query(
      "select current_user as u, (select rolsuper from pg_roles where rolname = current_user) as s")).rows[0] as { u: string; s: boolean };
    if (!me.s) {
      atlandi(`RLS yazma uçtan uca: '${me.u}' süper kullanıcı değil`);
      return;
    }

    await owner.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${ROLE}') THEN
        CREATE ROLE ${ROLE} LOGIN PASSWORD '${PASSWORD}';
      END IF;
    END $$`);
    prepared = true;
    await owner.query(`GRANT USAGE ON SCHEMA public TO ${ROLE}`);
    await owner.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${ROLE}`);
    await owner.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${ROLE}`);

    const { rlsDdl, RLS_TABLES } = await import("../src/lib/tenantRlsSql");
    for (const t of RLS_TABLES) {
      for (const stmt of rlsDdl(t, "zorla")) await owner.query(stmt);
    }

    const users: Record<string, number> = {};
    for (const [k, org, sid] of [["a", orgA, sidA], ["b", orgB, sidB]] as const) {
      const u = (await owner.query(
        `insert into users (username, password_hash, full_name, title, reg_no, role)
         values ($1,'-','Yazma Testi','Dr.','REG-' || $2,'radyolog') returning id`,
        [`w-e2e-${k}-${tag}`, k.toUpperCase()])).rows[0];
      users[k] = u.id as number;
      await owner.query(`insert into user_memberships (user_id, org, role) values ($1,$2,'radyolog')`, [u.id, org]);
      await owner.query(
        `insert into user_sessions (id_hash, user_id, expires_at, active_org) values ($1,$2,now() + interval '1 hour',$3)`,
        [sha256(sid), u.id, org]);
    }
    // B'nin önceden var olan çalışması (A ona yazmaya çalışacak).
    await owner.query(
      `insert into studies (study_uid, modality, body_part, series_description, org) values ($1,'MR','BRAIN','b-calışma',$2)`,
      [uidB, orgB]);

    // ── Uygulama: sahip OLMAYAN rolle ─────────────────────────────────────
    const appUrl = new URL(ownerUrl);
    appUrl.username = ROLE;
    appUrl.password = encodeURIComponent(PASSWORD);
    process.env.DATABASE_URL = appUrl.toString();
    process.env.SESSION_SECRET = "e2e-rls-write-secret";
    process.env.TENANT_ISOLATION = "org";
    process.env.TENANT_FALLBACK = "hicbiri";
    process.env.TENANT_RLS = "force";

    const { issueSessionCookie, SESSION_COOKIE } = await import("../src/lib/server/session");
    const { NextRequest } = await import("next/server");
    const studiesRoute = await import("../src/app/api/studies/route");
    const reportsRoute = await import("../src/app/api/reports/route");
    const stateRoute = await import("../src/app/api/state/route");
    const { pool } = await import("../src/db");
    appPool = pool;

    const cookieA = issueSessionCookie(users.a, sidA)!;
    const cookieB = issueSessionCookie(users.b, sidB)!;

    const post = async (
      handler: (req: InstanceType<typeof NextRequest>) => Promise<Response>,
      path: string,
      cookie: string,
      body: unknown,
    ) => {
      const res = await handler(new NextRequest(`http://localhost${path}`, {
        method: "POST",
        headers: { cookie: `${SESSION_COOKIE}=${cookie}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      }));
      return { status: res.status, body: (await res.json().catch(() => null)) as Record<string, unknown> | null };
    };

    const studyBody = { studyUid: uidA, modality: "CT", bodyPart: "CHEST", seriesDescription: "yazma-e2e" };
    const created = await post(studiesRoute.POST, "/api/studies", cookieA, studyBody);
    eq(created.status, 200, "A hekimi çalışma oluşturdu (200)");
    ok(!!created.body?.id, "yanıtta çalışma kimliği var");

    const orgOf = async (uid: string) =>
      (await pool.query("select org from studies where study_uid = $1", [uid])).rows[0]?.org ?? null;
    eq(await orgOf(uidA), orgA, "yeni çalışma doğrudan A kurumuyla doğdu (boş satır + sahiplenme yok)");

    // Rapor taslağı: A hekimi kendi çalışması için
    const reportBody = {
      study: studyBody,
      report: {
        mode: "yapilandirilmis", clinicalInfo: "", technique: "BT toraks", findingsText: "bulgu",
        impression: "izlem", recommendation: "", findingsJson: [], findingsApproval: {},
        triageLevel: "acil", triageScore: 50, aiModel: "test", engine: "test", modelCard: "test",
        keyImageDataUrl: "",
      },
    };
    const draft = await post(reportsRoute.POST, "/api/reports", cookieA, reportBody);
    ok(draft.status === 200 || draft.status === 201, `A hekimi rapor taslağı yazdı (${draft.status})`);
    const rep = (await pool.query(
      "select r.org, r.status from reports r join studies s on s.id = r.study_id where s.study_uid = $1", [uidA])).rows[0];
    eq(rep && rep.org, orgA, "raporun kurumu çalışmadan türedi (A)");
    eq(rep && rep.status, "taslak", "rapor taslak olarak kaydedildi");

    // Aynı UID başka kurumda MEŞRU: B hekimi kendi kurumunda kendi çalışmasını açar.
    // (Eskiden global benzersizlik yüzünden 409 dönüyordu; bkz. `(org, study_uid)`.)
    const cross = await post(reportsRoute.POST, "/api/reports", cookieB, {
      ...reportBody,
      study: { ...studyBody },
    });
    ok(cross.status === 200 || cross.status === 201, `B hekimi aynı UID'yi kendi kurumunda açtı (${cross.status})`);
    const sameUid = (await owner.query(
      "select id, org from studies where study_uid = $1 order by org", [uidA])).rows as { id: number; org: string }[];
    eq(sameUid.map((r) => r.org).sort(), [orgA, orgB].sort(), "aynı UID iki kurumda iki ayrı satır");
    const aStudyId = sameUid.find((r) => r.org === orgA)!.id;
    const crossRows = (await owner.query(
      "select count(*)::int as n from reports r where r.study_id = $1 and r.org = $2", [aStudyId, orgB])).rows[0].n;
    eq(crossRows, 0, "A'nın çalışma satırı altında B kurumuna ait rapor satırı YOK (B kendi satırına yazdı)");
    const aOrgAfter = (await owner.query("select org from studies where id = $1", [aStudyId])).rows[0].org;
    eq(aOrgAfter, orgA, "A'nın çalışmasının kurumu değişmedi (sessiz taşıma yok)");

    // ── study_state: aynı UID + seri, iki kurumda **ayrı** ek açıklama ──────
    const seriesKey = "1.2.3.4.5";
    const putState = async (cookie: string, ann: string) => {
      const res = await stateRoute.PUT(new NextRequest("http://localhost/api/state", {
        method: "PUT",
        headers: { cookie: `${SESSION_COOKIE}=${cookie}`, "content-type": "application/json" },
        body: JSON.stringify({ studyUid: uidA, seriesKey, annotations: [{ note: ann }], keyImages: [] }),
      }));
      return res.status;
    };
    const getState = async (cookie: string) => {
      const res = await stateRoute.GET(new NextRequest(`http://localhost/api/state?studyUid=${encodeURIComponent(uidA)}&seriesKey=${encodeURIComponent(seriesKey)}`, {
        headers: { cookie: `${SESSION_COOKIE}=${cookie}` },
      }));
      return { status: res.status, body: (await res.json().catch(() => null)) as { annotations?: { note?: string }[] } | null };
    };
    eq(await putState(cookieA, "A-notu"), 200, "A hekimi seri durumunu yazdı (200)");
    eq(await putState(cookieB, "B-notu"), 200, "B hekimi aynı UID+seri için kendi durumunu yazdı (200)");
    const stateRows = (await owner.query(
      "select org, annotations from study_state where study_uid = $1 and series_key = $2 order by org", [uidA, seriesKey])).rows as { org: string; annotations: string }[];
    eq(stateRows.map((r) => r.org), [orgA, orgB].sort(), "study_state satırı iki kurumda AYRI");
    const gotA = await getState(cookieA);
    const gotB = await getState(cookieB);
    eq(gotA.body?.annotations?.[0]?.note, "A-notu", "A kendi ek açıklamasını okur");
    eq(gotB.body?.annotations?.[0]?.note, "B-notu", "B kendi ek açıklamasını okur (A'nınkini değil)");

    // ── Onay (imza) da FORCE altında yazılabilir: hash + imza meta dolu ────
    const approved = await post(reportsRoute.POST, "/api/reports", cookieA, { ...reportBody, action: "approve" });
    eq(approved.status, 200, "A hekimi raporu onayladı (200)");
    ok(typeof approved.body?.contentHash === "string" && (approved.body!.contentHash as string).length === 64,
      "onayda içerik hash'i üretildi (SHA-256)");
    eq(approved.body?.approvedBy, "Yazma Testi", "onaylayan oturumdan geldi");
    const sig = (await owner.query(
      "select status, content_hash, signature_meta, org from reports where id = $1", [approved.body?.reportId])).rows[0];
    ok(sig && sig.status === "onaylandi" && sig.content_hash && sig.signature_meta.includes("algo"),
      "onaylı rapor + imza meta veritabanında");
    eq(sig && sig.org, orgA, "onaylı raporun kurumu A");

    // Doğrudan SQL: kapsamı A iken B adına yazma reddedilir
    await pool.query("select set_config('app.mode','org',false), set_config('app.org',$1,false), set_config('app.include_unassigned','',false)", [orgA]);
    let denied = false;
    let code = "";
    try {
      await pool.query(
        "insert into studies (study_uid, modality, body_part, series_description, org) values ($1,'CT','CHEST','x',$2)",
        [`WRITE-${tag}-hack`, orgB]);
    } catch (e) {
      denied = true;
      code = (e as { code?: string }).code ?? "";
    }
    ok(denied && code === "42501", `başka kurum adına INSERT reddedildi (kod ${code || "yok"})`);

    // Yazma sonrası okuma: A yalnız kendi kurumunu görür
    await pool.query("select set_config('app.mode','org',false), set_config('app.org',$1,false)", [orgA]);
    const seen = (await pool.query("select study_uid from studies order by study_uid")).rows.map((r) => r.study_uid);
    eq(seen, [uidA], "A kapsamında yalnız A'nın çalışması okunur (yazdıktan sonra da)");
  } finally {
    const cleanup = new Client({ connectionString: ownerUrl });
    try {
      await cleanup.connect();
      await appPool?.end().catch(() => undefined);
      for (const t of ["studies", "reports", "study_state"]) {
        await cleanup.query(`ALTER TABLE ${t} NO FORCE ROW LEVEL SECURITY`);
        await cleanup.query(`DROP POLICY IF EXISTS arena_tenant_scope ON ${t}`);
        await cleanup.query(`ALTER TABLE ${t} DISABLE ROW LEVEL SECURITY`);
      }
      await cleanup.query("delete from report_versions where report_id in (select r.id from reports r join studies s on s.id = r.study_id where s.study_uid like $1)", [`WRITE-${tag}-%`]);
      await cleanup.query("delete from reports where org = any($1)", [[orgA, orgB]]);
      await cleanup.query("delete from studies where study_uid like $1", [`WRITE-${tag}-%`]);
      await cleanup.query("delete from users where username like $1", [`w-e2e-%-${tag}`]);
      if (prepared) {
        try {
          await cleanup.query("select pg_terminate_backend(pid) from pg_stat_activity where usename = $1", [ROLE]);
          await cleanup.query(`DROP OWNED BY ${ROLE}`);
          await cleanup.query(`DROP ROLE IF EXISTS ${ROLE}`);
        } catch { /* zararsız */ }
      }
    } catch { /* temizlik hatası sonuçları geçersiz kılmaz */ }
    finally {
      await cleanup.end().catch(() => undefined);
      await owner.end().catch(() => undefined);
    }
  }
}

void main().then(() => {
  if (failed > 0) { console.error(`\n${failed} test başarısız`); process.exit(1); }
  console.log("\nRLS yazma (uçtan uca) testi geçti");
  process.exit(0);
}).catch((e) => {
  console.error("RLS yazma testi beklenmeyen hata:", e);
  process.exit(1);
});
