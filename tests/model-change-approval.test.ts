/**
 * Model değişikliğinde dört göz politikası (a-modelops) — saf katman.
 * Çalıştırma: npm run test:model-approval
 *
 * Gerçek PostgreSQL + rotalar: `tests/model-approval.integration.ts`.
 */
import {
  applyPatch, approvalPolicy, approvalTtlHours, cleanQualityRef, decide, describeChange, effectiveStatus,
  expiresAt, findDuplicate, qualityRefIssues, requiresApproval, validateRequest,
  type ChangeDiff, type ChangeRequest,
} from "../src/lib/modelChangeApproval";

let ok = 0;
function assert(name: string, cond: boolean) {
  if (!cond) throw new Error(`FAIL: ${name}`);
  ok += 1;
}

const diff = (o: Partial<ChangeDiff> & { qualityRef?: unknown } = {}): ChangeDiff & { qualityRef?: unknown } => ({
  name: "atik-cxr", version: "2", task: "cxr-classification",
  fromStage: "aday", toStage: "aktif", fromTraffic: 0, toTraffic: 20,
  reason: "Gölge modda 300 vakada onay oranı korundu; %20 kanarya.",
  qualityRef: "QF-2026-014 Rev C", ...o,
});

const req = (o: Partial<ChangeRequest> = {}): ChangeRequest => ({
  ...diff(), qualityRef: "QF-2026-014 Rev C", id: 7, org: "", status: "bekliyor",
  requestedById: 10, requestedByName: "Birinci Yönetici", approvals: [],
  createdAt: "2026-03-01T08:00:00.000Z", expiresAt: "2026-03-04T08:00:00.000Z",
  decidedAt: null, appliedAt: null, ...o,
});

// ── Politika ─────────────────────────────────────────────────────────────
assert("politika varsayılan zorunlu", approvalPolicy({}) === "zorunlu");
assert("tanınmayan değer zorunlu kalır", approvalPolicy({ MODEL_CHANGE_APPROVAL: "kapali" }) === "zorunlu");
assert("serbest açıkça yazılır", approvalPolicy({ MODEL_CHANGE_APPROVAL: " SERBEST " }) === "serbest");
assert("TTL varsayılanı 72", approvalTtlHours({}) === 72);
assert("TTL üst sınır 720", approvalTtlHours({ MODEL_CHANGE_TTL_HOURS: "99999" }) === 720);
assert("TTL alt sınır 1 (küsurat yuvarlanır)", approvalTtlHours({ MODEL_CHANGE_TTL_HOURS: "0.2" }) === 1);
assert("TTL 0 varsayılana döner", approvalTtlHours({ MODEL_CHANGE_TTL_HOURS: "0" }) === 72);
assert("geçersiz TTL varsayılan", approvalTtlHours({ MODEL_CHANGE_TTL_HOURS: "abc" }) === 72);

// ── Onay gerekliliği ─────────────────────────────────────────────────────
assert("aşama değişikliği onay ister", requiresApproval({ stage: "aday", trafficPercent: 0 }, { stage: "aktif", trafficPercent: 0 }));
assert("trafik değişikliği onay ister", requiresApproval({ stage: "aktif", trafficPercent: 10 }, { stage: "aktif", trafficPercent: 30 }));
assert("aynı durum onay istemez", !requiresApproval({ stage: "aktif", trafficPercent: 30 }, { stage: "aktif", trafficPercent: 30 }));
assert("emekliye alma onay ister", requiresApproval({ stage: "aktif", trafficPercent: 100 }, { stage: "emekli", trafficPercent: 100 }));

// ── Girdi doğrulama ──────────────────────────────────────────────────────
assert("geçerli talep sorunsuz", validateRequest(diff()).length === 0);
assert("kısa gerekçe reddedilir", validateRequest(diff({ reason: "kısa" })).some((i) => i.includes("en az")));
assert("uzun gerekçe reddedilir", validateRequest(diff({ reason: "x".repeat(501) })).some((i) => i.includes("aşamaz")));
assert("aktif model 0 trafik alamaz", validateRequest(diff({ toTraffic: 0 })).some((i) => i.includes("0 olamaz")));
assert("geçersiz aşama reddedilir", validateRequest(diff({ toStage: "baska" as never })).some((i) => i.includes("aşama")));
assert("değişiklik yoksa talep açılmaz", validateRequest(diff({ toStage: "aday", toTraffic: 0 })).some((i) => i.includes("değişiklik yok") || i.includes("aynı")));
assert("boş ad reddedilir", validateRequest(diff({ name: "  " })).some((i) => i.includes("adı")));
assert("trafik sınırı 0–100", validateRequest(diff({ toTraffic: 101 })).some((i) => i.includes("0–100")));

