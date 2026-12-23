/**
 * Veri sahibi silme/anonimleştirme akışı — t-privacy.
 *
 * Kapsam: başvuru doğrulaması, yalnız yönetici kararı, tek yönlü durum geçişi,
 * anonimleştirme sabitleri, özet metinleri ve **DB/denetim değişmezleri**
 * (satır silinmez, kimlik alanları anonimleşir, elle inceleme sınırı yazılır).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  ANON_AGE, ANON_NAME, ANON_PATIENT_ID, ERASURE_STATUSES, anonymizedRecordId, anonymizedStudyFields, canDecideErasure,
  canTransition, erasureStatusLabel, erasureSummary, validateErasureRequest,
} from "../src/lib/erasurePolicy";
import {
  RESIDUAL_UNVERIFIED, noRecordResidual, residualAudit, residualBadge, unverifiedResidual, verifyResidual,
} from "../src/lib/erasureVerify";
import type { LeakScanResult } from "../src/lib/identityLeakScan";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};
const eq = (a: unknown, b: unknown, msg: string) =>
  ok(JSON.stringify(a) === JSON.stringify(b), `${msg} (beklenen ${JSON.stringify(b)}, gelen ${JSON.stringify(a)})`);

const root = join(__dirname, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

// ── Başvuru doğrulaması ────────────────────────────────────────────────────
eq(validateErasureRequest({ patientId: "TR-1", reason: "kisa" }), { ok: false, error: "Gerekçe en az 10 karakter olmalı (başvuru dayanağı yazılmalı)." }, "kısa gerekçe reddedilir");
ok(!validateErasureRequest({ patientId: "", reason: "yeterince uzun gerekçe" }).ok, "hasta numarası zorunlu");
ok(!validateErasureRequest({ patientId: "TR-1", reason: "x".repeat(501) }).ok, "aşırı uzun gerekçe reddedilir");
ok(!validateErasureRequest(null).ok, "boş gövde reddedilir");
const v = validateErasureRequest({ patientId: "  TR-000123  ", accession: " ACC-9 ", reason: "  Veri sahibinin 12.05.2026 tarihli başvurusu.  " });
eq(v, { ok: true, value: { patientId: "TR-000123", accession: "ACC-9", reason: "Veri sahibinin 12.05.2026 tarihli başvurusu." } }, "geçerli başvuru kırpılır");
const vNoAcc = validateErasureRequest({ patientId: "TR-2", reason: "Yeterli uzunlukta gerekçe." });
ok(vNoAcc.ok && vNoAcc.value.accession === "", "erişim numarası isteğe bağlı (boş)");
for (const yok of ["-", "ANONIM", "TR-000000"]) {
  ok(!validateErasureRequest({ patientId: yok, reason: "Yeterli uzunlukta gerekçe." }).ok, `tek bir hastayı göstermeyen numara reddedilir (${yok})`);
}

// ── Yetki ve durum geçişleri ───────────────────────────────────────────────
ok(canDecideErasure("yonetici"), "yönetici karar verebilir");
ok(!canDecideErasure("radyolog") && !canDecideErasure("teknisyen") && !canDecideErasure("misafir"), "diğer roller karar veremez");
ok(canTransition("talep", "onaylandi", "yonetici").ok, "talep → onaylandı");
ok(canTransition("talep", "reddedildi", "yonetici").ok, "talep → reddedildi");
ok(!canTransition("talep", "onaylandi", "radyolog").ok, "radyolog karar veremez");
ok(!canTransition("onaylandi", "reddedildi", "yonetici").ok, "sonuçlanmış başvuru değiştirilemez");
ok(!canTransition("talep", "silindi" as never, "yonetici").ok, "bilinmeyen karar reddedilir");
eq(ERASURE_STATUSES, ["talep", "onaylandi", "reddedildi"], "durum kümesi sabit");

// ── Anonimleştirme sabitleri ───────────────────────────────────────────────
eq(anonymizedStudyFields(), { patientName: "ANONIM", patientId: "TR-000000", patientAge: "-" }, "anonim alan değerleri sabit");
eq(ANON_NAME, "ANONIM", "ad sabiti");
eq(ANON_PATIENT_ID, "TR-000000", "hasta no sabiti");
eq(ANON_AGE, "-", "yaş sabiti");
const anon = anonymizedStudyFields();
ok(!JSON.stringify(anon).includes("Ayşe"), "anonim değerlerde kişisel veri yok");

eq(erasureStatusLabel("talep"), "talep", "etiket: talep");
eq(erasureStatusLabel("onaylandi"), "onaylandı", "etiket: onaylandı");
eq(erasureStatusLabel("reddedildi"), "reddedildi", "etiket: reddedildi");

// ── Özet metinleri ─────────────────────────────────────────────────────────
ok(erasureSummary("TR-1", 0).includes("bulunamadı"), "eşleşme yoksa açıkça söylenir");
ok(erasureSummary("TR-1", 3).includes("3 çalışmanın"), "etkilenen çalışma sayısı yazılır");
ok(erasureSummary("TR-1", null).includes("değerlendirilecek"), "sayaç bilinmiyorsa uydurulmaz");
ok(erasureSummary("TR-1", 2, "ACC-9").includes("ACC-9"), "erişim numarası özete girer");

// ── Şema ve DB katmanı ─────────────────────────────────────────────────────
const schema = read("src/db/schema.ts");
ok(schema.includes('pgTable("erasure_requests"'), "erasure_requests tablosu tanımlı");
for (const col of ["patient_id", "reason", "status", "requested_by", "decided_by", "decided_at", "decision_note", "affected"]) {
  ok(schema.includes(`"${col}"`), `şemada ${col} sütunu var`);
}
ok(!/erasure_requests[\s\S]{0,400}patient_name/.test(schema), "başvuru tablosu hasta adı tutmaz (minimizasyon)");

const repo = read("src/lib/server/erasureRepo.ts");
ok(repo.includes("anonymizedStudyFields()"), "onayda sabit anonim değerler kullanılır");
// Hangi satırların değiştiği gerçek veritabanında sınanır: tests/patient-records.integration.ts
ok(repo.includes("db.transaction(") && repo.includes("anonymizePatientRecords(tx"), "karar ile anonimleştirme tek işlemdir");
eq(anonymizedRecordId(7), "TR-000000-7", "diğer kayıtlara başvuruya özgü numara yazılır (iki anonim hasta birleşmez)");
ok(!repo.includes("db.delete(studies)"), "onayda çalışma satırı SİLİNMEZ (anonimleştirilir)");
ok(!repo.includes("db.delete(erasureRequests)"), "başvuru kaydı silinmez (denetim izi)");
ok(repo.includes("privacy.erasure_request") && repo.includes("privacy.erasure_approved") && repo.includes("privacy.erasure_rejected"), "üç aşama da denetime yazılır");
ok(repo.includes("manualReviewRequired"), "elle inceleme gerekliliği denetim kaydına yazılır");
ok(repo.includes("canTransition"), "karar geçişi politikadan geçer");

// ── Uçlar ──────────────────────────────────────────────────────────────────
const listRoute = read("src/app/api/privacy/erasure/route.ts");
ok(listRoute.includes("authorize(req"), "liste ucu oturum ister");
ok(listRoute.includes("canDecideErasure(a.user.role)"), "liste ucu rolü politikadan sorar");
ok(listRoute.includes("r.requestedBy === a.user.id"), "yönetici olmayan yalnız kendi başvurusunu görür");
const patchRoute = read("src/app/api/privacy/erasure/[id]/route.ts");
ok(patchRoute.includes('authorize(req, ["yonetici"])'), "karar ucu yalnız yöneticiye açık");
ok(patchRoute.includes("manualReviewRequired"), "karar yanıtı elle inceleme sınırını bildirir");
ok(patchRoute.includes("decideErasure"), "karar DB katmanına devredilir");

// Onay/red ayrımı: red kararı hiçbir veriyi değiştirmemeli.
const rejectBlock = repo.slice(repo.indexOf('if (to === "reddedildi")'), repo.indexOf("Onaydan ÖNCE kimlik taraması"));
ok(rejectBlock.includes('return { ok: true, affected: 0, status: "reddedildi" }'), "red dalı onay dalından önce döner");
ok(!/\(studies\)|anonymize/.test(rejectBlock), "red dalında çalışma güncellenmez");

// ── Onay sonrası kalan kimlik doğrulaması ──────────────────────────────────
const scanOf = (over: Partial<LeakScanResult>): LeakScanResult => ({
  scannedReports: 1, skippedReports: 0, totalHits: 0,
  counts: { ad: 0, "hasta-no": 0, "erisim-no": 0 }, risk: "yok",
  flagged: [], summary: "", manualReviewRequired: true, ...over,
});

const clean = verifyResidual(scanOf({}));
eq(clean.state, "kalan-yok", "eşleşme yoksa durum: kalan-yok");
eq(clean.hits, 0, "eşleşme yoksa sayaç 0");
ok(clean.text.includes("garanti değildir"), "'kalan-yok' garanti diye sunulmaz");
ok(clean.text.includes("piksel"), "görüntü içi yazı sınırı yazılır");

const capped = verifyResidual(scanOf({ note: "tarama-sinirli" }));
eq(capped.state, "kalan-yok", "sınırlı taramada eşleşme yoksa kalan-yok");
ok(capped.text.includes("sınıra takıldı"), "sınırlı tarama 'temiz' diye sunulmaz");

const dirty = verifyResidual(scanOf({
  totalHits: 3, risk: "yuksek",
  counts: { ad: 1, "hasta-no": 2, "erisim-no": 0 },
  flagged: [{ reportId: 7, studyId: 3, hitCount: 3, counts: { ad: 1, "hasta-no": 2, "erisim-no": 0 }, hits: [] }],
}));
eq(dirty.state, "kalan-var", "eşleşme varsa durum: kalan-var");
eq(dirty.hits, 3, "kalan eşleşme sayısı taşınır");
ok(dirty.text.includes("3 eşleşme") && dirty.text.includes("elle"), "kalan eşleşme metni elle redaksiyon ister");
ok(dirty.text.includes("1 hasta adı") && dirty.text.includes("2 hasta numarası"), "kalan eşleşme türleri yazılır");
ok(!/Ayşe|Mehmet|\b\d{6,}\b/.test(dirty.text), "doğrulama metni açık kimlik taşımaz");

const cannot = verifyResidual(scanOf({ note: "tarama-yapilamadi", scannedReports: 0 }));
eq(cannot.state, "tarama-yapilamadi", "tarama yapılamadıysa durum ayrı");
eq(cannot.hits, RESIDUAL_UNVERIFIED, "tarama yapılamadıysa sayaç bilinmiyor (-1)");
ok(cannot.text.includes("temiz") && cannot.text.includes("elle"), "bilinmezlik 'temiz' sayılmaz");

ok(unverifiedResidual("tarama hatası").text.includes("tarama hatası"), "hata nedeni metne girer");
eq(unverifiedResidual().hits, RESIDUAL_UNVERIFIED, "hata durumunda sayaç -1");
const empty = noRecordResidual();
eq(empty.state, "kalan-yok", "eşleşen çalışma yoksa kalan-yok");
ok(empty.text.includes("yedek"), "eşleşme yokken yedek kapsamı hatırlatılır");

eq(residualBadge(-1, ""), "doğrulanmadı", "etiket: doğrulanmadı");
eq(residualBadge(-1, "tarama-yapilamadi", "tarama-yapilamadi"), "doğrulanamadı", "etiket: doğrulanamadı");
eq(residualBadge(0, "yok"), "kalan kimlik yok", "etiket: kalan kimlik yok");
eq(residualBadge(2, "orta"), "2 kalan eşleşme (orta)", "etiket: kalan eşleşme + risk");

const ra = residualAudit(cannot);
eq(ra.verified, true, "tarama yapılamadı kaydı denetimde 'doğrulandı' sayılır (bilinmezlik kayda geçer)");
eq(residualAudit(clean).verified, true, "temiz sonuç denetimde doğrulanmış");
eq(residualAudit(dirty).hits, 3, "denetim kaydı kalan sayıyı taşır");
ok(!JSON.stringify(ra).includes("Ayşe"), "denetim kaydında kimlik yok");

// ── Tarama kapsamı: rapor dışı serbest metinler ────────────────────────────
const scanRepo = read("src/lib/server/privacyScanRepo.ts");
ok(scanRepo.includes("reportAddenda") && scanRepo.includes("reportVersions") && scanRepo.includes("peerReviews"),
  "ek metin, sürüm geçmişi ve ikinci okuma notu da taranır");
ok(scanRepo.includes("signatureMeta"), "imza meta verisi taranır");
ok(scanRepo.includes("studyIds"), "onay sonrası tarama onay öncesi çalışma kimlikleriyle koşar");
ok(scanRepo.includes("MAX_SCAN_EXTRAS"), "ek satır taraması sınırlı");
ok(scanRepo.includes("safeDecrypt"), "şifreli klinik bilgi çözülerek taranır (yalnız bellekte)");

// ── Kalıcı doğrulama ve denetim ────────────────────────────────────────────
const verifyCols = read("src/lib/server/erasureSchema.ts");
ok(verifyCols.includes("ADD COLUMN IF NOT EXISTS") && verifyCols.includes("residual_hits"), "doğrulama sütunları çalışma anında eklenir");
ok(schema.includes('residualHits: integer("residual_hits")') && schema.includes('residualRisk: text("residual_risk")') && schema.includes('verifiedAt: timestamp("verified_at")'),
  "şemada doğrulama sütunları tanımlı");
ok(repo.includes("verifyResidual") && repo.includes("patientNames: ident.patientNames, studyIds,"), "onay sonrası doğrulama onaydan önce okunan kimliklerle koşar");
ok(repo.includes("privacy.erasure_verify"), "doğrulama ayrı denetim olayı olarak yazılır");
ok(repo.includes("residualAudit(residual)"), "denetime yalnız sayı/risk yazılır");
ok(repo.includes("residualHits: residual.hits"), "kalan eşleşme sayısı başvuru kaydına işlenir");
ok(!/residual\w*:\s*[^,]*text/.test(repo), "doğrulama metni değil sayı saklanır");
ok(repo.includes("noRecordResidual"), "eşleşen çalışma yoksa yedek kapsamı hatırlatılır");
ok(patchRoute.includes("r.residual"), "karar yanıtı doğrulama sonucunu döndürür");

const panel = read("src/components/ErasurePanel.tsx");
ok(panel.includes("Kalan kimlik"), "panel kalan kimlik sütununu gösterir");
ok(panel.includes("doğrulanamadı") && panel.includes("eşleşme yok"), "panel üç durumu ayırır");
ok(panel.includes("VERI_SAHIBI_BASVURUSU.md"), "panel yedek imha prosedürüne yönlendirir");

if (failed > 0) { console.error(`\n${failed} test başarısız`); process.exit(1); }
console.log("\nTüm silme/anonimleştirme testleri geçti");
