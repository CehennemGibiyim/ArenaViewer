/**
 * admin-backup-restore-ui — yedekten geri yükleme sihirbazı (saf çekirdek).
 *
 * Neden: `/api/admin/backup` POST plan üretiyordu ama arayüz yoktu; "geri yükle"
 * tek düğme gibi görünüyordu. DR'de sıra ve kanıt önemli: denetlenmemiş
 * manifestle yazmak sessiz veri karışması üretir.
 *
 * Bu test şunları kilitler:
 *  - Adım atlanamaz (denetim olmadan plan, onay olmadan yazma yok).
 *  - Denetimde hata varsa plan üretilmez.
 *  - Plan özeti "yazılan/atlanan/fazla/yazılamaz" ayrımını korur (tek sayı yok).
 *  - Manifest **yedek değildir**: içeriği depoda olmayan dosya `missing` olarak
 *    yazılamaz sayılır; `shaScope:"cipher"` içerik doğrulanamaz olarak ayrılır.
 *  - Sihirbaz **bayt yazmaz**; sonuç metni "geri yükleme tamamlandı" demez, planı
 *    ve sınırları yazar. DR raporu kanıt metni üretir, hasta verisi taşımaz.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseManifest, stringifyManifest } from "../src/lib/backupManifest";
import {
  RESTORE_STEPS, acceptRestorePlan, beginRestoreVerification, buildRestoreReport, canAdvance, initialWizardState, restoreLimits, stepStates, summarizePlan, verdict,
  type RestoreResult, type WizardState,
} from "../src/lib/restoreWizard";

let pass = 0;
const ok = (c: boolean, m: string) => { if (c) { pass++; console.log(`PASS ${m}`); } else { console.error(`FAIL ${m}`); process.exitCode = 1; } };

const sel: WizardState = { ...initialWizardState, fileName: "atik-yedek-2026.json" };
const verifiedOk: WizardState = { ...sel, step: "plan", verified: { ok: true, checked: 5, errors: [], warnings: [] } };
const planned: WizardState = {
  ...verifiedOk, step: "onay", acknowledged: true,
  planned: { write: ["a.dcm", "b.dcm"], skip: ["c.dcm"], extra: ["z.dcm"] },
};

// 1) Adım listesi sabit ve sıralı.
ok(RESTORE_STEPS.length === 4, `dört adım (${RESTORE_STEPS.length})`);
ok(RESTORE_STEPS.map((s) => s.id).join(",") === "secim,denetim,plan,onay", "adım sırası: seçim → denetim → plan → onay");
ok(RESTORE_STEPS.every((s) => s.label && s.hint), "her adımın etiketi ve açıklaması var");

// 2) Adım atlama yok.
ok(!canAdvance(initialWizardState, "denetim").ok, "manifest seçmeden denetim adımına geçilemez");
ok(canAdvance(sel, "denetim").ok, "manifest seçildiyse denetim açılır");
const noVerify = canAdvance({ ...sel, step: "denetim" }, "plan");
ok(!noVerify.ok && noVerify.reason.includes("denetim"), `denetim olmadan plan yok (${noVerify.reason})`);
const verifiedBad: WizardState = { ...sel, step: "denetim", verified: { ok: false, checked: 5, errors: ["Özet uyuşmuyor: a.dcm"], warnings: [] } };
const bad = canAdvance(verifiedBad, "plan");
ok(!bad.ok && bad.reason.includes("hata"), `denetim hatalıysa plan üretilmez (${bad.reason})`);
ok(canAdvance(verifiedOk, "plan").ok, "temiz denetimden sonra plan açılır");
ok(!canAdvance({ ...verifiedOk, verified: { ok: false, checked: 0, errors: [], warnings: [] } }, "plan").ok, "ok=false olan sessiz hata planı açmaz");
ok(!canAdvance({ ...verifiedOk, step: "plan" }, "onay").ok, "plan olmadan onaya geçilemez");
ok(canAdvance(planned, "onay").ok, "plan varsa onay açılır");

// 3) Onay kutusu olmadan yazma yok.
const noAck: WizardState = { ...planned, acknowledged: false, result: { ok: true, plan: planned.planned!, missing: [] } };
const noAckR = canAdvance(noAck, "bitti");
ok(!noAckR.ok && noAckR.reason.includes("onay"), `onay kutusu olmadan yazma yok (${noAckR.reason})`);
ok(canAdvance({ ...planned, result: { ok: true, plan: planned.planned!, missing: [] } }, "bitti").ok, "onay + sonuç varsa sihirbaz biter");

// 4) Plan ve eksik liste birlikte saklanır; yeniden denetim ve plan onayı sıfırlar.
const serverPlan: RestoreResult = { ok: true, plan: { write: ["a", "b"], skip: ["c"], extra: [] }, missing: ["b"], extraScope: "not-enumerated" };
const afterPlan = acceptRestorePlan(verifiedOk, serverPlan);
ok(afterPlan.result === serverPlan && afterPlan.result.missing[0] === "b", "plan sonucu ve eksikler birlikte korunur");
ok(!canAdvance(afterPlan, "bitti").ok, "açık kullanıcı onayı yoksa rapor yok");
ok(canAdvance({ ...afterPlan, acknowledged: true }, "bitti").ok, "başarılı denetim, gerçek plan sonucu ve onay rapora izin verir");
const reset = beginRestoreVerification({ ...afterPlan, acknowledged: true });
ok(!reset.verified && !reset.planned && !reset.result && !reset.acknowledged, "yeniden denetim eski plan ve onayı siler");
assert.throws(() => acceptRestorePlan(initialWizardState, serverPlan), /denetim/);
assert.throws(() => acceptRestorePlan(verifiedOk, { ...serverPlan, ok: false }), /plan/);
const sum = summarizePlan(serverPlan.plan, serverPlan.missing);
ok(sum.includes("2 manifest girdisi farklı veya eksik") && sum.includes("1 girdi aynı") && sum.includes("1 girdi depoda bulunamadı"), "plan kategorileri korunur");
ok(sum.includes("manifest dışı nesneler taranmadı") && !sum.includes("yazılacak"), "tam envanter veya yazma iddiası yok");

// 5) Manifest yedek değildir: eksik ve doğrulanamaz içerik ayrılır.
const lim = restoreLimits(
  [
    { key: "a.dcm", shaScope: "plain" },
    { key: "b.dcm", shaScope: "cipher" },
    { key: "c.dcm", shaScope: "plain" },
  ],
  ["c.dcm"],
);
assert.deepEqual(lim.missing, ["c.dcm"]);
assert.deepEqual(lim.unverified, ["b.dcm"]);
ok(lim.missing.length === 1 && lim.unverified.length === 1, "eksik ve içerik-doğrulanamaz ayrı listelenir");
ok(!lim.missing.includes("b.dcm"), "şifreli ama var olan dosya «eksik» sayılmaz");

// 6) Plan sonucu kurtarma/eksiksiz envanter anlamına gelmez.
const fullPlan = { write: ["a", "b"], skip: ["c"], extra: [] };
const full = verdict(fullPlan, []);
ok(full.level === "uyari" && full.text.includes("farklı veya eksik"), "farklı girdiler için yeşil başarı yok");
ok(full.text.includes("nesneler taranmadı") && full.text.includes("kurtarılabilirlik kanıtı değildir"), "envanter ve kurtarılabilirlik sınırı yazılır");
ok(!/tamamlandı|geri yüklendi|yazılabilir/.test(full.text), "kurtarma veya yazılabilirlik iddiası yok");
const pv = verdict({ write: ["a", "b"], skip: [], extra: [] }, ["b"]);
ok(pv.level === "uyari" && pv.text.includes("1 girdi depoda bulunamadı"), "eksik girdi uyarısı korunur");
ok(verdict({ write: [], skip: [], extra: [] }, []).text.includes("Manifest boş"), "boş manifest uyarı verir");
ok(verdict(fullPlan, [], false).level === "hata", "sunucu reddi hata olarak raporlanır");

// 6b) DR raporu: kanıt metni, sınırlar ve hasta verisi yok.
const report = buildRestoreReport({
  at: "2026-12-10T10:00:00.000Z", by: "dr.ayse", fileName: "atik-yedek.json",
  manifest: { appVersion: "0.2.0", source: "fs:./.data", createdAt: "2026-12-01T00:00:00.000Z", entries: 3, totalBytes: 300 },
  verified: { ok: true, checked: 3, errors: [], warnings: [] },
  plan: { write: ["a.dcm", "b.dcm"], skip: ["c.dcm"], extra: ["z.dcm"] }, missing: ["b.dcm"], unverified: [],
});
ok(report.includes("YEDEKTEN GERİ YÜKLEME PLAN RAPORU"), "rapor başlığı var");
ok(report.includes("dr.ayse") && report.includes("atik-yedek.json") && report.includes("2026-12-10"), "rapor kim/ne zaman/manifest taşır");
ok(report.includes("DEPODA OLMAYAN") && report.includes("b.dcm"), "eksik dosya raporda ayrı bölümde");
ok(report.includes("pg_dump") && report.includes("bayt yazma yapılmadı"), "rapor sınırları yazılı");
ok(report.includes("kişisel veya hassas bilgi içerebilir") && !report.includes("hasta verisi içermez"), "raporun mahremiyet sınırı dürüstçe belirtilir");
ok(report.includes("manifest dışı nesneler taranmadı") && !report.includes("Yazılabilir dosyalar"), "rapor envanter veya kurtarma iddiası içermez");

// 7) Adım göstergesi: tamam/açık/kilitli.
const st = stepStates({ ...verifiedOk, step: "plan" });
assert.deepEqual(st.map((x) => x.state), ["tamam", "tamam", "acik", "kilitli"]);
ok(stepStates({ ...planned, step: "bitti", result: { ok: true, plan: fullPlan, missing: [] } }).every((x) => x.state === "tamam"), "bitince tüm adımlar tamam");
ok(stepStates(initialWizardState)[0].state === "acik", "ilk adım açık başlar");

// 7b) Manifest doğrulaması tarayıcıda da aynı (saf çekirdek, node:fs yok).
const good = stringifyManifest({
  format: "atikviewer-yedek", version: 1, createdAt: "2026-12-01T00:00:00.000Z", appVersion: "0.2.0",
  source: "fs:./.data", totalBytes: 10,
  entries: [{ key: "dicom/a.dcm", size: 10, sha256: "a".repeat(64), encrypted: false, shaScope: "plain" }],
});
const m = parseManifest(good);
ok(m.entries.length === 1 && m.entries[0].key === "dicom/a.dcm", "manifest okunur ve anahtar korunur");
assert.throws(() => parseManifest(stringifyManifest({ ...m, entries: [{ ...m.entries[0], key: "../etc/passwd" }] })), /Geçersiz/, "manifestteki yol kaçışı reddedilir (sessiz düzeltme yok)");
assert.throws(() => parseManifest("{"), /JSON/);
assert.throws(() => parseManifest(JSON.stringify({ format: "baska" })), /tanınmıyor/);
assert.throws(() => parseManifest(JSON.stringify({ format: "atikviewer-yedek", version: 9 })), /sürümü/);
assert.throws(() => parseManifest(JSON.stringify({ format: "atikviewer-yedek", version: 1, entries: [{ key: "x", sha256: "kisa" }] })), /kaydı geçersiz/);
ok(parseManifest(good).totalBytes === 10, "toplam bayt girdilerden hesaplanır");
const manifestSrc = readFileSync(new URL("../src/lib/backupManifest.ts", import.meta.url), "utf8");
ok(!/^import .*node:/m.test(manifestSrc), "manifest çekirdeği G/Ç ve kripto içe aktarmaz (tarayıcıda derlenir)");

// 8) Dürüstlük: modül veritabanını kapsam dışı bıraktığını yazar.
const src = readFileSync(new URL("../src/lib/restoreWizard.ts", import.meta.url), "utf8");
ok(/pg_dump/.test(src) && /kapsamı \*\*dışındadır\*\*/.test(src), "veritabanının kapsam dışı olduğu kaynakta yazılı");
ok(/Manifest yedek değildir/.test(src), "manifestin yedek olmadığı yazılı");

console.log(`\nGeri yükleme sihirbazı testleri geçti (${pass} doğrulama).`);
