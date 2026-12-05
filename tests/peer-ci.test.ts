/**
 * İkinci okuma **uyum oranı güven aralığı** testi (d-peer, Wilson skor aralığı).
 *
 * Neden ayrı test: oran tek başına yanıltıcıdır — 10 okumada %70 uyum ile 400
 * okumada %70 uyum aynı şey değildir. Panel artık aralığı da gösteriyor; burada
 * aralığın **matematiği** bağımsız olarak sınanır:
 *
 *  1. Bilinen sabitler (0/10, 5/10, 10/10, 90/100) — kapanışta gerileme yakalanır.
 *  2. **Tanım denklemi**: Wilson uçları, `(p̂−p)² = z²·p(1−p)/n` denkleminin
 *     kökleridir. Kapalı form bu denklemden bağımsız olarak doğrulanır (test
 *     yalnız kendi formülünü tekrar etmiş olmaz).
 *  3. Uç durumlar: n = 0 (ölçüm yok → null), k > n / k < 0 (kırpılır), güven
 *     düzeyi daralması (z = 1.645 < 1.96).
 *  4. `peerStats` entegrasyonu: RADPEER puan 1–2 uyumlu, oran + GA + not metni.
 */
import assert from "node:assert/strict";
import { peerStats, wilsonInterval, type PeerReviewRow } from "../src/lib/peerReview";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else {
    failed++;
    console.error(`FAIL ${msg}`);
  }
};
const near = (a: number, b: number, tol = 5e-4) => Math.abs(a - b) <= tol;

const Z = 1.96;

/* ── 1) Bilinen sabitler ─────────────────────────────────────────────────── */
const all = wilsonInterval(10, 10)!;
ok(near(all.low, 0.7225, 1e-3), `10/10 alt sınır ≈ 0,7225 (gelen ${all.low.toFixed(4)})`);
ok(all.high === 1, "10/10 üst sınır 1'de kırpılır (aralık 1'i aşmaz)");

const none = wilsonInterval(0, 10)!;
ok(none.low === 0, "0/10 alt sınır 0'da kırpılır");
ok(near(none.high, 0.2775, 1e-3), `0/10 üst sınır ≈ 0,2775 (gelen ${none.high.toFixed(4)})`);

const half = wilsonInterval(5, 10)!;
ok(near(half.low, 0.2366, 1e-3) && near(half.high, 0.7634, 1e-3),
  `5/10 ≈ [0,2366; 0,7634] (gelen [${half.low.toFixed(4)}; ${half.high.toFixed(4)}])`);
ok(near(half.low + half.high, 1, 1e-9), "p̂ = 0,5 iken aralık simetrik");

const big = wilsonInterval(90, 100)!;
ok(near(big.low, 0.8256, 1e-3) && near(big.high, 0.9448, 1e-3),
  `90/100 ≈ [0,8256; 0,9448] (gelen [${big.low.toFixed(4)}; ${big.high.toFixed(4)}])`);

/* ── 2) Tanım denklemi (kapalı formdan bağımsız doğrulama) ───────────────── */
for (const [k, n] of [[7, 10], [1, 8], [37, 50], [0, 3], [3, 3]] as const) {
  const ci = wilsonInterval(k, n)!;
  const phat = k / n;
  const residual = (p: number) => (phat - p) ** 2 - (Z * Z * p * (1 - p)) / n;
  const tol = 1e-6;
  const rl = Math.abs(residual(ci.low));
  const rh = Math.abs(residual(ci.high));
  // Kırpılmış uçlarda (0 ya da 1) denklem sınır dışında kalır: yalnız iç uç sınanır.
  const checkLow = ci.low > 0 && ci.low < 1;
  const checkHigh = ci.high > 0 && ci.high < 1;
  ok((!checkLow || rl < tol) && (!checkHigh || rh < tol),
    `${k}/${n}: uçlar tanım denklemini sağlar (artık ${Math.max(checkLow ? rl : 0, checkHigh ? rh : 0).toExponential(2)})`);
}

/* ── 3) Uç durumlar ──────────────────────────────────────────────────────── */
ok(wilsonInterval(0, 0) === null, "n = 0 → null (ölçüm yok)");
ok(wilsonInterval(3, -5) === null, "negatif n → null");
const clampedHigh = wilsonInterval(12, 10)!;
ok(near(clampedHigh.low, 0.7225, 1e-3), "k > n kırpılır (12/10 ≡ 10/10)");
const clampedLow = wilsonInterval(-4, 10)!;
ok(near(clampedLow.high, 0.2775, 1e-3), "k < 0 kırpılır (−4/10 ≡ 0/10)");
const z90 = wilsonInterval(5, 10, 1.645)!;
ok(z90.low > half.low && z90.high < half.high, "z = 1,645 (%90) aralığı %95'ten dar");
const n200 = wilsonInterval(100, 200)!;
ok(n200.high - n200.low < half.high - half.low, "örnek büyüdükçe aralık daralır (aynı p̂)");
ok(half.low >= 0 && half.high <= 1 && half.low <= half.high, "aralık [0,1] içinde ve sıralı");

