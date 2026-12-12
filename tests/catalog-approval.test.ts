/**
 * Katalog onay akışı — saf testler (r-template).
 *
 *   npx tsx tests/catalog-approval.test.ts
 *
 * Kapsam: politika/TTL, fark hesabı, talep doğrulama (gerekçe + "değişiklik yok"),
 * dört göz kuralı, süre dolumu, uygulama ön koşulları (taban kayması), yinelenen
 * talep ve özet.
 */
import {
  DEFAULT_TTL_HOURS, approvalPolicy, approvalTtlHours, canApply, catalogDiff, decide,
  effectiveStatus, expiresAt, findDuplicate, policyNote, requestSummary, validateRequest,
  type CatalogChangeRequest,
} from "../src/lib/catalogApproval";
import { catalogHash } from "../src/lib/catalogHistory";
import type { CatalogModality, InstitutionIndication } from "../src/lib/indicationCatalog";

let passed = 0;
const ok = (name: string, cond: boolean) => {
  if (!cond) throw new Error(`FAIL: ${name}`);
  passed++;
};

const e = (label: string, modality: CatalogModality = "CT", bodyPart = ""): InstitutionIndication => ({ modality, bodyPart, label });
const A = [e("Travma", "CT", "TORAKS"), e("Baş ağrısı", "MR")];
const B = [A[0], e("Preoperatif", "CT", "TORAKS")];
const now = "2026-12-10T10:00:00.000Z";

// ── 1. Politika ve TTL
ok("varsayılan politika zorunlu", approvalPolicy({}) === "zorunlu");
ok("politika yalnız 'serbest' ile gevşer", approvalPolicy({ CATALOG_APPROVAL: "serbest" }) === "serbest");
ok("başka değer zorunlu kalır", approvalPolicy({ CATALOG_APPROVAL: "kapali" }) === "zorunlu");
ok("TTL varsayılan", approvalTtlHours({}) === DEFAULT_TTL_HOURS);
ok("TTL ayarlanır", approvalTtlHours({ CATALOG_APPROVAL_TTL_HOURS: "24" }) === 24);
ok("TTL üst sınır", approvalTtlHours({ CATALOG_APPROVAL_TTL_HOURS: "9999" }) === 720);
ok("TTL alt sınır", approvalTtlHours({ CATALOG_APPROVAL_TTL_HOURS: "0.2" }) === 1);
ok("geçersiz TTL varsayılana döner", approvalTtlHours({ CATALOG_APPROVAL_TTL_HOURS: "abc" }) === DEFAULT_TTL_HOURS);
ok("bitiş zamanı hesaplanır", expiresAt(now, 2) === "2026-12-10T12:00:00.000Z");

// ── 2. Fark hesabı (kapsam anahtarı)
{
  const d = catalogDiff(A, B);
  ok("eklenen satır", d.added.length === 1 && d.added[0].label === "Preoperatif");
  ok("çıkarılan satır", d.removed.length === 1 && d.removed[0].label === "Baş ağrısı");
  ok("aynı liste", catalogDiff(A, [...A].reverse()).same);
  ok("boş → dolu", catalogDiff([], A).added.length === 2 && catalogDiff([], A).removed.length === 0);
  ok("dolu → boş", catalogDiff(A, []).removed.length === 2);
}

// ── 3. Talep doğrulama
{
  ok("gerekçesiz talep reddedilir", validateRequest({ entries: B, current: A, reason: "kısa" }).length === 1);
  ok("uzun gerekçe reddedilir", validateRequest({ entries: B, current: A, reason: "x".repeat(501) }).some((m) => /500/.test(m)));
  ok("dizi olmayan hedef reddedilir", validateRequest({ entries: "x", reason: "yeterli gerekçe" }).some((m) => /dizi/.test(m)));
  ok("değişiklik yoksa reddedilir", validateRequest({ entries: A, current: A, reason: "yeterli gerekçe" }).some((m) => /değişiklik yok/.test(m)));
  ok("geçerli talep kabul", validateRequest({ entries: B, current: A, reason: "Kurul kararı 2026-12" }).length === 0);
  ok("current verilmezse fark denetlenmez", validateRequest({ entries: A, reason: "yeterli gerekçe" }).length === 0);
}

