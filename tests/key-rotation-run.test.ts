/**
 * g-kms — rotasyon **yürütme** katmanı testleri.
 *
 * İki bölüm:
 *  1. Saf/kaynak denetimleri (DB'siz): tek yürütme yolu, cron ucu kimlik
 *     kuralları, betik; şifreleyen her kod yolunun kapsamda olması.
 *  2. GERÇEK PostgreSQL + gerçek şifreleme halkası + gerçek depo: kapsamdaki her
 *     alan ve dosya eski anahtarla yazılır, taşınır ve eski anahtar atıldıktan
 *     sonra okunur; çözülemeyen kayıt rotasyonu DURDURUR.
 *
 * Bölüm 2 yalnız `KEYROT_INTEGRATION=1` + `DATABASE_URL` ile koşar.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { randomBytes, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";

const dbVar = !!process.env.DATABASE_URL;
// Kapsam denetimi modülü yalnız içe aktarır, bağlanmaz; DB adresi olmadan da koşsun.
process.env.DATABASE_URL ??= "postgresql://postgres:postgres@127.0.0.1:5432/app_db";

const read = (p: string) => readFileSync(p, "utf8");

async function safKontroller() {
  const kaynak = read("src/lib/server/keyRotationRun.ts");
  assert.match(kaynak, /plan\.unreadable\.length > 0/, "çözülemeyen kayıt varsa durur");

  // Tek yürütme yolu: panel + cron ucu + betik aynı fonksiyonu çağırır.
  const panel = read("src/app/api/admin/keyring/route.ts");
  assert.match(panel, /runKeyRotation\(\{ limit: b\.limit \}\)/, "panel paylaşılan yürütücüyü çağırır");
  assert.doesNotMatch(panel, /db\s*\.\s*update\(studies\)/, "panelde kopya yeniden şifreleme döngüsü kalmadı");
  const cron = read("src/app/api/admin/keyring/rotate-sweep/route.ts");
  assert.match(cron, /timingSafeEqual/, "cron ucu sabit zamanlı sır karşılaştırır");
  assert.match(cron, /if \(!authRequired\(\)\)/, "demo modunda oturum yolu kapalı");
  assert.match(cron, /security\.key_rotate_auto/);
  assert.doesNotMatch(cron, /newKey|dataEncryptionKeys/, "cron ucu anahtar değeri döndürmez/göstermez");
  assert.doesNotMatch(cron.slice(cron.indexOf("export async function GET")), /currentKid\(/, "oturumsuz durum ucu anahtar kimliğini vermez");
  const betik = read("scripts/key-rotate.mjs");
  assert.match(betik, /rotate-sweep/, "betik HTTP yolunu kullanır");
  assert.match(betik, /--direct/);
  assert.match(betik, /--until-done/);
  assert.match(betik, /runKeyRotation/, "direct yol aynı yürütücüyü kullanır");
  console.log("PASS g-kms kaynak: kapsam (ayar dahil), tek yürütücü, cron kimliği, betik");
}

/**
 * Şifreleme çağrısı yapan her dosya ve yazdığı alan. Yeni bir çağrı eklendiğinde
 * test düşer: alan rotasyon kapsamına da girmelidir, yoksa eski anahtar atılınca
 * kalıcı olarak okunamaz hâle gelir. Değeri boş olanların nedeni yanında yazar.
 */