// ── Kalite dosyası bağı ──────────────────────────────────────────────────
assert("kalite referansı olmadan talep açılmaz", validateRequest(diff({ qualityRef: undefined })).some((i) => i.includes("kalite dosyası")));
assert("boş kalite referansı reddedilir", validateRequest(diff({ qualityRef: "   " })).some((i) => i.includes("kalite dosyası")));
assert("kısa kalite referansı reddedilir", validateRequest(diff({ qualityRef: "QF" })).some((i) => i.includes("en az 3")));
assert("uzun kalite referansı reddedilir", validateRequest(diff({ qualityRef: "x".repeat(121) })).some((i) => i.includes("120")));
assert("kontrol karakterli referans reddedilir", validateRequest(diff({ qualityRef: "QF\n2026" })).some((i) => i.includes("kontrol karakteri")));
assert("geçerli kalite referansı sorunsuz", qualityRefIssues("QF-2026-014 Rev C").length === 0);
assert("referans temizlenir (fazla boşluk)", cleanQualityRef("  QF-2026-014   Rev C ") === "QF-2026-014 Rev C");

// ── Süre sonu ────────────────────────────────────────────────────────────
assert("süre sonu hesaplanır", expiresAt("2026-03-01T08:00:00.000Z", 24) === "2026-03-02T08:00:00.000Z");
assert("bekleyen talep süresi dolmadıysa bekliyor", effectiveStatus(req(), "2026-03-02T08:00:00.000Z") === "bekliyor");
assert("süresi geçen talep görünürde doldu", effectiveStatus(req(), "2026-03-05T00:00:00.000Z") === "suresi-doldu");
assert("sonuçlanmış talep süreyle değişmez", effectiveStatus(req({ status: "reddedildi" }), "2099-01-01T00:00:00.000Z") === "reddedildi");

// ── Karar ────────────────────────────────────────────────────────────────
const other = { id: 11, name: "İkinci Yönetici" };
const now = "2026-03-02T09:00:00.000Z";
const seq = decide(req(), other, "onay", now, "kanarya metrikleri uygun");
assert("ikinci kişi onaylayabilir", seq.ok && seq.request.status === "onaylandi");
if (seq.ok) {
  assert("onay imzası kim/ne zaman taşır", seq.request.approvals[0]?.byId === 11 && seq.request.approvals[0]?.at === now);
  assert("karar zamanı yazılır", seq.request.decidedAt === now);
  assert("onay notu saklanır", seq.request.approvals[0]?.note.includes("kanarya"));
}
const own = decide(req(), { id: 10, name: "Birinci Yönetici" }, "onay", now);
assert("talep sahibi kendi talebini onaylayamaz", !own.ok && /kendi talebini/.test(own.reason));
const expired = decide(req(), other, "onay", "2026-03-09T00:00:00.000Z");
assert("süresi dolmuş talep karara kapalı", !expired.ok && /süre/.test(expired.reason));
const twice = decide(req({ status: "onaylandi", decidedAt: now }), other, "onay", now);
assert("sonuçlanmış talep yeniden karara kapalı", !twice.ok && /sonuçlanmış/.test(twice.reason));
const badDecision = decide(req(), other, "belki" as never, now);
assert("geçersiz karar reddedilir", !badDecision.ok);
const reject = decide(req(), other, "ret", now, "kanarya örneklemi yetersiz");
assert("ret durumu yazılır", reject.ok && reject.request.status === "reddedildi");
const noId = decide(req(), { id: 0, name: "" }, "onay", now);
assert("kimliksiz onay reddedilir", !noId.ok);
const dupVote = decide(req({ approvals: [{ byId: 11, byName: "İkinci", at: now, decision: "onay", note: "" }] }), other, "onay", now);
assert("aynı kişi aynı kararı iki kez veremez", !dupVote.ok);
assert("referanssız karar bağı tamamlar", (() => { const r = decide(req({ qualityRef: "" }), other, "onay", now, "", "QF-2026-014 Rev C"); return r.ok && r.request.qualityRef === "QF-2026-014 Rev C"; })());
assert("geçersiz referans bağı tamamlamaz", (() => { const r = decide(req({ qualityRef: "" }), other, "onay", now, "", "ab"); return r.ok && r.request.qualityRef === ""; })());
assert("açılış referansı ezilmez", (() => { const r = decide(req(), other, "onay", now, "", "QF-BASKA-999"); return r.ok && r.request.qualityRef === "QF-2026-014 Rev C"; })());

// ── Uygulama yaması ──────────────────────────────────────────────────────
assert("onaylı talep uygulanabilir", applyPatch(req({ status: "onaylandi" }))?.trafficPercent === 20);
assert("referanssız onaylı talep uygulanamaz", applyPatch(req({ status: "onaylandi", qualityRef: "" })) === null);
assert("bekleyen talep uygulanamaz", applyPatch(req()) === null);
assert("reddedilen talep uygulanamaz", applyPatch(req({ status: "reddedildi" })) === null);

// ── Yinelenen talep ──────────────────────────────────────────────────────
const existing = req({ id: 21 });
assert("aynı değişiklik yinelenmez", findDuplicate([existing], diff(), now)?.id === 21);
assert("farklı trafik yeni talep", findDuplicate([existing], diff({ toTraffic: 40 }), now) === null);
assert("süresi dolmuş talep yinelenmez", findDuplicate([existing], diff(), "2026-03-09T00:00:00.000Z") === null);
assert("farklı sürüm yeni talep", findDuplicate([existing], diff({ version: "3" }), now) === null);

assert("özet okunur", describeChange(diff()).includes("atik-cxr@2") && describeChange(diff()).includes("%20"));

console.log(`model-change-approval: ${ok} assert OK`);
