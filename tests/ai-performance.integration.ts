/**
 * AI performans ucu — **gerçek** Postgres + gerçek oturum + gerçek rota.
 *
 * Neden: metrik yanlışsa yönetici yanlış karar verir. Üç sessiz hata vardı:
 *  1. Aynı çalışmanın **revizyonları** ayrı ayrı sayılıyordu → "gösterilen"
 *     şişiyor, PPV bozuluyordu (bir bulgu bir kez gösterilmiş olsa da).
 *  2. Satırlar **motor** adıyla gruplanıyordu; oysa hekim geri bildirimi beyan
 *     edilen **model** ve model kartı sürümüne göre yorumlanmalı.
 *  3. Önbellek başlığı yoktu; performans yanıtı ara katman önbelleğine düşebilirdi.
 *
 * Çalıştırma: `AI_PERFORMANCE_INTEGRATION_TEST=1` + ayrılmış test veritabanı.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";

async function main() {
  if (process.env.AI_PERFORMANCE_INTEGRATION_TEST !== "1" || !process.env.DATABASE_URL) {
    console.log("ATLANDI ai-performans entegrasyonu: AI_PERFORMANCE_INTEGRATION_TEST=1 ve DATABASE_URL gerekli");
    return;
  }
  process.env.AUTH_MODE = "hesap";
  process.env.SESSION_SECRET ??= "ci-only-signing-secret-not-for-production";

  const { db, pool } = await import("../src/db");
  const { studies, reports, users } = await import("../src/db/schema");
  const { issueSessionCookie, SESSION_COOKIE } = await import("../src/lib/server/session");
  const { GET } = await import("../src/app/api/ai/performance/route");

  const token = randomUUID();
  const studyIds: number[] = [];
  const userIds: number[] = [];
  const request = (uid?: number) =>
    new NextRequest("http://localhost/api/ai/performance", uid
      ? { headers: { cookie: `${SESSION_COOKIE}=${issueSessionCookie(uid)}` } }
      : {});

  try {
    for (const role of ["radyolog", "teknisyen"]) {
      const [u] = await db.insert(users)
        .values({ username: `${role}-${token.slice(0, 8)}`, passwordHash: "-", fullName: "Test", role })
        .returning({ id: users.id });
      userIds.push(u!.id);
    }

    // Yetki: oturumsuz 401, yetkisiz rol 403.
    assert.equal((await GET(request())).status, 401, "oturumsuz istek 401");
    assert.equal((await GET(request(userIds[1]!))).status, 403, "teknisyen 403");

    for (let i = 0; i < 2; i++) {
      const [s] = await db.insert(studies)
        .values({ studyUid: `${token}.${i}`, modality: "CT", bodyPart: "HEAD", seriesDescription: "perf-test" })
        .returning({ id: studies.id });
      studyIds.push(s!.id);
    }

    const finding = (id: string, category = "Nodul", source = "ai-model") => ({ id, category, source });
    const engine = `test-${token.slice(0, 8)}`;
    await db.insert(reports).values([
      // Çalışma 1: önce reddedilmiş bir revizyon, sonra taslak rapor.
      { studyId: studyIds[0]!, engine, aiModel: "model-A", status: "onaylandi",
        findingsJson: [finding("old")], findingsApproval: { old: "reddedildi" } },
      { studyId: studyIds[0]!, engine, aiModel: "model-A", status: "taslak",
        modelCard: JSON.stringify({ version: "v1" }),
        findingsJson: [finding("a"), finding("b"), finding("c"), finding("d"),
          finding("m", "Hekim", "manual"), finding("system", "Sistem")],
        findingsApproval: { a: "onaylandi", b: "reddedildi", c: "duzenlendi" } },
      // Çalışma 2: başka model, kart bilgisi yok.
      { studyId: studyIds[1]!, engine, aiModel: "model-B", status: "onaylandi",
        findingsJson: [finding("e")], findingsApproval: { e: "onaylandi" } },
    ]);

    const response = await GET(request(userIds[0]!));
    assert.equal(response.status, 200, "yönetici/radyolog 200");
    assert.equal(response.headers.get("cache-control"), "no-store", "yanıt önbelleklenmez");

    const data = await response.json();
    const rows = (data.rows as Array<Record<string, unknown>>).filter((r) => r.engine === engine);
    const rowOf = (model: string, category = "Nodul") =>
      rows.find((r) => r.model === model && r.category === category);

    // 1) Çalışma başına yalnız son rapor: eski revizyonun "reddedildi"i sayılmaz.
    const a = rowOf("model-A")!;
    assert.ok(a, "model-A satırı var (motor değil MODEL bazlı)");
    assert.equal(a.cardVersion, "v1", "beyan edilen kart sürümü modelCard'tan okunur");
    assert.deepEqual(
      [a.shown, a.approved, a.rejected, a.edited, a.pending],
      [4, 1, 1, 1, 1],
      "yalnız son rapor sayıldı (4 aday; eski revizyonun reddi yok)",
    );
    assert.equal(a.ppv, 0.5, "PPV = onaylanan / (onaylanan + reddedilen)");
    assert.equal(rows.find((r) => r.category === "Hekim")?.manualAdded, 1, "hekim eklemesi ayrı sayılır");
    assert.equal(rowOf("model-B")?.cardVersion, "Bilinmiyor", "kart yoksa 'Bilinmiyor'");
    assert.equal(rowOf("model-B")?.ppv, 1, "model-B PPV");

    // 2) Saydamlık alanları: kaç çalışma, kaç taslak.
    assert.ok((data.studies as number) >= 1, "studies sayısı raporlanır");
    assert.ok((data.draftReports as number) >= 1, "taslak rapor sayısı raporlanır");
    assert.match(String(data.note), /yalnız en son rapor/i, "not dedupe'u açıkça yazar");

    // 3) Kalibrasyon: güven puanı olmayan bulgular kalibrasyona girmez.
    assert.equal((data.calibration as unknown[]).length, 0, "güven yoksa kalibrasyon boş");

    console.log("PASS AI performans: çalışma başına son rapor, model + kart sürümü, yetki, no-store");
  } finally {
    for (const id of studyIds) await db.delete(reports).where(eq(reports.studyId, id));
    for (const id of studyIds) await db.delete(studies).where(eq(studies.id, id));
    for (const id of userIds) await db.delete(users).where(eq(users.id, id));
    await pool.end();
  }
}

main().catch((e) => {
  console.error("AI performans entegrasyon testi başarısız:", e);
  process.exit(1);
});