// ── 4. Karar: dört göz
const req: CatalogChangeRequest = {
  id: 7, org: "trabzon", status: "bekliyor", entries: B,
  fromHash: catalogHash(A), toHash: catalogHash(B), added: 1, removed: 1,
  reason: "Kurul kararı 2026-12", requestedById: 10, requestedByName: "ayse",
  decisions: [], createdAt: now, expiresAt: expiresAt(now, 72), decidedAt: null, appliedAt: null,
};
{
  const self = decide(req, { id: 10, name: "ayse" }, "onay", now);
  ok("kendi talebini onaylayamaz", self.ok === false && /Dört göz/.test(self.reason));
  const other = decide(req, { id: 11, name: "mehmet" }, "onay", now);
  ok("ikinci kişi onaylayabilir", other.ok === true && other.request.status === "onaylandi");
  ok("karar kaydı yazılır", other.ok && other.request.decisions.length === 1);
  ok("karar zamanı yazılır", other.ok && other.request.decidedAt === now);
  ok("asıl talep değişmez", req.status === "bekliyor" && req.decisions.length === 0);

  const reject = decide(req, { id: 11, name: "mehmet" }, "ret", now, "Gerekçe yetersiz");
  ok("ret durumu", reject.ok && reject.request.status === "reddedildi");
  ok("ret notu saklanır", reject.ok && reject.request.decisions[0].note === "Gerekçe yetersiz");

  const decided = decide(other.ok ? other.request : req, { id: 12, name: "zeynep" }, "onay", now);
  ok("sonuçlanmış talep yeniden karara açılmaz", decided.ok === false && /sonuçlanmış/.test(decided.reason));

  const kimliksiz = decide(req, { id: 0, name: "?" }, "onay", now);
  ok("kimliksiz karar reddedilir", kimliksiz.ok === false);

  const sameAgain = decide({ ...req, decisions: [{ byId: 11, byName: "m", at: now, decision: "onay", note: "" }] }, { id: 11, name: "m" }, "onay", now);
  ok("aynı karar iki kez verilmez", sameAgain.ok === false && /zaten verdi/.test(sameAgain.reason));
}

// ── 5. Süre dolumu
{
  const late = "2026-12-20T00:00:00.000Z";
  ok("süre dolunca etkin durum değişir", effectiveStatus(req, late) === "suresi-doldu");
  ok("süre dolmadan bekliyor", effectiveStatus(req, now) === "bekliyor");
  ok("sonuçlanmış talebin durumu değişmez", effectiveStatus({ status: "onaylandi", expiresAt: now }, late) === "onaylandi");
  const expired = decide(req, { id: 11, name: "mehmet" }, "onay", late);
  ok("süresi dolmuş talep onaylanamaz", expired.ok === false && /süresi doldu/.test(expired.reason));
}

// ── 6. Uygulama ön koşulları
{
  ok("bekleyen talep uygulanmaz", canApply(req, A, now).ok === false);
  const approved: CatalogChangeRequest = { ...req, status: "onaylandi", decidedAt: now };
  ok("onaylı + taban aynı → uygulanabilir", canApply(approved, A, now).ok === true);
  const drifted = canApply(approved, [...A, e("Sonradan eklendi")], now);
  ok("taban kaydıysa uygulanmaz", drifted.ok === false && /değişti/.test(drifted.reason));
  const applied: CatalogChangeRequest = { ...approved, status: "uygulandi" };
  const twice = canApply(applied, A, now);
  ok("iki kez uygulanmaz", twice.ok === false && /zaten uygulandı/.test(twice.reason));
}

// ── 7. Yinelenen talep + özet
{
  const rows = [req, { ...req, id: 8, status: "reddedildi" as const }];
  ok("aynı hedefe bekleyen talep bulunur", findDuplicate(rows, catalogHash(B), now)?.id === 7);
  ok("sonuçlanmış talep yinelenen sayılmaz", findDuplicate([rows[1]], catalogHash(B), now) === null);
  ok("farklı hedef yinelenen sayılmaz", findDuplicate(rows, catalogHash(A), now) === null);
  ok("süresi dolmuş bekleyen yinelenen sayılmaz", findDuplicate([req], catalogHash(B), "2026-12-30T00:00:00.000Z") === null);
  ok("özet durum ve farkı taşır", requestSummary(req, now) === "#7 · bekliyor · +1/−1 · ayse");
  ok("politika notu serbest", /serbest/.test(policyNote("serbest")));
  ok("politika notu zorunlu", /zorunlu/.test(policyNote("zorunlu")));
}

console.log(`\ncatalog-approval: ${passed} doğrulama geçti`);
