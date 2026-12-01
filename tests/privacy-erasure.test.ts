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
  ANON_AGE, ANON_NAME, ANON_PATIENT_ID, ERASURE_STATUSES, anonymizedStudyFields, canDecideErasure,
  canTransition, erasureStatusLabel, erasureSummary, validateErasureRequest,
} from "../src/lib/erasurePolicy";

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
ok(repo.includes("db.update(studies)") && repo.includes("db.update(measurementHistory)"), "çalışma ve ölçüm kimlikleri temizlenir");
ok(!/eq\(measurementHistory\.patientName, req\.patientId\)/.test(repo), "ölçüm eşleşmesi ada değil hasta numarasına dayanır");
ok(repo.includes("measurement_history_uq") || repo.includes("çakışma"), "tekil dizin çakışması ele alınır");
ok(repo.includes("anonMh(") && repo.includes("patientId}-${id}"), "çakışmada başvuruya özgü hasta no kullanılır");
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
const approveBlock = repo.slice(repo.indexOf('if (to === "onaylandi")'), repo.indexOf("await db.update(erasureRequests)"));
ok(approveBlock.includes("db.update(studies)"), "anonimleştirme yalnız onay dalında");
ok(!/db\s*\.\s*(update|delete)\(studies\)[^\n]*\n[\s\S]{0,200}reddedildi/.test(repo), "red dalında çalışma güncellenmez");

if (failed > 0) { console.error(`\n${failed} test başarısız`); process.exit(1); }
console.log("\nTüm silme/anonimleştirme testleri geçti");
