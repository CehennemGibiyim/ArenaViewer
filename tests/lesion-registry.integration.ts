/**
 * Nodül/lezyon kayıt defteri — GERÇEK PostgreSQL entegrasyon testi (a-track).
 *
 *   DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55432/app_db \
 *   LESION_REGISTRY_INTEGRATION=1 npm run test:lesion-registry-integration
 *
 * Sınananlar:
 *   1. şema/indeks kurulumu,
 *   2. kurum kapsamı: A kurumunun lezyonu B kurumuna görünmez; aynı istemci
 *      kimliği B'de ayrı satır olur (kurumlar birbirinin üzerine yazmaz),
 *   3. eşzamanlı düzenleme: bayat `updatedAt` → çakışma (yazım yok),
 *   4. güncel sürümle güncelleme + son değiştiren adı,
 *   5. yerel içe aktarma işareti (`… (içe aktarma)`),
 *   6. silme: bayat sürüm → çakışma, güncel sürüm → gerçekten siler.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

async function main() {
  if (process.env.LESION_REGISTRY_INTEGRATION !== "1" || !process.env.DATABASE_URL) {
    console.log(
      "ATLANDI: lezyon kayıt defteri entegrasyon testi ayrılmış bir veritabanı ister.\n" +
        "  DATABASE_URL=postgresql://… LESION_REGISTRY_INTEGRATION=1 npm run test:lesion-registry-integration",
    );
    return;
  }
  process.env.TENANT_ISOLATION = "org";
  const { db } = await import("../src/db/index");
  const { eq, like } = await import("drizzle-orm");
  const { lesionRegistry } = await import("../src/db/schema");
  const { ensureLesionSchema, listLesions, upsertLesion, deleteLesion } = await import("../src/lib/server/lesionRepo");
  const { scopeForUser } = await import("../src/lib/server/tenantRepo");
  const { normalizeLesion } = await import("../src/lib/lesionRegistry");

  assert.equal(await ensureLesionSchema(), true, "şema kuruldu");

  const tag = randomUUID().slice(0, 8);
  const patient = `H-${tag}`;
  const orgA = `org-a-${tag}`;
  const orgB = `org-b-${tag}`;
  const scopeA = scopeForUser({ org: orgA });
  const scopeB = scopeForUser({ org: orgB });
  assert.equal(scopeA.mode, "org", "A kapsamı kurum");

  const base = normalizeLesion({
    clientId: `les-${tag}`,
    label: "N1",
    location: "SÜL",
    kind: "solid",
    points: [{ date: "2026-01-05", diameterMm: 8 }],
  });
  assert.equal(base.ok, true);
  if (!base.ok) return;
  const actorA = { id: null, name: "Dr. A" };

  try {
    const created = await upsertLesion(patient, base.value, scopeA, actorA);
    assert.equal(created.ok && created.created, true, "A kurumunda oluşturuldu");
    if (!created.ok) return;
    const v1 = created.lesion.updatedAt;

    // 2 — kurum kapsamı
    assert.equal((await listLesions(patient, scopeA)).length, 1, "A kendi kaydını görür");
    assert.equal((await listLesions(patient, scopeB)).length, 0, "B, A'nın kaydını görmez");
    const byB = await upsertLesion(patient, base.value, scopeB, { id: null, name: "Dr. B" }, "import");
    assert.equal(byB.ok && byB.created, true, "aynı clientId B'de ayrı satır");
    if (!byB.ok) return;
    assert.notEqual(byB.lesion.createdByName, created.lesion.createdByName, "B satırı ayrı");
    assert.match(byB.lesion.createdByName, /içe aktarma/, "içe aktarma işareti");
    assert.equal((await listLesions(patient, scopeA)).length, 1, "A listesi hâlâ tek satır");

    // 3 — bayat sürüm çakışır, yazım yapılmaz
    const stale = normalizeLesion({ ...base.value, points: [{ date: "2026-01-05", diameterMm: 8 }, { date: "2026-02-01", diameterMm: 9 }], updatedAt: new Date(Date.parse(v1) - 60_000).toISOString() });
    assert.equal(stale.ok, true);
    if (!stale.ok) return;
    const conflicted = await upsertLesion(patient, stale.value, scopeA, actorA);
    assert.equal(conflicted.ok, false, "bayat yazım reddedildi");
    assert.equal((conflicted as { conflict?: boolean }).conflict, true, "çakışma döndü");
    const afterStale = await listLesions(patient, scopeA);
    assert.equal(afterStale[0].points.length, 1, "bayat yazım uygulanmadı");

    // 4 — güncel sürümle güncelleme
    const fresh = normalizeLesion({ ...base.value, points: [{ date: "2026-01-05", diameterMm: 8 }, { date: "2026-02-01", diameterMm: 9 }], updatedAt: v1 });
    assert.equal(fresh.ok, true);
    if (!fresh.ok) return;
    const updated = await upsertLesion(patient, fresh.value, scopeA, { id: null, name: "Dr. C" });
    assert.equal(updated.ok && !updated.created, true, "güncellendi");
    if (!updated.ok) return;
    assert.equal(updated.lesion.updatedByName, "Dr. C", "son değiştiren");
    assert.equal(updated.lesion.points.length, 2, "iki ölçüm");
    assert.ok(Date.parse(updated.lesion.updatedAt) >= Date.parse(v1), "updatedAt ilerledi");

    // 5 — silme
    const staleDelete = await deleteLesion(patient, base.value.clientId, v1, scopeA);
    assert.equal(staleDelete.deleted, false, "bayat sürümle silme reddedildi");
    assert.ok(staleDelete.conflict, "çakışma satırı döndü");
    assert.equal((await deleteLesion(patient, base.value.clientId, updated.lesion.updatedAt, scopeA)).deleted, true, "güncel sürümle silindi");
    assert.equal((await listLesions(patient, scopeA)).length, 0, "A listesi boş");
    // B satırı silinmedi
    assert.equal((await listLesions(patient, scopeB)).length, 1, "B satırı etkilenmedi");
    assert.equal((await deleteLesion(patient, base.value.clientId, undefined, scopeB)).deleted, true, "B kendi satırını sildi");
  } finally {
    await db.delete(lesionRegistry).where(eq(lesionRegistry.patientKey, patient));
    await db.delete(lesionRegistry).where(like(lesionRegistry.patientKey, `H-${tag}%`));
  }

  console.log("lesion-registry-integration: tüm senaryolar geçti");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
