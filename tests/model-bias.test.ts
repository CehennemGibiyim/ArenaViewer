/**
 * t-validation — alt grup **yanlılık denetimi** (saf çekirdek).
 *
 * Test edilen iddialar:
 *  1. Referans grup açıkça seçilir; yoksa en büyük **güvenilir** grup olur.
 *  2. Fark yönü doğru: yüksek AUC iyidir, `worse` = referanstan kötü.
 *  3. **Çoklu karşılaştırma** eşiği sıkılaştırır (k arttıkça adjustedMinDelta artar).
 *  4. **Hüküm vermeyen durumlar** hüküm vermez: küçük n, tek sınıf, null metrik,
 *     referans yok → `kanit-yok`. «Yanlılık yok» hiçbir yolda dönmez.
 *  5. Düzeltilen kusurlar sabitlenir: (a) daha iyi grup «en kötü» ilan edilmez,
 *     (b) tam eşikte kayan nokta belirsizliği yok, (c) özet sayısı sayılan
 *     gruplarla tutarlı.
 *  6. Bağlayıcı (`evaluateSubgroups` → denetim girdisi) dönüşümü doğru.
 *
 * Dürüst sınır: **hüküm** büyüklük kuralınadır; %95 güven aralığı ve Bonferroni
 * düzeltilmiş p değeri destekleyici istatistiktir (duyarlılıkta Wilson/Newcombe
 * + Fisher exact, AUC'ta Hanley–McNeil normal yaklaşımı; ham skor yokken
 * bootstrap yapılamaz). Klinik/regülasyon kanıtı değil, kurum doğrulamasına
 * girdi. Testler aritmetiği kilitler, adaleti kanıtlamaz.
 */
import assert from "node:assert/strict";
import {
  BIAS_DEFAULTS, BIAS_METRIC_LABEL, adjustedDelta, biasAudit, biasGroupsFromSubgroups, fisherExactTwoSided,
  type BiasGroup,
} from "../src/lib/modelBias";

let passed = 0;
const ok = (name: string, fn: () => void) => { fn(); passed++; };
const eq = (name: string, a: unknown, b: unknown) => {
  const x = JSON.stringify(a), y = JSON.stringify(b);
  if (x !== y) throw new Error(`${name}: ${x} !== ${y}`);
  passed++;
};

const G = (group: string, auc: number | null, extra: Partial<BiasGroup> = {}): BiasGroup => ({
  group, n: extra.n ?? 100, positives: extra.positives ?? 50, negatives: extra.negatives ?? 50,
  auc, sensitivity: extra.sensitivity ?? 0.85, reliable: extra.reliable ?? true, ...extra,
});

// ── 1. Varsayılanlar ve etiketler ────────────────────────────────────────────
eq("varsayılan minDelta", BIAS_DEFAULTS.minDelta, 0.1);
eq("varsayılan minN", BIAS_DEFAULTS.minN, 30);
eq("AUC etiketi", BIAS_METRIC_LABEL.auc, "ROC-AUC");
eq("duyarlılık etiketi", BIAS_METRIC_LABEL.sensitivity, "Duyarlılık @0.5");

/**
 * «Yanlılık yok» **iddiası** var mı? Cümlede geçen her `yanlılık yok`
 * ifadesinin ardından ~24 karakter içinde `denemez|değildir|demek` yoksa
 * iddia sayılır. (Türkçede doğru kullanım: ««yanlılık yok» denemez».)
 * Basit bir kelime araması yanıltıcıydı — düzeltilen ölçüm kusuru.
 */
const assertsNoBias = (s: string): boolean => {
  const low = s.toLocaleLowerCase("tr");
  const needle = "yanlılık yok";
  let i = low.indexOf(needle);
  while (i >= 0) {
    const tail = low.slice(i + needle.length, i + needle.length + 24);
    if (!/denemez|değildir|demek/.test(tail)) return true;
    i = low.indexOf(needle, i + needle.length);
  }
  return false;
};