/* ── 4) peerStats entegrasyonu ───────────────────────────────────────────── */
const row = (id: number, result: PeerReviewRow["result"]): PeerReviewRow => ({
  id,
  reportId: 100 + id,
  result,
  discrepancyType: result === "uyumsuz" ? "tanı" : "",
  note: "",
  reviewedBy: 1,
  reviewedByName: "Dr. A",
  contentHash: "",
  createdAt: new Date(2026, 0, id + 1).toISOString(),
});

const rows: PeerReviewRow[] = [
  ...Array.from({ length: 7 }, (_, i) => row(i, "uyumlu")),
  row(7, "kismen-uyumlu"),
  row(8, "uyumsuz"),
  row(9, "uyumsuz"),
];
// 10 değerlendirme: 8 uyumlu sayılan (7 uyumlu + 1 kısmen) → 0,8
const st = peerStats(rows);
ok(st.agreementRate !== null && near(st.agreementRate, 0.8, 1e-9), `uyum oranı 0,8 (gelen ${st.agreementRate})`);
ok(st.agreementCi !== null, "GA hesaplandı");
const ciRef = wilsonInterval(8, 10)!;
ok(!!st.agreementCi && near(st.agreementCi.low, ciRef.low, 1e-9) && near(st.agreementCi.high, ciRef.high, 1e-9),
  "GA, puan 1–2 toplamı (8/10) üzerinden hesaplanır");
ok(st.note.includes("GA") && st.note.includes("%80.0"), `not metni oranı ve GA'yı yazar (${st.note})`);
ok(st.byScore.find((b) => b.score === 3)!.count === 2, "RADPEER puan 3 sayısı korunur");

const empty = peerStats([]);
ok(empty.agreementRate === null && empty.agreementCi === null, "boş kümede oran ve GA null (0 ± 0 yazılmaz)");
ok(empty.note.includes("ikinci okuma kaydı yok"), `boş küme notu (${empty.note})`);

// Tek kayıt: aralık çok geniş olmalı — küçük örnekte "yüksek uyum" iddiası kurulamaz.
const one = peerStats([row(0, "uyumlu")]);
ok(!!one.agreementCi && one.agreementCi.low < 0.25 && one.agreementCi.high === 1,
  `tek uyumlu okumada GA geniş (${one.agreementCi?.low.toFixed(3)}–${one.agreementCi?.high.toFixed(3)})`);

/* ── 5) Hekim başına uyum + GA ───────────────────────────────────────────── */
const multi: PeerReviewRow[] = [
  // Dr. A: 4 değerlendirme, 3 uyumlu sayılan (2 uyumlu + 1 kısmen) + 1 uyumsuz → 3/4
  { ...row(20, "uyumlu"), reviewedByName: "Dr. A" },
  { ...row(21, "uyumlu"), reviewedByName: "Dr. A" },
  { ...row(22, "kismen-uyumlu"), reviewedByName: "Dr. A" },
  { ...row(23, "uyumsuz"), reviewedByName: "Dr. A" },
  // Dr. B: tek okuma, uyumlu → GA çok geniş olmalı
  { ...row(24, "uyumlu"), reviewedByName: "Dr. B" },
  // Dr. C: bilinmeyen sonuç → oran/GA null
  { ...row(25, "bilinmiyor" as PeerReviewRow["result"]), reviewedByName: "Dr. C" },
];
const ms = peerStats(multi);
const a = ms.byReviewer.find((r) => r.name === "Dr. A")!;
const b = ms.byReviewer.find((r) => r.name === "Dr. B")!;
const c = ms.byReviewer.find((r) => r.name === "Dr. C")!;
ok(a.known === 4 && a.agreementRate !== null && near(a.agreementRate, 0.75, 1e-9), "Dr. A uyum oranı 3/4");
const aRef = wilsonInterval(3, 4)!;
ok(!!a.agreementCi && near(a.agreementCi.low, aRef.low, 1e-9) && near(a.agreementCi.high, aRef.high, 1e-9),
  `Dr. A GA'sı Wilson ile aynı (${a.agreementCi?.low.toFixed(3)}–${a.agreementCi?.high.toFixed(3)})`);
ok(!!b.agreementCi && b.agreementCi.low < 0.25 && b.agreementCi.high === 1,
  `tek okumalı hekimde GA geniş (${b.agreementCi?.low.toFixed(3)}–${b.agreementCi?.high.toFixed(3)})`);
ok(b.agreementRate === 1 && b.agreementCi!.low < 0.3, "tek okumada %100 uyum 'kanıt' sayılmaz — aralık bunu gösterir");
ok(c.known === 0 && c.agreementRate === null && c.agreementCi === null, "bilinmeyen sonuçlu hekimde oran/GA null");
ok(a.disagreementRate !== null && near(a.disagreementRate, 0.25, 1e-9), "uyumsuzluk oranı bilinen sonuç üzerinden hesaplanır (1/4)");
ok(a.agreementCi!.high - a.agreementCi!.low > aRef.high - aRef.low - 1e-9, "aralık genişliği tutarlı");

if (failed > 0) {
  console.error(`\n${failed} ikinci okuma GA denetimi başarısız.`);
  process.exit(1);
}
console.log("\nİkinci okuma uyum oranı güven aralığı testleri geçti.");
