/**
 * g-kms — rotasyon **yürütme** katmanı testleri.
 *
 * İki bölüm:
 *  1. Saf/kaynak denetimleri (DB'siz): kapsam listesi, tek yürütme yolu, cron
 *     ucu kimlik kuralları, betik.
 *  2. GERÇEK PostgreSQL + gerçek şifreleme halkası (iki anahtar): eski
 *     anahtarla yazılmış kayıtlar yeni anahtara taşınır, ayar tablosu da
 *     kapsama girer ve çözülemeyen kayıt rotasyonu DURDURUR.
 *
 * Bölüm 2 yalnız `KEYROT_INTEGRATION=1` + `DATABASE_URL` ile koşar.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomBytes, randomUUID } from "node:crypto";

const read = (p: string) => readFileSync(p, "utf8");

async function safKontroller() {
  // Kapsam: settings.value DAHİL (daha önce rotasyon planına hiç girmiyordu).
  const kaynak = read("src/lib/server/keyRotationRun.ts");
  assert.match(kaynak, /\{ target: "settings", field: "value" \}/, "ayar tablosu rotasyon kapsamında");
  assert.match(kaynak, /appSettings\)\.set\(\{ value: next \}\)/, "ayar satırı yeniden şifreleniyor");
  assert.match(kaynak, /plan\.unreadable\.length > 0/, "çözülemeyen kayıt varsa durur");
  assert.match(kaynak, /security\.rotation_blocked|blocked:/);

  // Tek yürütme yolu: panel + cron ucu + betik aynı fonksiyonu çağırır.
  const panel = read("src/app/api/admin/keyring/route.ts");
  assert.match(panel, /runKeyRotation\(\{ limit: b\.limit \}\)/, "panel paylaşılan yürütücüyü çağırır");
  assert.doesNotMatch(panel, /db\s*\.\s*update\(studies\)/, "panelde kopya yeniden şifreleme döngüsü kalmadı");
  const cron = read("src/app/api/admin/keyring/rotate-sweep/route.ts");
  assert.match(cron, /timingSafeEqual/, "cron ucu sabit zamanlı sır karşılaştırır");
  assert.match(cron, /if \(!authRequired\(\)\)/, "demo modunda oturum yolu kapalı");
  assert.match(cron, /security\.key_rotate_auto/);
  assert.doesNotMatch(cron, /newKey|dataEncryptionKeys/, "cron ucu anahtar değeri döndürmez/göstermez");
  const betik = read("scripts/key-rotate.mjs");
  assert.match(betik, /rotate-sweep/, "betik HTTP yolunu kullanır");
  assert.match(betik, /--direct/);
  assert.match(betik, /--until-done/);
  assert.match(betik, /runKeyRotation/, "direct yol aynı yürütücüyü kullanır");
  console.log("PASS g-kms kaynak: kapsam (ayar dahil), tek yürütücü, cron kimliği, betik");
}

async function entegrasyon() {
  const { db, pool } = await import("../src/db/index");
  const { appSettings, reports: reportsT, studies: studiesT } = await import("../src/db/schema");
  const { eq } = await import("drizzle-orm");
  const crypto = await import("../src/lib/server/crypto");
  const { runKeyRotation } = await import("../src/lib/server/keyRotationRun");
  const { rotationProgress, planRotation, describeRotation } = await import("../src/lib/keyRotation");

  const tag = randomUUID().slice(0, 8);
  const k1 = randomBytes(32);
  const k2 = randomBytes(32);
  const b64 = (b: Buffer) => b.toString("base64");

  // 1) Yalnız eski anahtar halkada: kayıtlar v1 anahtarıyla yazılır.
  process.env.DATA_ENCRYPTION_KEYS = b64(k1);
  delete process.env.DATA_ENCRYPTION_KEY;
  crypto.resetKeyring();
  const eskiKid = crypto.getKeyring().current;
  const hastaAdi = crypto.encryptText(`TEST HASTA ${tag}`);
  const klinik = crypto.encryptText(`klinik bilgi ${tag}`);
  const ayarDegeri = crypto.encryptText(`ayar sırrı ${tag}`);

  let studyId = 0;
  let reportId = 0;
  const ayarKey = `test.rot.${tag}`;
  try {
    studyId = (await db.insert(studiesT).values({
      studyUid: `1.2.826.0.1.${tag}`, modality: "CT", bodyPart: "HEAD", seriesDescription: "BT",
      patientName: hastaAdi, patientId: "PID",
    }).returning({ id: studiesT.id }))[0].id;
    reportId = (await db.insert(reportsT).values({ studyId, clinicalInfo: klinik }).returning({ id: reportsT.id }))[0].id;
    await db.insert(appSettings).values({ key: ayarKey, value: ayarDegeri }).onConflictDoUpdate({ target: appSettings.key, set: { value: ayarDegeri } });

    // 2) Yeni anahtar halkaya eklenir (en sağdaki yazar).
    process.env.DATA_ENCRYPTION_KEYS = `${b64(k1)},${b64(k2)}`;
    crypto.resetKeyring();
    const yeniKid = crypto.getKeyring().current;
    assert.notEqual(yeniKid, eskiKid, "yeni anahtar aktif");
    assert.ok(crypto.getKeyring().keys.has(eskiKid), "eski anahtar çözme için halkada");

    // 3) Rotasyon koşar: kayıtlar yeni anahtara taşınır.
    const run = await runKeyRotation({ limit: 500 });
    assert.equal(run.ok, true, "rotasyon durmadı");
    assert.ok(run.written > 0, "en az bir kayıt yeniden şifrelendi");
    assert.equal(run.blocked, null);

    const s = (await db.select().from(studiesT).where(eq(studiesT.id, studyId)).limit(1))[0];
    assert.equal(crypto.encryptionKeyId(s.patientName), yeniKid, "hasta adı yeni anahtarda");
    assert.equal(crypto.decryptText(s.patientName), `TEST HASTA ${tag}`, "içerik bozulmadı");
    const r = (await db.select().from(reportsT).where(eq(reportsT.id, reportId)).limit(1))[0];
    assert.equal(crypto.encryptionKeyId(r.clinicalInfo), yeniKid, "klinik bilgi yeni anahtarda");
    const a = (await db.select().from(appSettings).where(eq(appSettings.key, ayarKey)).limit(1))[0];
    assert.equal(crypto.encryptionKeyId(a.value), yeniKid, "AYAR satırı yeni anahtarda (kapsam boşluğu kapandı)");
    assert.equal(crypto.decryptText(a.value), `ayar sırrı ${tag}`);

    // 4) Eski anahtar halkadan çıkarılınca kayıtlar HÂLÂ okunur.
    process.env.DATA_ENCRYPTION_KEYS = b64(k2);
    crypto.resetKeyring();
    const s2 = (await db.select().from(studiesT).where(eq(studiesT.id, studyId)).limit(1))[0];
    assert.equal(crypto.decryptText(s2.patientName), `TEST HASTA ${tag}`, "eski anahtar atıldıktan sonra okunur");

    // 5) Çözülemeyen kayıt: rotasyon DURUR (anahtar kaybı sinyali).
    const plan = planRotation(
      [
        { target: "settings", id: 0, field: "a", value: "enc:v2:deadbeef:AAAA" },
        { target: "settings", id: 0, field: "b", value: "enc:v1:AAAA" },
        { target: "settings", id: 0, field: "c", value: "düz metin" },
      ],
      { currentKid: yeniKid, isEncrypted: crypto.isEncrypted, keyIdOf: crypto.encryptionKeyId, decrypt: crypto.decryptText },
    );
    assert.equal(plan.unreadable.length, 2, "tanınmayan anahtar kimlikleri çözülemez sayılır");
    assert.equal(plan.plaintext.length, 1, "açık değer ayrı listede");
    const prog = rotationProgress(plan, 0);
    assert.equal(prog.safeToDropOldKeys, false, "çözülemeyen varken eski anahtar atılamaz");
    assert.match(describeRotation(plan), /ÇÖZÜLEMEDİ/i, "özet çözülemeyen kaydı büyük harfle gösterir");

    // 6) İkinci tur: kalan yok demeli (idempotentlik).
    const run2 = await runKeyRotation({ limit: 500 });
    assert.equal(run2.written, 0, "ikinci turda yazılacak kayıt yok");
    assert.equal(run2.remaining, 0);

    console.log(`PASS g-kms rotasyon (DB): ${run.written} kayıt yeni anahtara taşındı, ayar satırı dahil; eski anahtar atıldıktan sonra okunuyor; çözülemeyen kayıt DURDURUYOR.`);
  } finally {
    if (reportId) await db.delete(reportsT).where(eq(reportsT.id, reportId)).catch(() => {});
    if (studyId) await db.delete(studiesT).where(eq(studiesT.id, studyId)).catch(() => {});
    await db.delete(appSettings).where(eq(appSettings.key, ayarKey)).catch(() => {});
    await pool.end().catch(() => {});
  }
}

async function main() {
  await safKontroller();
  if (process.env.KEYROT_INTEGRATION !== "1" || !process.env.DATABASE_URL) {
    console.log("ATLANDI g-kms rotasyon DB testi (KEYROT_INTEGRATION=1 + DATABASE_URL gerekli).");
    return;
  }
  await entegrasyon();
}

main().catch((e) => { console.error(e); process.exit(1); });