const SIFRELEYENLER: Record<string, string[]> = {
  "src/app/api/reports/route.ts": ["reports.clinicalInfo", "reports.keyImageDataUrl"],
  "src/app/api/settings/route.ts": ["settings.value"],
  "src/app/api/state/route.ts": ["study_state.keyImages"],
  "src/lib/server/adminMaintenance.ts": ["studies.patientName", "studies.patientId", "reports.clinicalInfo", "reports.keyImageDataUrl"],
  "src/lib/server/adtRepo.ts": ["studies.patientName", "studies.patientId"],
  "src/lib/server/auditArchive.ts": [], // imzalı delil: yeniden şifrelenmez, dropOldKeyBlockers bildirir
  "src/lib/server/batchImportRepo.ts": ["batch_import_queue.payloadCipher"],
  "src/lib/server/cstoreRepo.ts": ["cstore_queue.payloadCipher"],
  "src/lib/server/doseRecordRepo.ts": ["dose_records.patientId"],
  "src/lib/server/emailIdentityRepo.ts": ["users.emailCipher"],
  "src/lib/server/fhirRepo.ts": ["settings.value"],
  "src/lib/server/keyRotationRun.ts": [], // rotasyonun kendisi
  "src/lib/server/patientRecords.ts": ["dose_records.patientId"],
  "src/lib/server/pushSubscriptions.ts": ["push_subscriptions.endpointEnc", "push_subscriptions.p256dhEnc", "push_subscriptions.authEnc"],
  "src/lib/server/resultRepo.ts": ["his_results.textCipher"],
  "src/lib/server/shareRepo.ts": ["files.share-image"],
  "src/lib/server/storeInstance.ts": ["files.dicom"],
  "src/lib/server/stowQueueRepo.ts": ["stow_queue.payloadCipher"],
  "src/lib/server/studyFileRepo.ts": ["files.dicom"],
  "src/lib/server/studyRepo.ts": ["studies.patientName", "studies.patientId"],
};