// ── 2. Referans seçimi ───────────────────────────────────────────────────────
ok("açık referans kullanılır", () => {
  const r = biasAudit([G("A", 0.9), G("B", 0.8)], { reference: "B" });
  eq("referans B", r.reference, "B");
  eq("seçim biçimi açık", r.referenceHow, "acik");
  ok("B referans olduğu için sonuçlarda yok", () => assert.equal(r.results.some((x) => x.group === "B"), false));
});
ok("referans yoksa en büyük güvenilir grup", () => {
  const r = biasAudit([G("kucuk", 0.5, { n: 10, reliable: false }), G("buyuk", 0.9, { n: 400 })]);
  eq("büyük grup referans", r.reference, "buyuk");
  eq("seçim biçimi", r.referenceHow, "en-buyuk-guvenilir");
});
ok("güvenilir grup yoksa referans yok", () => {
  const r = biasAudit([G("A", 0.9, { n: 5, reliable: false })]);
  eq("referans null", r.reference, null);
  eq("biçim yok", r.referenceHow, "yok");
  eq("karşılaştırma yok", r.results.length, 0);
  ok("özet kanıt yok der", () => assert.match(r.summary, /kanıt yok/i));
  ok("özet «yanlılık yok» iddia ETMEZ (yalnız «denemez» der)", () => {
    assert.equal(assertsNoBias(r.summary), false, `iddia var: ${r.summary}`);
    assert.match(r.summary, /denemez/i);
  });
});
ok("olmayan açık referans en büyüğe düşer", () => {
  const r = biasAudit([G("A", 0.9), G("B", 0.8)], { reference: "yok-boyle" });
  eq("referans A", r.reference, "A");
});

// ── 3. Fark yönü ve worst ────────────────────────────────────────────────────
ok("referanstan kötü grup incelenmeli", () => {
  const r = biasAudit([G("A", 0.9), G("B", 0.5)], { reference: "A" });
  const b = r.results.find((x) => x.group === "B")!;
  eq("delta negatif", b.delta, -0.4);
  eq("worse true", b.worse, true);
  eq("karar", b.verdict, "incelenmeli");
  eq("worst B", r.worst?.group, "B");
});
ok("daha iyi grup worst ilan edilmez (düzeltilen kusur)", () => {
  const r = biasAudit([G("A", 0.8), G("B", 0.99)], { reference: "A" });
  const b = r.results.find((x) => x.group === "B")!;
  eq("worse false", b.worse, false);
  eq("karar inceleme (büyük fark)", b.verdict, "incelenmeli");
  eq("worst null — daha iyi grup en kötü değil", r.worst, null);
});
ok("fark eşiği altındaysa fark-yok", () => {
  const r = biasAudit([G("A", 0.9), G("B", 0.88)], { reference: "A" });
  eq("karar", r.results[0].verdict, "fark-yok");
  ok("fark-yok «yanlılık yok» iddia etmez", () => assert.equal(assertsNoBias(r.results[0].reason), false));
  ok("fark-yok nedenini yazar", () => assert.match(r.results[0].reason, /yanlılık yok demek DEĞİL/i));
});

// ── 4. Çoklu karşılaştırma ───────────────────────────────────────────────────
eq("k=1 çarpan yok", adjustedDelta(0.1, 1), 0.1);
eq("k=0 çarpan yok", adjustedDelta(0.1, 0), 0.1);
ok("k arttıkça eşik sıkılaşır", () => {
  const xs = [1, 2, 5, 10, 20, 40].map((k) => adjustedDelta(0.1, k));
  for (let i = 1; i < xs.length; i++) assert.ok(xs[i] >= xs[i - 1] - 1e-12, `monoton değil: ${xs}`);
  assert.ok(xs[5] > xs[0] * 4, `k=40 eşiği yeterince sıkı değil: ${xs[5]}`);
});
ok("minDelta 0 ise çarpan 0", () => eq("sıfır", adjustedDelta(0, 10), 0));
ok("çoklu karşılaştırma kararı uyariya düşürür", () => {
  // A=0.90 referans; 9 grup → k=9, adj = 0.1*(1+ln9) ≈ 0.3197
  const groups = [G("A", 0.9)];
  for (let i = 0; i < 9; i++) groups.push(G(`G${i}`, 0.9 - 0.15));
  const r = biasAudit(groups, { reference: "A" });
  eq("k", r.comparisons, 9);
  ok("adj > minDelta", () => assert.ok(r.adjustedMinDelta > 0.1));
  eq("fark 0.15 → tek başına yeterdi ama uyari", r.results[0].verdict, "uyari");
});
ok("karşılaştırma sayısına göre adj raporlanır", () => {
  const r = biasAudit([G("A", 0.9), G("B", 0.5), G("C", 0.7)], { reference: "A" });
  eq("k=2", r.comparisons, 2);
  eq("adj 2 için", r.adjustedMinDelta, Math.round(0.1 * (1 + Math.log(2)) * 1e6) / 1e6);
});

