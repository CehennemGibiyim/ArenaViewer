/**
 * Cümle → bulgu bağının rapora yazılması (r-link) — saf sözleşme testleri.
 *
 * Kapsam: doğrulama sınırları, elle düzeltmenin önceliği, metin değişince bayat
 * bağın düşmesi, «bağ yok» kararı, anlık görüntü ve denetim sayaçları.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  applyManualLinks, buildLinkSnapshot, linkStats, relinkSentence, resolveReportLinks,
  sanitizeReportLinks, sentenceKey, REPORT_LINK_TEXT_MAX, REPORT_LINKS_MAX, type StoredReportLink,
} from "../src/lib/reportLinks";
import type { LinkTarget } from "../src/lib/sentenceLinks";

let pass = 0;
const ok = (cond: unknown, msg: string) => { assert.ok(cond, msg); pass++; };
const eq = (a: unknown, b: unknown, msg: string) => { assert.deepEqual(a, b, msg); pass++; };

const findings: LinkTarget[] = [
  { id: "f1", label: "Nodül sol alt lob", keySliceNumber: 12 },
  { id: "f2", label: "Plevral efüzyon", keySliceNumber: 30 },
];

// ── sentenceKey: boşluk/index kaymasına dayanmaz ─────────────────────────────
eq(sentenceKey("  Sol   alt lobda\nnodül. "), "Sol alt lobda nodül.", "cümle anahtarı boşlukları sadeleştirir");
eq(sentenceKey(""), "", "boş cümle anahtarı boş");

// ── sanitize: uydurma/bozuk kayıt yazılmaz ──────────────────────────────────
eq(sanitizeReportLinks(null), [], "dizi olmayan girdi boş");
eq(sanitizeReportLinks({ index: 0, text: "x" }), [], "nesne girdi boş");
const garbage = sanitizeReportLinks([
  null, 42, "x", [], { index: -1, text: "a" }, { index: 1.5, text: "a" }, { index: 2, text: "   " },
  { index: 3, text: "geçerli", findingId: 7, matchedBy: "uydurma", sliceNumber: "9" },
  { index: 3, text: "yinelenen", findingId: null },
  { index: 4, text: "x".repeat(REPORT_LINK_TEXT_MAX + 50) },
]);
eq(garbage.length, 2, "yalnız iki geçerli kayıt kalır (yinelenen indeks atılır)");
eq(garbage[0]!.text, "geçerli", "metin kırpılır/trim edilir");
eq(garbage[0]!.findingId, null, "sayısal bulgu kimliği kabul edilmez");
eq(garbage[0]!.matchedBy, null, "bilinmeyen eşleme türü null'a düşer");
eq(garbage[0]!.sliceNumber, null, "metin kesit numarası kabul edilmez");
eq(garbage[0]!.manual, false, "elle olmayan kayıt elle sayılmaz");
eq(garbage[1]!.text.length, REPORT_LINK_TEXT_MAX, "uzun cümle sınırda kırpılır");

const unknownTarget = sanitizeReportLinks(
  [{ index: 0, text: "cümle", findingId: "hayalet", matchedBy: "elle", manual: true }],
  { findingIds: new Set(["f1"]) },
);
eq(unknownTarget[0]!.findingId, null, "raporda olmayan bulguya bağ düşer");
eq(unknownTarget[0]!.matchedBy, null, "geçersiz bağın eşleme türü de düşer");
eq(unknownTarget[0]!.manual, true, "elle kararı korunur (bağ yok)");

eq(sanitizeReportLinks(Array.from({ length: 300 }, (_, i) => ({ index: i, text: `c${i}` }))).length, REPORT_LINKS_MAX, "bağ sayısı üst sınırla kırpılır");
eq(sanitizeReportLinks([{ index: 5, text: "b" }, { index: 2, text: "a" }]).map((l) => l.index), [2, 5], "bağlar indekse göre sıralanır");

// ── anlık görüntü ──────────────────────────────────────────────────────────
const snap = buildLinkSnapshot([
  { index: 0, text: "Sol alt lobda 8 mm nodül.", findingId: "f1", sliceNumber: 12, matchedBy: "kesit" },
  { index: 1, text: "Plevral efüzyon izlendi.", findingId: "f2", sliceNumber: 30, matchedBy: "elle", manual: true },
  { index: 2, text: "Diğer bulgular olağan.", findingId: null, sliceNumber: null, matchedBy: null },
]);
eq(snap.length, 3, "üç cümle kaydedilir");
eq(snap[1]!.manual, true, "elle bağ işaretlenir");
eq(snap[2]!.findingId, null, "bağsız cümle de anlık görüntüde kalır (kapsam kanıtı)");

// ── elle düzeltme otomatik bağın üzerine yazar ──────────────────────────────
const stored: StoredReportLink[] = [
  { index: 0, text: "Sol alt lobda 8 mm nodül.", findingId: "f2", sliceNumber: 30, matchedBy: "elle", manual: true },
  { index: 1, text: "Plevral efüzyon izlendi.", findingId: null, sliceNumber: null, matchedBy: null, manual: true },
];
const auto = [
  { index: 0, text: "Sol alt lobda 8 mm nodül.", findingId: "f1", sliceNumber: 12, matchedBy: "etiket" as const },
  { index: 1, text: "Plevral efüzyon izlendi.", findingId: "f2", sliceNumber: 30, matchedBy: "etiket" as const },
  { index: 2, text: "Diğer bulgular olağan.", findingId: null, sliceNumber: null, matchedBy: null as null },
];
const applied = applyManualLinks(auto, stored, findings);
eq(applied.applied, 2, "iki elle karar uygulanır");
eq(applied.dropped, 0, "geçerli hedefler düşmez");
eq(applied.links[0]!.findingId, "f2", "elle bağ otomatik eşleşmeyi değiştirir");
eq(applied.links[0]!.sliceNumber, 30, "kesit hedefe göre güncellenir");
eq(applied.links[0]!.matchedBy, "elle", "eşleme türü elle");
eq(applied.links[1]!.findingId, null, "elle «bağ yok» otomatik bağı susturur");
eq(applied.links[1]!.manual, true, "bağ yok kararı elle işaretli");
eq(applied.links[2]!.findingId, null, "elle kararı olmayan cümle otomatik kalır");

// Metin değişti → elle bağ sessizce yanlış cümleye uygulanmaz.
const changed = applyManualLinks(
  [{ index: 0, text: "Sol alt lobda 9 mm nodül.", findingId: "f1", sliceNumber: 12, matchedBy: "etiket" as const }],
  stored, findings,
);
eq(changed.applied, 0, "metni değişen cümleye elle bağ uygulanmaz");
eq(changed.links[0]!.findingId, "f1", "otomatik bağ korunur");

// Hedef bulgu silindi → otomatik bağ korunur, sayaç düşer.
const gone = applyManualLinks(auto, [
  { index: 0, text: "Sol alt lobda 8 mm nodül.", findingId: "f9", sliceNumber: 12, matchedBy: "elle", manual: true },
], findings);
eq(gone.dropped, 1, "olmayan bulguya elle bağ düşer");
eq(gone.links[0]!.matchedBy, "etiket", "otomatik bağ geri döner");

// ── relink / istatistik ────────────────────────────────────────────────────
const relinked = relinkSentence(auto, 1, "f1", findings);
eq(relinked[1]!.findingId, "f1", "elle bağ kurulur");
eq(relinked[1]!.sliceNumber, 12, "bulgunun kesiti atanır");
eq(relinked[1]!.manual, true, "elle bağ işaretlenir");
const unlinked = relinkSentence(relinked, 1, null, findings);
eq(unlinked[1]!.findingId, null, "elle bağ kaldırılır");
eq(unlinked[1]!.manual, true, "kaldırma da elle karardır");

const stats = linkStats([
  { index: 0, text: "a", findingId: "f1", sliceNumber: 12, matchedBy: "kesit" },
  { index: 1, text: "b", findingId: null, sliceNumber: null, matchedBy: null, manual: true },
]);
eq(stats, { total: 2, linked: 1, manual: 1, unmatched: 1 }, "istatistik bağlı/elle/bağsız sayar");

// ── uçtan uca çözümleme ────────────────────────────────────────────────────
const text = "Sol alt lobda 8 mm nodül. Plevral efüzyon izlendi. Diğer bulgular olağan.";
const resolved = resolveReportLinks(text, findings, stored);
eq(resolved.links.length, 3, "üç cümle çözümlenir");
eq(resolved.appliedManual, 2, "iki elle düzeltme uygulanır");
eq(resolved.storedSnapshot, 2, "kayıtlı anlık görüntü sayısı bildirilir");
eq(resolved.links[0]!.findingId, "f2", "elle bağ kazanır");
const fresh = resolveReportLinks(text, findings, []);
eq(fresh.links[1]!.findingId, "f2", "kayıt yoksa otomatik eşleşme çalışır");
eq(fresh.storedSnapshot, 0, "kayıt yoksa anlık görüntü sıfır");


// ── kablolama sözleşmesi (kayıt → sunucu → sürüm → ekran) ───────────────────
{
  const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
  ok(read("src/app/api/reports/route.ts").includes("findingLinks,"), "kayıt ucu bağları satıra yazar");
  ok(read("src/app/api/reports/route.ts").includes("findingLinks,\n      // v2"), "kayıt ucu bağları sürüm anlık görüntüsüne alır");
  ok(read("src/app/api/reports/[id]/restore/route.ts").includes("findingLinks"), "geri yükleme bağları taşır");
  ok(read("src/components/Workstation.tsx").includes("findingLinks: r.findingLinks ?? []"), "arayüz kayıtta bağları gönderir");
  ok(read("src/components/StaticApiShim.tsx").includes("sanitizeReportLinks(r.findingLinks"), "statik demo sunucuyla aynı doğrulamayı uygular");
  ok(read("src/components/ReportPrintModal.tsx").includes("resolveReportLinks("), "rapor penceresi kayıtlı bağları çözer");
  ok(read("src/db/schema.ts").includes('jsonb("finding_links")'), "şemada kalıcı bağ sütunu var");
}

console.log(`report-links: ${pass} doğrulama geçti`);