async function kapsamKontrolu() {
  const { rotationScope } = await import("../src/lib/server/keyRotationRun");
  const kapsam = new Set(rotationScope());
  const cagiranlar = (readdirSync("src", { recursive: true }) as string[])
    .map((f) => `src/${f.replaceAll("\\", "/")}`)
    .filter((f) => /\.tsx?$/.test(f) && f !== "src/lib/server/crypto.ts" && /\bencrypt(Text|Buffer)\(/.test(read(f)))
    .sort();
  assert.deepEqual(cagiranlar, Object.keys(SIFRELEYENLER).sort(), "şifreleyen dosya listesi değişti: yeni alan rotasyon kapsamına da eklenmeli");
  for (const [dosya, alanlar] of Object.entries(SIFRELEYENLER)) {
    for (const alan of alanlar) assert.ok(kapsam.has(alan), `${dosya} → ${alan} rotasyon kapsamında değil`);
  }
  const yazilan = new Set(Object.values(SIFRELEYENLER).flat());
  for (const alan of kapsam) assert.ok(yazilan.has(alan), `kapsamdaki ${alan} alanını hiçbir kod yazmıyor`);
  console.log(`PASS g-kms kapsam: şifreleyen ${cagiranlar.length} dosyanın yazdığı ${kapsam.size} alanın hepsi rotasyonda`);
}

async function entegrasyon() {
  const { db, pool } = await import("../src/db/index");
  const t = await import("../src/db/schema");
  const { eq, inArray, like } = await import("drizzle-orm");
  const crypto = await import("../src/lib/server/crypto");
  const { runKeyRotation, rotationStatus, dropOldKeyBlockers } = await import("../src/lib/server/keyRotationRun");
  const { rotationProgress, planRotation, describeRotation } = await import("../src/lib/keyRotation");
  const { resetStorage, setStorage } = await import("../src/lib/server/storage");
  const { FsStorage } = await import("../src/lib/storageAdapter");
  const { shareImageKey } = await import("../src/lib/shareImage");

  const tag = randomUUID().slice(0, 8);
  const b64 = (b: Buffer) => b.toString("base64");
  const k1 = randomBytes(32);
  const k2 = randomBytes(32);
  const halka = (...keys: Buffer[]) => {
    process.env.DATA_ENCRYPTION_KEYS = keys.map(b64).join(",");
    crypto.resetKeyring();
    return crypto.getKeyring().current;
  };
  // Depo geçici bir dizindir; veritabanındaki başka kayıtlar bu testin anahtarıyla açılmaz.
  const dizin = mkdtempSync(path.join(tmpdir(), "av-rot-"));
  const depo = new FsStorage(dizin);
  setStorage(depo);

  delete process.env.DATA_ENCRYPTION_KEY;
  const eskiKid = halka(k1);
  const enc = (s: string) => crypto.encryptText(`${s} ${tag}`);
  const uid = `1.2.826.0.1.${Date.now()}`;
  const token = randomBytes(24).toString("hex");
  const ids: Record<string, number> = {};
  const ilk = async (rows: Promise<{ id: number }[]>) => (await rows)[0]!.id;
  const oncekiImlec = (await db.select().from(t.appSettings).where(eq(t.appSettings.key, "keyRotation.files")))[0]?.value;

  try {
    // 1) Yalnız eski anahtar halkada: kapsamdaki her alana bir kayıt yazılır.
    ids.study = await ilk(db.insert(t.studies).values({ studyUid: uid, modality: "CT", bodyPart: "HEAD", seriesDescription: "BT", patientName: enc("ad"), patientId: enc("no") }).returning({ id: t.studies.id }));
    ids.report = await ilk(db.insert(t.reports).values({ studyId: ids.study, clinicalInfo: enc("klinik"), keyImageDataUrl: enc("kesit") }).returning({ id: t.reports.id }));
    ids.state = await ilk(db.insert(t.studyState).values({ studyUid: uid, seriesKey: "s", keyImages: enc("anahtar görüntü") }).returning({ id: t.studyState.id }));
    ids.user = await ilk(db.insert(t.users).values({ username: `rot-${tag}`, passwordHash: "x", fullName: "Rotasyon", role: "yonetici", emailCipher: enc("eposta") }).returning({ id: t.users.id }));
    ids.dose = await ilk(db.insert(t.doseRecords).values({ studyUid: uid, patientId: enc("doz no") }).returning({ id: t.doseRecords.id }));
    ids.result = await ilk(db.insert(t.hisResults).values({ batchId: tag, accessionNumber: tag, textCipher: enc("sonuç") }).returning({ id: t.hisResults.id }));
    ids.push = await ilk(db.insert(t.pushSubscriptions).values({ userId: ids.user, tag, endpointEnc: enc("uç"), p256dhEnc: enc("p256"), authEnc: enc("auth") }).returning({ id: t.pushSubscriptions.id }));
    ids.stow = await ilk(db.insert(t.stowQueue).values({ kind: "seg", studyUid: uid, payloadCipher: enc("stow") }).returning({ id: t.stowQueue.id }));
    ids.cstore = await ilk(db.insert(t.cstoreQueue).values({ batchId: tag, name: "a", studyUid: uid, payloadCipher: enc("cstore") }).returning({ id: t.cstoreQueue.id }));
    ids.batch = await ilk(db.insert(t.batchImportQueue).values({ batchId: tag, name: "a", size: 1, payloadCipher: enc("toplu") }).returning({ id: t.batchImportQueue.id }));
    // Kuyrukta yükü olmayan satır (tamamlanmış öge) rotasyonu durdurmaz.
    await db.insert(t.batchImportQueue).values({ batchId: tag, name: "b", size: 1, payloadCipher: null, status: "done" });
    // PACS/FHIR ayarı JSON'dur: sırlar içinde ayrı ayrı şifreli durur, kalanı düz metindir.
    await db.insert(t.appSettings).values([
      { key: `test.rot.${tag}.tek`, value: enc("ayar") },
      { key: `test.rot.${tag}.json`, value: JSON.stringify({ kök: "https://pacs", auth: { password: enc("parola"), token: enc("jeton") }, boş: "" }) },
      { key: `test.rot.${tag}.duz`, value: "düz ayar" },
    ]);
    const dosya = `dicom/${ids.study}/a.bin`;
    await depo.put(dosya, crypto.encryptBuffer(Buffer.from(`DICM ${tag}`)));
    ids.file = await ilk(db.insert(t.storedFiles).values({ studyId: ids.study, name: "a", size: 1, path: dosya, sha256: tag }).returning({ id: t.storedFiles.id }));
    await depo.put(shareImageKey(token), crypto.encryptBuffer(Buffer.from(`paylaşım ${tag}`)));
    ids.share = await ilk(db.insert(t.shareLinks).values({ token, kind: "image", studyId: ids.study, expiresAt: new Date(Date.now() + 86_400_000) }).returning({ id: t.shareLinks.id }));

    /** Kayıtların şifreli hâlleri: `[alan, şifreli metin, beklenen içerik]`. */
    const oku = async (): Promise<[string, string, string][]> => {
      const bir = async <T,>(rows: Promise<T[]>) => (await rows)[0]!;
      const s = await bir(db.select().from(t.studies).where(eq(t.studies.id, ids.study!)));
      const r = await bir(db.select().from(t.reports).where(eq(t.reports.id, ids.report!)));
      const p = await bir(db.select().from(t.pushSubscriptions).where(eq(t.pushSubscriptions.id, ids.push!)));
      const j = JSON.parse((await bir(db.select().from(t.appSettings).where(eq(t.appSettings.key, `test.rot.${tag}.json`)))).value);
      assert.equal(j.kök, "https://pacs", "ayarın şifresiz alanları değişmez");
      return [
        ["studies.patientName", s.patientName, "ad"], ["studies.patientId", s.patientId, "no"],
        ["reports.clinicalInfo", r.clinicalInfo, "klinik"], ["reports.keyImageDataUrl", r.keyImageDataUrl, "kesit"],
        ["study_state.keyImages", (await bir(db.select().from(t.studyState).where(eq(t.studyState.id, ids.state!)))).keyImages, "anahtar görüntü"],
        ["users.emailCipher", (await bir(db.select().from(t.users).where(eq(t.users.id, ids.user!)))).emailCipher!, "eposta"],
        ["dose_records.patientId", (await bir(db.select().from(t.doseRecords).where(eq(t.doseRecords.id, ids.dose!)))).patientId, "doz no"],
        ["his_results.textCipher", (await bir(db.select().from(t.hisResults).where(eq(t.hisResults.id, ids.result!)))).textCipher, "sonuç"],
        ["push.endpoint", p.endpointEnc, "uç"], ["push.p256dh", p.p256dhEnc, "p256"], ["push.auth", p.authEnc, "auth"],
        ["stow_queue", (await bir(db.select().from(t.stowQueue).where(eq(t.stowQueue.id, ids.stow!)))).payloadCipher, "stow"],
        ["cstore_queue", (await bir(db.select().from(t.cstoreQueue).where(eq(t.cstoreQueue.id, ids.cstore!)))).payloadCipher!, "cstore"],
        ["batch_import_queue", (await bir(db.select().from(t.batchImportQueue).where(eq(t.batchImportQueue.id, ids.batch!)))).payloadCipher!, "toplu"],
        ["ayar", (await bir(db.select().from(t.appSettings).where(eq(t.appSettings.key, `test.rot.${tag}.tek`)))).value, "ayar"],
        ["ayar.password", j.auth.password, "parola"], ["ayar.token", j.auth.token, "jeton"],
      ];
    };

    // 2) Yeni anahtar halkaya eklenir (en sağdaki yazar).
    const yeniKid = halka(k1, k2);
    assert.notEqual(yeniKid, eskiKid, "yeni anahtar aktif");
    const once = await rotationStatus();
    assert.ok(once.pending >= 18 && once.files >= 2, `bekleyen kayıt ve dosyalar sayılır (${once.pending}/${once.files})`);
    assert.match((await dropOldKeyBlockers()).join(" "), /eski anahtarda.*dosya/, "taşınmadan eski anahtar atılamaz");

    // 3) Küçük gruplarla, kalan bitene kadar koşar.
    let run = await runKeyRotation({ limit: 5 });
    assert.equal(run.written, 5, "grup sınırına uyulur");
    assert.equal(run.safeToDropOldKeys, false, "yarım rotasyonda eski anahtar atılamaz");
    let tur = 1;
    while (run.ok && run.remaining > 0 && tur++ < 50) run = await runKeyRotation({ limit: 5 });
    assert.equal(run.ok, true);
    assert.equal(run.remaining, 0, `rotasyon biter (${tur} tur)`);
    assert.equal(run.safeToDropOldKeys, true);
    assert.deepEqual(await dropOldKeyBlockers(), []);

    // 4) Eski anahtar halkadan çıkarılınca HER kayıt ve dosya okunur.
    halka(k2);
    for (const [alan, sifreli, beklenen] of await oku()) {
      assert.equal(crypto.encryptionKeyId(sifreli), yeniKid, `${alan} yeni anahtarda`);
      assert.equal(crypto.decryptText(sifreli), `${beklenen} ${tag}`, `${alan} içeriği korunur`);
    }
    assert.equal(crypto.decryptBuffer((await depo.get(dosya))!).toString(), `DICM ${tag}`, "DICOM dosyası yeni anahtarda");
    assert.equal(crypto.decryptBuffer((await depo.get(shareImageKey(token)))!).toString(), `paylaşım ${tag}`, "görüntü paylaşımı yeni anahtarda");

    // 5) İkinci tur: yazılacak bir şey yok.
    halka(k1, k2);
    const run2 = await runKeyRotation({ limit: 500 });
    assert.equal(run2.written, 0, "ikinci turda yazılacak kayıt yok");

    // 6) Eski anahtarla yazılmış denetim arşivi: kayıtlar bitse de eski anahtar gerekli.
    halka(k1);
    await depo.put("audit-archive/audit-x-1.jsonl.enc", crypto.encryptBuffer(Buffer.from("{}")));
    halka(k1, k2);
    assert.equal((await runKeyRotation()).safeToDropOldKeys, false, "eski anahtarlı arşiv varken atılamaz");
    assert.match((await dropOldKeyBlockers()).join(" "), /1 denetim arşivi/);

    // 7) Çözülemeyen kayıt rotasyonu DURDURUR ve hiçbir şey yazılmaz.
    const k3 = randomBytes(32);
    halka(k3);
    await db.update(t.studies).set({ patientId: crypto.encryptText("yabancı anahtar") }).where(eq(t.studies.id, ids.study));
    halka(k1, k2, randomBytes(32));
    const durdu = await runKeyRotation({ limit: 500 });
    assert.equal(durdu.ok, false, "anahtarı halkada olmayan kayıt rotasyonu durdurur");
    assert.deepEqual(durdu.blocked?.unreadable, [{ target: "studies", id: ids.study, field: "patientId" }]);
    assert.equal(durdu.written, 0);
    halka(k2);
    assert.equal(crypto.decryptText((await oku())[0]![1]), `ad ${tag}`, "durunca diğer alanlara dokunulmaz");

    // 8) Saf plan: çözülemeyen kayıt varken eski anahtar atılamaz.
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
    assert.equal(rotationProgress(plan, 0).safeToDropOldKeys, false);
    assert.match(describeRotation(plan), /ÇÖZÜLEMEDİ/i, "özet çözülemeyen kaydı büyük harfle gösterir");

    // 9) Panel ucu: yeni anahtar önerisi halkadaki anahtarları da taşır. Anahtar
    //    `.data/enc.key` dosyasındayken yalnız yenisi önerilirse yeniden başlatınca
    //    eski kayıtlar açılmazdı.
    process.env.AUTH_MODE = "demo";
    const { NextRequest } = await import("next/server");
    const { POST } = await import("../src/app/api/admin/keyring/route");
    const cagir = async (body: unknown) => {
      const r = await POST(new NextRequest("http://localhost/api/admin/keyring", { method: "POST", body: JSON.stringify(body) }));
      return { status: r.status, body: (await r.json()) as Record<string, string> };
    };
    halka(k1);
    process.env.DATA_ENCRYPTION_KEYS = ""; // halka kurulu, ortamda anahtar yok (dosyadan okunmuş gibi)
    const oneri = await cagir({ action: "generate" });
    assert.equal(oneri.status, 200, `generate failed: ${JSON.stringify(oneri.body)}`);
    assert.equal(oneri.body.dataEncryptionKeys, `${b64(k1)},${oneri.body.key}`, "mevcut anahtar listede kalır, yeni en sağda");
    await db.update(t.studies).set({ patientId: crypto.encryptText("x") }).where(eq(t.studies.id, ids.study));
    await depo.delete("audit-archive/audit-x-1.jsonl.enc");
    halka(k1, k2);
    assert.equal((await cagir({ action: "drop-old" })).status, 409, "taşınmamış kayıt varken eski anahtar çıkarılmaz");
    await runKeyRotation({ limit: 500 });
    const cikar = await cagir({ action: "drop-old" });
    assert.equal(cikar.status, 200);
    assert.equal(cikar.body.dataEncryptionKeys, b64(k2), "anahtar elle verilmeden de yalnız aktif anahtar kalır");
    halka(k2);
    assert.equal((await cagir({ action: "drop-old" })).status, 400, "çıkarılacak eski anahtar yoksa söylenir");

    // 10) Okunamayan alanın yer tutucusu asıl kaydın üstüne yazılamaz.
    assert.throws(() => crypto.encryptText(crypto.UNREADABLE_TEXT), /yeniden kaydedilemez/);
    console.log(`PASS g-kms rotasyon (DB + depo): 17 alan ve 2 dosya ${tur} turda taşındı; eski anahtar atılınca hepsi okunuyor; çözülemeyen kayıt ve eski arşiv yakalanıyor.`);
  } finally {
    const sil = async (p: Promise<unknown>) => { await p.catch(() => {}); };
    await sil(db.delete(t.pushSubscriptions).where(eq(t.pushSubscriptions.tag, tag)));
    await sil(db.delete(t.stowQueue).where(eq(t.stowQueue.studyUid, uid)));
    await sil(db.delete(t.cstoreQueue).where(eq(t.cstoreQueue.batchId, tag)));
    await sil(db.delete(t.batchImportQueue).where(eq(t.batchImportQueue.batchId, tag)));
    await sil(db.delete(t.hisResults).where(eq(t.hisResults.batchId, tag)));
    await sil(db.delete(t.doseRecords).where(eq(t.doseRecords.studyUid, uid)));
    await sil(db.delete(t.studyState).where(eq(t.studyState.studyUid, uid)));
    await sil(db.delete(t.users).where(eq(t.users.username, `rot-${tag}`)));
    await sil(db.delete(t.studies).where(eq(t.studies.studyUid, uid)));
    await sil(db.delete(t.appSettings).where(like(t.appSettings.key, `test.rot.${tag}%`)));
    await sil(db.delete(t.appSettings).where(inArray(t.appSettings.key, ["keyRotation.files"])));
    if (oncekiImlec) await sil(db.insert(t.appSettings).values({ key: "keyRotation.files", value: oncekiImlec }));
    rmSync(dizin, { recursive: true, force: true });
    resetStorage();
    await pool.end().catch(() => {});
  }
}

async function main() {
  await safKontroller();
  await kapsamKontrolu();
  if (process.env.KEYROT_INTEGRATION !== "1" || !dbVar) {
    console.log("ATLANDI g-kms rotasyon DB testi (KEYROT_INTEGRATION=1 + DATABASE_URL gerekli).");
    return;
  }
  await entegrasyon();
}

main().catch((e) => { console.error(e); process.exit(1); });