// ── 5. Hüküm vermeyen durumlar ───────────────────────────────────────────────
ok("küçük grup kanit-yok", () => {
  const r = biasAudit([G("A", 0.9), G("B", 0.2, { n: 10, reliable: false })], { reference: "A", minN: 30 });
  eq("karar", r.results[0].verdict, "kanit-yok");
  eq("delta null", r.results[0].delta, null);
  ok("neden örneklem", () => assert.match(r.results[0].reason, /n=10 < 30/));
});
ok("tek sınıf kanit-yok, 0 sayılmaz", () => {
  const r = biasAudit([G("A", 0.9), G("B", null, { positives: 60, negatives: 0, reliable: false })], { reference: "A" });
  eq("karar", r.results[0].verdict, "kanit-yok");
  eq("değer null", r.results[0].value, null);
  ok("neden 0 sayılmaz", () => assert.match(r.results[0].reason, /0 sayılmaz/));
});
ok("NaN metrik güvenli", () => {
  const r = biasAudit([G("A", NaN), G("B", 0.8)], { minN: 10 });
  eq("NaN referans olamaz", r.reference, "B");
});
ok("hiçbir yol «yanlılık yok» demez", () => {
  const scenarios: BiasGroup[][] = [
    [], [G("A", 0.9)], [G("A", 0.9), G("B", 0.9)], [G("A", 0.9), G("B", 0.3)],
    [G("A", 0.9, { n: 1, reliable: false })],
  ];
  for (const g of scenarios) {
    const s = biasAudit(g).summary;
    assert.equal(assertsNoBias(s), false, `sızıntı: ${s}`);
  }
});

// ── 6. Düzeltilen kusurlar ───────────────────────────────────────────────────
ok("tam eşikte kayan nokta belirsizliği yok (0.88-0.78 = 0.10)", () => {
  const r = biasAudit([G("A", 0.88), G("B", 0.78, { sensitivity: 0.85 })], { reference: "A", minN: 10 });
  eq("delta yuvarlanmış", r.results[0].delta, -0.1);
  eq("0.10 eşiği karşılıyor → incelenmeli", r.results[0].verdict, "incelenmeli");
});
ok("özet sayısı yalnız incelenmeli grupları sayar", () => {
  // B fark-yok, C incelenmeli → özet «1 grup referanstan kötü» demeli.
  const r = biasAudit([G("A", 0.9), G("B", 0.88), G("C", 0.5)], { reference: "A", minN: 10 });
  eq("tek incelenmeli", r.results.filter((x) => x.verdict === "incelenmeli").length, 1);
  ok("özet 1 diyor", () => assert.match(r.summary, /\(1 grup referanstan kötü\)/));
});

// ── 7. Ölçek, metrik, clamp ──────────────────────────────────────────────────
ok("duyarlılık metriği seçilebilir", () => {
  const r = biasAudit(
    [G("A", 0.9, { sensitivity: 0.9 }), G("B", 0.9, { sensitivity: 0.5 })],
    { reference: "A", metric: "sensitivity", minN: 10 },
  );
  eq("metrik", r.metric, "sensitivity");
  eq("delta", r.results[0].delta, -0.4);
  eq("karar", r.results[0].verdict, "incelenmeli");
  ok("özet metrik adını taşır", () => assert.match(r.summary, /Duyarlılık @0\.5/));
});
ok("0–1 dışı değer kırpılır", () => {
  const r = biasAudit([G("A", 1.5), G("B", 0.8)], { reference: "A", minN: 10 });
  // Grup sonucu referans değerini taşır; kırpma 1.5 → 1.
  eq("referans 1'e kırpılır", r.results[0].referenceValue, 1);
});
ok("boş liste güvenli", () => {
  const r = biasAudit([]);
  eq("karşılaştırma yok", r.comparisons, 0);
  eq("sonuç yok", r.results.length, 0);
  eq("worst null", r.worst, null);
});

