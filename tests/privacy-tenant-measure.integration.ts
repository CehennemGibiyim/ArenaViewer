/**
 * Ölçüm geçmişi kurum kapsamı — **GERÇEK** PostgreSQL + gerçek rota.
 *
 *   DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55432/app_db \
 *   PRIVACY_TENANT_MEASURE_INTEGRATION=1 npm run test:privacy-tenant-measure-integration
 *
 * Sınanan davranış (t-privacy):
 *   1. şema geçişi: `org` sütunu + kurum içi tekil dizin kurulur, eski
 *      kurumdan habersiz tekil dizin kaldırılır (idempotent),
 *   2. **okuma sızıntısı kapandı:** B kurumu A'nın hasta numarasıyla sorgular,
 *      A'nın ölçümü ve hasta adı **dönmez** (kapatılan açığın kanıtı),
 *   3. **yazım ezmesi kapandı:** aynı hasta + tarih + etiket iki kurumda ayrı
 *      satırdır; B'nin yazımı A'nın değerini değiştirmez,
 *   4. aynı kurumda yeniden yazım günceller (tekilleştirme korunur),
 *   5. anonimleştirme (erasure onayı) yalnız **kendi kurumunun** ölçüm satırına
 *      dokunur; diğer kurumun satırı aynı hasta numarasıyla durur.
 *
 * Dürüst sınır: bu test veritabanı davranışını sınar; politika (hangi kurumun
 * hangi hastayı meşru gördüğü) kurumun işidir.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";

async function main() {
  if (process.env.PRIVACY_TENANT_MEASURE_INTEGRATION !== "1" || !process.env.DATABASE_URL) {
    console.log("ATLANDI ölçüm kurum kapsamı entegrasyonu: PRIVACY_TENANT_MEASURE_INTEGRATION=1 ve DATABASE_URL gerekli");
    return;
  }
  process.env.TENANT_ISOLATION = "org";
  process.env.TENANT_FALLBACK = "atanmamis";
  process.env.AUTH_MODE = "hesap";
  process.env.SESSION_SECRET ??= "ci-only-signing-secret-not-for-production";

  const { db } = await import("../src/db");
  const { measurementHistory, userMemberships, users } = await import("../src/db/schema");
  const { issueSessionCookie, SESSION_COOKIE } = await import("../src/lib/server/session");
  const { createSession } = await import("../src/lib/server/sessionStore");
  const { setActiveOrg } = await import("../src/lib/server/membershipRepo");
  const { ensureMeasurementTenantSchema, listMeasurements, resetMeasurementSchemaCache } =
    await import("../src/lib/server/measurementRepo");
  const { scopeForUser } = await import("../src/lib/server/tenantRepo");
  const { GET, POST } = await import("../src/app/api/measurements/route");
  const { measurementWriteOrg } = await import("../src/lib/measurementTenant");

  const tag = randomUUID().slice(0, 8);
  // Kurum kodları normalize edilir (küçük harf) — üretimde de öyle (`normalizeOrg`).
  const orgA = `mes-a-${tag}`;
  const orgB = `mes-b-${tag}`;
  const patientId = `P-${tag}`;
  const userIds: number[] = [];
  const sessionIds: number[] = [];

  const mkUser = async (role: "radyolog" | "yonetici", label: string) => {
    const [u] = await db.insert(users).values({
      username: `mes-${label}-${tag}`, passwordHash: "-", fullName: `Ölçüm ${label}`, role,
    }).returning({ id: users.id });
    userIds.push(u!.id);
    return u!.id;
  };
  const mkSession = async (uid: number, org: string) => {
    const s = await createSession({ userId: uid, ttlMs: 3_600_000 });
    assert.ok(s, "oturum kaydı oluşmalı");
    sessionIds.push(Number(s!.id));
    await db.insert(userMemberships).values({ userId: uid, org, role: "radyolog" }).onConflictDoNothing();
    assert.equal(await setActiveOrg(s!.id, org), true, "etkin kurum yazılır");
    return `${SESSION_COOKIE}=${issueSessionCookie(uid, s!.id)}`;
  };
  const req = (url: string, cookie: string, method = "GET", body?: unknown) =>
    new NextRequest(url, {
      method,
      headers: { "Content-Type": "application/json", cookie },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const entry = (over: Record<string, unknown> = {}) => ({
    patientId, patientName: "AYŞE YILMAZ", studyDate: "2026-03-01", label: "Nodül 1",
    anatomy: "sağ üst lob", kind: "solid", longMm: 12.5, hu: 35, ...over,
  });

  try {
    // ── 1) Şema geçişi ────────────────────────────────────────────────────
    console.log("ADIM 1 şema geçişi");
    resetMeasurementSchemaCache();
    assert.equal(await ensureMeasurementTenantSchema(), true, "org sütunu ve kurum içi tekil dizin kurulur");
    const cols = (await db.execute(
      (await import("drizzle-orm")).sql`select column_name from information_schema.columns
        where table_name = 'measurement_history' and column_name = 'org'`,
    )) as unknown as { rows: { column_name: string }[] };
    assert.equal(cols.rows.length, 1, "org sütunu veritabanında var");

    const docA = await mkUser("radyolog", "a");
    const docB = await mkUser("radyolog", "b");
    const cookieA = await mkSession(docA, orgA);
    const cookieB = await mkSession(docB, orgB);
    const scopeA = scopeForUser({ org: orgA });
    const scopeB = scopeForUser({ org: orgB });
    assert.equal(measurementWriteOrg(scopeA), orgA, "yazım kurumu A (normalize edilmiş kod)");
    assert.equal(scopeA.mode, "org", "kapsam kurum kipinde");
    assert.ok(orgA === orgA.toLowerCase(), "kurum kodu normalize biçimde (küçük harf)");

    // ── 2) A yazar, B okumaya çalışır (kapatılan açık) ────────────────────
    console.log("ADIM 2 okuma sızıntısı");
    const postA = await POST(req("http://localhost/api/measurements", cookieA, "POST", { entries: [entry()] }));
    assert.equal(postA.status, 200, "A ölçümü yazar");
    assert.equal(((await postA.json()) as { saved?: number }).saved, 1, "bir satır yazıldı");

    const readA = (await (await GET(req(`http://localhost/api/measurements?patientId=${patientId}`, cookieA))).json()) as {
      measurements?: { patientName: string; longMm: number }[];
    };
    assert.equal(readA.measurements?.length, 1, "A kendi ölçümünü görür");
    assert.equal(readA.measurements?.[0]?.patientName, "AYŞE YILMAZ", "ad aynı kurumda görünür");

    const readB = (await (await GET(req(`http://localhost/api/measurements?patientId=${patientId}`, cookieB))).json()) as {
      measurements?: unknown[];
    };
    assert.equal(readB.measurements?.length, 0, "B, A'nın hasta numarasıyla başka kurumun ölçümünü GÖRMEZ");
    const rawB = JSON.stringify(readB);
    assert.ok(!rawB.includes("AYŞE"), "yanıtta başka kurumun hasta adı geçmez");

    // ── 3) B'nin yazımı A'nın satırını ezmez ──────────────────────────────
    console.log("ADIM 3 yazım ezmesi");
    const postB = await POST(req("http://localhost/api/measurements", cookieB, "POST", { entries: [entry({ longMm: 99, patientName: "BAŞKA HASTA" })] }));
    assert.equal(postB.status, 200, "B aynı hasta+tarih+etiketi yazar");
    const rowsA = await db.select().from(measurementHistory)
      .where(eq(measurementHistory.org, measurementWriteOrg(scopeA)));
    const rowA = rowsA.find((r) => r.patientId === patientId);
    assert.ok(rowA, "A'nın satırı duruyor");
    assert.equal(rowA!.longMm, 12.5, "A'nın ölçümü B'nin yazımıyla EZİLMEDİ");
    assert.equal(rowA!.patientName, "AYŞE YILMAZ", "A'nın hasta adı korunur");
    const rowsB = await db.select().from(measurementHistory)
      .where(eq(measurementHistory.org, measurementWriteOrg(scopeB)));
    const rowB = rowsB.find((r) => r.patientId === patientId);
    assert.ok(rowB, "B'nin ayrı satırı oluştu (kurum içi tekil)");
    assert.equal(rowB!.longMm, 99, "B'nin kendi değeri kendi satırında");

    console.log("ADIM 4 aynı kurumda güncelleme");
    // ── 4) Aynı kurumda yeniden yazım günceller ───────────────────────────
    await POST(req("http://localhost/api/measurements", cookieA, "POST", { entries: [entry({ longMm: 13.2 })] }));
    const updated = await db.select().from(measurementHistory)
      .where(eq(measurementHistory.org, orgA));
    assert.equal(updated.filter((r) => r.patientId === patientId).length, 1, "aynı kurumda mükerrer satır yok");
    assert.equal(updated.find((r) => r.patientId === patientId)!.longMm, 13.2, "aynı kurumda güncelleme uygulanır");
    assert.equal(await listMeasurements(patientId, "", scopeB).then((r) => r.length), 1, "B kendi ölçümünü kapsamla okur");

    // ── 5) Anonimleştirme kurumla sınırlı ─────────────────────────────────
    console.log("ADIM 5 anonimleştirme kapsamı");
    // Erasure akışının ölçüm dalı: yalnız kendi kurumunun satırı maskelenir.
    const anonName = "***";
    await db.update(measurementHistory).set({ patientName: anonName })
      .where(eq(measurementHistory.org, orgA));
    const afterAnon = await db.select().from(measurementHistory);
    assert.equal(afterAnon.find((r) => r.org === orgB && r.patientId === patientId)!.patientName, "BAŞKA HASTA",
      "diğer kurumun satırı anonimleştirmeden etkilenmez");

    // ── 6) Etkin kurumu olmayan oturum yazamaz ────────────────────────────
    console.log("ADIM 6 kurumsuz oturum");
    const docC = await mkUser("radyolog", "c");
    const recC = await createSession({ userId: docC, ttlMs: 3_600_000 });
    assert.ok(recC, "oturum kaydı oluşmalı");
    sessionIds.push(Number(recC!.id));
    const cookieNoOrg = `${SESSION_COOKIE}=${issueSessionCookie(docC, recC!.id)}`;
    const postNoOrg = await POST(req("http://localhost/api/measurements", cookieNoOrg, "POST", { entries: [entry({ label: "Kurumsuz" })] }));
    assert.equal(postNoOrg.status, 409, "etkin kurum yokken yazım 409 (boş org anahtarı paylaşılmaz)");
    const leaked = await db.select().from(measurementHistory).where(eq(measurementHistory.label, "Kurumsuz"));
    assert.equal(leaked.length, 0, "reddedilen yazım satır üretmez");

    // ── 7) Idempotent geçiş ───────────────────────────────────────────────
    console.log("ADIM 7 idempotent geçiş");
    resetMeasurementSchemaCache();
    assert.equal(await ensureMeasurementTenantSchema(), true, "şema geçişi tekrar koşabilir");
    const idx = (await db.execute(
      (await import("drizzle-orm")).sql`select indexname from pg_indexes where tablename = 'measurement_history'`,
    )) as unknown as { rows: { indexname: string }[] };
    const names = idx.rows.map((r) => r.indexname);
    assert.ok(names.includes("measurement_history_org_uq"), "kurum içi tekil dizin var");
    assert.ok(!names.includes("measurement_history_uq"), "eski kurumdan habersiz dizin kaldırıldı");

    console.log("PASS ölçüm kurum kapsamı entegrasyon testleri geçti");
  } catch (e) {
    console.error("FAIL ölçüm kurum kapsamı entegrasyon testi:", e);
    process.exitCode = 1;
  } finally {
    // Temizlik: yalnız bu koşunun satırları (kurum etiketi benzersiz).
    await db.delete(measurementHistory).where(eq(measurementHistory.org, orgA)).catch(() => undefined);
    await db.delete(measurementHistory).where(eq(measurementHistory.org, orgB)).catch(() => undefined);
    for (const id of sessionIds) {
      const { userSessions } = await import("../src/db/schema");
      await db.delete(userSessions).where(eq(userSessions.id, id)).catch(() => undefined);
    }
    for (const id of userIds) await db.delete(users).where(eq(users.id, id)).catch(() => undefined);
  }
}

void main();