// ── 8. Bağlayıcı ─────────────────────────────────────────────────────────────
ok("evaluateSubgroups çıktısı dönüştürülür", () => {
  const bg = biasGroupsFromSubgroups({
    groups: [{ group: "modalite:CT", n: 200, positives: 100, negatives: 100, auc: 0.9, at05: { sensitivity: 0.88 }, reliable: true }],
  });
  eq("grup", bg[0].group, "modalite:CT");
  eq("auc", bg[0].auc, 0.9);
  eq("duyarlılık at05'ten", bg[0].sensitivity, 0.88);
  eq("güvenilirlik", bg[0].reliable, true);
});
ok("bağlayıcı → denetim uçtan uca", () => {
  const bg = biasGroupsFromSubgroups({
    groups: [
      { group: "A", n: 300, positives: 150, negatives: 150, auc: 0.9, at05: { sensitivity: 0.9 }, reliable: true },
      { group: "B", n: 200, positives: 100, negatives: 100, auc: 0.55, at05: { sensitivity: 0.5 }, reliable: true },
    ],
  });
  const r = biasAudit(bg);
  eq("referans A", r.reference, "A");
  eq("B incelenmeli", r.results[0].verdict, "incelenmeli");
});

// ── 9. Sıralama: incelenmeli önce ────────────────────────────────────────────
ok("sonuçlar incelenmeli önce sıralanır", () => {
  const r = biasAudit(
    [G("A", 0.9), G("iyi", 0.89), G("cok kotu", 0.3), G("orta", 0.99)],
    { reference: "A", minN: 10 },
  );
  eq("ilk sırada incelenmeli", r.results[0].verdict, "incelenmeli");
  ok("ilk sırada en düşük delta", () => assert.equal(r.results[0].group, "cok kotu"));
});

// ── 10. Destekleyici istatistik: güven aralığı + p değeri ────────────────────
// Beklenen değerler bağımsız hesapla doğrulandı (Fisher klasik tablosu,
// Newcombe fark aralığı, Hanley–McNeil varyansı). Hüküm büyüklük kuralında
// kalır; istatistik «fark ne kadar kesin?» sorusunu yanıtlar.
ok("Fisher klasik tablo [[3,1],[1,3]] → p = 34/70", () => {
  assert.ok(Math.abs(fisherExactTwoSided(3, 1, 1, 3) - 34 / 70) < 1e-9);
});
ok("Fisher özdeş oranlarda p ≈ 1", () => {
  assert.ok(Math.abs(fisherExactTwoSided(50, 50, 50, 50) - 1) < 1e-9);
});
ok("Fisher güçlü farkta p çok küçük", () => {
  assert.ok(fisherExactTwoSided(90, 10, 50, 50) < 1e-6);
});
ok("duyarlılık: güçlü farkta GA 0'ı dışarıda bırakır, hüküm değişmez", () => {
  const r = biasAudit(
    [G("A", 0.9, { sensitivity: 0.9 }), G("B", 0.9, { sensitivity: 0.5 })],
    { reference: "A", metric: "sensitivity" },
  );
  const b = r.results.find((x) => x.group === "B")!;
  eq("yöntem", b.stats?.method, "newcombe+fisher");
  eq("karar büyüklük kuralıyla aynı", b.verdict, "incelenmeli");
  eq("test edilen", r.testedComparisons, 1);
  ok("GA üst sınırı < 0", () => assert.ok(b.stats!.ci95Hi < 0));
  ok("GA Newcombe değeriyle uyumlu [-0.545, -0.225] (50 pozitifte)", () => {
    assert.ok(Math.abs(b.stats!.ci95Lo - -0.5450) < 0.002, `${b.stats!.ci95Lo}`);
    assert.ok(Math.abs(b.stats!.ci95Hi - -0.2247) < 0.002, `${b.stats!.ci95Hi}`);
  });
  ok("delta GA içinde", () => assert.ok(b.stats!.ci95Lo <= b.delta! && b.delta! <= b.stats!.ci95Hi));
  ok("p küçük; tek karşılaştırmada düzeltme aynı", () => {
    assert.ok(b.stats!.pValue !== null && b.stats!.pValue < 0.001);
    assert.equal(b.stats!.pAdjusted, b.stats!.pValue);
  });
});
ok("duyarlılık: fark yoksa GA 0'ı kapsar, p büyük", () => {
  const r = biasAudit(
    [G("A", 0.9, { sensitivity: 0.85 }), G("B", 0.9, { sensitivity: 0.83 })],
    { reference: "A", metric: "sensitivity" },
  );
  const b = r.results.find((x) => x.group === "B")!;
  eq("karar", b.verdict, "fark-yok");
  ok("GA 0'ı kapsar", () => assert.ok(b.stats!.ci95Lo < 0 && b.stats!.ci95Hi > 0));
  ok("p > 0.05", () => assert.ok(b.stats!.pValue !== null && b.stats!.pValue > 0.05));
});
ok("duyarlılık: daha iyi grupta GA alt sınırı > 0 (yön korunur)", () => {
  const r = biasAudit(
    [G("A", 0.9, { sensitivity: 0.5 }), G("B", 0.9, { sensitivity: 0.99 })],
    { reference: "A", metric: "sensitivity" },
  );
  const b = r.results.find((x) => x.group === "B")!;
  ok("GA > 0", () => assert.ok(b.stats!.ci95Lo > 0));
});
ok("AUC: Hanley–McNeil aralığı güçlü farkta 0'ı dışarıda bırakır", () => {
  const r = biasAudit(
    [G("A", 0.9, { positives: 50, negatives: 50 }), G("B", 0.6, { positives: 50, negatives: 50 })],
    { reference: "A" },
  );
  const b = r.results.find((x) => x.group === "B")!;
  eq("yöntem", b.stats?.method, "hanley-mcneil");
  ok("GA [-0.428, -0.172] ≈", () => {
    assert.ok(Math.abs(b.stats!.ci95Lo - -0.4276) < 0.002, `${b.stats!.ci95Lo}`);
    assert.ok(Math.abs(b.stats!.ci95Hi - -0.1724) < 0.002, `${b.stats!.ci95Hi}`);
  });
  ok("p < 0.001", () => assert.ok(b.stats!.pValue !== null && b.stats!.pValue < 0.001));
});
ok("AUC = 1 tam ayrışmada bile sıfır genişlikte aralık üretilmez", () => {
  const r = biasAudit(
    [G("A", 1.0, { positives: 50, negatives: 50 }), G("B", 0.9, { positives: 50, negatives: 50 })],
    { reference: "A" },
  );
  const b = r.results.find((x) => x.group === "B")!;
  ok("genişlik > 0 ve sonlu", () => {
    assert.ok(b.stats!.ci95Hi > b.stats!.ci95Lo, JSON.stringify(b.stats));
    assert.ok(Number.isFinite(b.stats!.ci95Lo) && Number.isFinite(b.stats!.ci95Hi));
  });
});
ok("kanit-yok karşılaştırmada istatistik yok (uydurma GA yok)", () => {
  const r = biasAudit([G("A", 0.9), G("B", 0.2, { n: 10, reliable: false })], { reference: "A" });
  eq("stats null", r.results[0].stats, null);
  eq("test edilen 0", r.testedComparisons, 0);
});
ok("Bonferroni: pAdjusted test edilen sayıyla çarpılır", () => {
  const r = biasAudit(
    [G("A", 0.9, { sensitivity: 0.9 }), G("B", 0.9, { sensitivity: 0.5 }), G("C", 0.9, { sensitivity: 0.5 })],
    { reference: "A", metric: "sensitivity" },
  );
  eq("test edilen 2", r.testedComparisons, 2);
  for (const x of r.results) {
    ok(`pAdjusted = 2×p (${x.group})`, () => {
      assert.ok(x.stats!.pAdjusted !== null && x.stats!.pAdjusted! > x.stats!.pValue!);
      assert.ok(Math.abs(x.stats!.pAdjusted! - 2 * x.stats!.pValue!) < 1e-15);
    });
  }
});
ok("istatistik deterministiktir (aynı girdi → aynı çıktı)", () => {
  const input = [G("A", 0.9, { sensitivity: 0.9 }), G("B", 0.9, { sensitivity: 0.62 })];
  const r1 = biasAudit(input, { reference: "A", metric: "sensitivity" });
  const r2 = biasAudit(input, { reference: "A", metric: "sensitivity" });
  eq("stats eşit", r1.results[0].stats, r2.results[0].stats);
});

console.log(`\nmodel-bias: ${passed} doğrulama PASS`);
