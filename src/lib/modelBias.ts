/**
 * t-validation — **demografik/alt grup yanlılık denetimi** (saf çekirdek).
 *
 * ## Neden bu modül var
 *
 * `evaluateSubgroups` (`modelEvaluate.ts`) her grup için metriği **ölçer**, ama
 * «bu grup diğerlerinden kötü mü?» sorusunu yanıtlamaz: referans grup yok,
 * farkın büyüklüğü yok, çoklu karşılaştırma düzeltmesi yok. Bir tabloda 20
 * grubun AUC'sini yan yana görmek **yanlılık kanıtı değildir** — 20 gruptan
 * birinin şans eseri düşük çıkması beklenir (çoklu karşılaştırma). Bu modül o
 * boşluğu kapatır.
 *
 * ## Ne yapar
 *
 *  1. Bir **referans grup** seçer (açıkça verilir ya da en büyük güvenilir grup).
 *  2. Her grupla referans arasındaki farkı hesaplar (AUC ve duyarlılık yönü
 *     doğru ele alınarak: ikisi de «yüksek iyi»).
 *  3. Farkı **örneklem büyüklüğüne göre** anlamlı sayar (`minDelta`, `n`).
 *  4. **Bonferroni düzeltmesi** uygular: k karşılaştırma varsa eşik `α/k`.
 *     Düzeltilmemiş bir «en kötü grup» seçimi veri madenciliğidir.
 *  5. Sonuç: `fark-yok` / `uyari` / `incelenmeli` / `kanit-yok`. **Hüküm
 *     vermeyen durumlar açıkça adlandırılır** — «yanlılık yok» asla otomatik
 *     söylenmez.
 *
 * ## Dürüst sınırlar (kritik)
 *
 *  - Bu, **istatistiksel bir yanlılık testi değildir**: bootstrap/permütasyon
 *    yok, güven aralığı yok, eşleştirilmiş tasarım yok. Referans grupla
 *    «büyük fark + yeterli örneklem» kuralıdır, istatistiksel çıkarım değildir.
 *  - **«Yanlılık yok» sonucu üretilmez**: en iyi hâlde `fark-yok` denir, bu
 *    «ölçülen grupta büyük fark görülmedi» demektir; adalet kanıtı değildir.
 *  - Klinik karar / regülasyon kanıtı değildir; kurumun doğrulama sürecine
 *    **girdi** olur.
 *  - Gruplar çağıranın etiketidir (`modalite:CT`, `cinsiyet:K` …). Etiketin
 *    doğruluğu bu modülün sorumluluğu dışındadır.
 *
 * Tasarım kararları:
 *  - **Eksik metrik 0 sayılmaz**; karşılaştırmaya girmez ve rapor `kanit-yok`
 *    der (sessiz geçiş yok).
 *  - **Küçük grup** (`n < minN` ya da tek sınıf) `kanit-yok`; eşik altında olsa
 *    bile alarm üretmez (gürültüyle alarm çalmak alarmı değersizleştirir).
 *  - `α/k` düzeltmesi **yalnız** `p` yerine bir **büyüklük kuralı** olarak
 *    kullanılır: anlamlılık iddiası yok, yalnız «kaç grup karşılaştırıldıysa
 *    o kadar sıkı bak» ilkesi.
 */

/** Karşılaştırılan metrik. */
export type BiasMetric = "auc" | "sensitivity";

export const BIAS_METRIC_LABEL: Record<BiasMetric, string> = {
  auc: "ROC-AUC",
  sensitivity: "Duyarlılık @0.5",
};

/** Bir grubun ölçülen hâli (girdi). */
export interface BiasGroup {
  /** Grup etiketi (`cinsiyet:K`, `yaş:65+`, `modalite:CT` …). */
  group: string;
  /** Örneklem. */
  n: number;
  positives: number;
  negatives: number;
  /** `null` = hesaplanamadı (tek sınıf/boş). 0 sayılmaz. */
  auc: number | null;
  sensitivity: number | null;
  /** Grup yorumlanabilir mi (n ≥ minN ve iki sınıf). */
  reliable: boolean;
}

/**
 * Karar düzeyi.
 *  - `referans`     : referans grubun kendisi.
 *  - `fark-yok`     : yeterli veri var, eşiği aşan fark yok. **«Yanlılık yok» DEĞİL.**
 *  - `uyari`        : fark eşiği aşıyor **ama** çoklu karşılaştırma düzeltmesinden sonra da mı?
 *                     `alphaAdjusted` karşılaştırması sonucu buraya düşer.
 *  - `incelenmeli`  : düzeltilmiş eşiği aşan fark → insan incelemesi gerekir.
 *  - `kanit-yok`    : veri yetersiz / metrik yok / tek sınıf → **hüküm verilmez**.
 */
export type BiasVerdict = "referans" | "fark-yok" | "uyari" | "incelenmeli" | "kanit-yok";

export interface BiasComparison {
  group: string;
  n: number;
  /** Grubun metriği (yoksa null). */
  value: number | null;
  /** Referansın metriği (yoksa null). */
  referenceValue: number | null;
  /** `value - referenceValue` (yön düzeltilmiş; pozitif = referanstan **düşük** değil, iyi taraf). */
  delta: number | null;
  /** `true` = grup referanstan **kötü**. */
  worse: boolean | null;
  /** Bu karşılaştırma için gereken en küçük anlamlı fark (düzeltilmiş). */
  adjustedMinDelta: number;
  verdict: BiasVerdict;
  reason: string;
}

export interface BiasReport {
  metric: BiasMetric;
  /** Referans grup etiketi (yoksa null → karşılaştırma yapılmadı). */
  reference: string | null;
  /** Referans nasıl seçildi (açık / en büyük güvenilir / yok). */
  referenceHow: "acik" | "en-buyuk-guvenilir" | "yok";
  /** Karşılaştırma sayısı (Bonferroni k'sı; referans hariç). */
  comparisons: number;
  /** Düzeltilmiş eşik: `minDelta * (1 + ln k)` — k arttıkça sıkılaşır. */
  adjustedMinDelta: number;
 /** α (bilgi amaçlı; anlamlılık iddiası yok). */
  alpha: number;
  minN: number;
  results: BiasComparison[];
  /** En kötü grup (varsa) — yalnız `incelenmeli`/`uyari`. */
  worst: { group: string; delta: number; verdict: BiasVerdict } | null;
  /** Tek cümlelik hüküm — «yanlılık yok» demez. */
  summary: string;
}

export interface BiasOptions {
  metric?: BiasMetric;
  /** Açık referans grup etiketi. Verilmezse en büyük güvenilir grup seçilir. */
  reference?: string;
  /** Anlamlı sayılan en küçük fark (0–1 ölçeğinde). Varsayılan 0.10. */
  minDelta?: number;
  /** Grup başına en küçük n. Varsayılan 30. */
  minN?: number;
  /** α (yalnız bilgi). Varsayılan 0.05. */
  alpha?: number;
}

export const BIAS_DEFAULTS = { minDelta: 0.10, minN: 30, alpha: 0.05 } as const;

/**
 * Çoklu karşılaştırma için eşik çarpanı.
 *
 * Bonferroni'nin `α/k` mantığını **büyüklük eşiğine** uygularız: k
 * karşılaştırma varsa `minDelta` de `k` ile sıkılaşmalı. Logaritmik sıkılaşma
 * (`1 + ln k`) seçildi çünkü k büyüdüğünde eşiği 1'e kadar şişirip hiçbir şeyi
 * yakalayamaz hâle getirmek de bir hatadır. k=1 → ×1, k=10 → ×3.3, k=20 → ×4.
 *
 * Not: bu bir istatistiksel güç hesabı değildir; keyfî ama **açık ve sabit**
 * bir kuraldır. Kuralın kendisi teste sabitlenir.
 */
export function adjustedDelta(minDelta: number, k: number): number {
  if (k <= 1) return minDelta;
  return minDelta * (1 + Math.log(k));
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/**
 * Kayan nokta toleransı. `0.88 - 0.78` gerçekte `0.09999999999999998` döner;
 * tam eşikte (minDelta = 0.10) bu, kullanıcıya «0.10 < 0.10» gibi anlamsız
 * görünen bir karar üretir. Eşik karşılaştırmaları bu toleransla yapılır.
 */
const EPS = 1e-9;

/** Sunum için 6 ondalık (karar hesabı tam hassasiyetle yapılır). */
const r6 = (v: number) => Math.round(v * 1e6) / 1e6;

/** Eşik karşılaştırması: `a < b` (toleranslı). */
const lt = (a: number, b: number) => a < b - EPS;

/**
 * Yanlılık denetimi (saf). Girdi: `evaluateSubgroups` çıktısı ya da eşdeğeri.
 *
 * Hiçbir durumda «yanlılık yok» dönmez; en iyi hâl `fark-yok`tur ve bu
 * «bu örneklemde eşiği aşan fark görülmedi» demektir.
 */
export function biasAudit(groups: readonly BiasGroup[], opts: BiasOptions = {}): BiasReport {
  const metric: BiasMetric = opts.metric ?? "auc";
  const minDelta = clamp01(opts.minDelta ?? BIAS_DEFAULTS.minDelta);
  const minN = Math.max(1, Math.floor(opts.minN ?? BIAS_DEFAULTS.minN));
  const alpha = opts.alpha ?? BIAS_DEFAULTS.alpha;

  const valueOf = (g: BiasGroup): number | null => {
    const v = metric === "auc" ? g.auc : g.sensitivity;
    if (v === null || !Number.isFinite(v)) return null;
    return clamp01(v);
  };
  const usable = (g: BiasGroup): boolean =>
    g.reliable && g.n >= minN && g.positives > 0 && g.negatives > 0 && valueOf(g) !== null;

  // Referans seçimi
  let ref: BiasGroup | null = null;
  let referenceHow: BiasReport["referenceHow"] = "yok";
  if (opts.reference) {
    ref = groups.find((g) => g.group === opts.reference) ?? null;
    if (ref) referenceHow = "acik";
  }
  if (!ref) {
    const candidates = groups.filter(usable).sort((a, b) => b.n - a.n || a.group.localeCompare(b.group, "tr"));
    if (candidates.length > 0) { ref = candidates[0]; referenceHow = "en-buyuk-guvenilir"; }
  }

  const others = groups.filter((g) => g.group !== ref?.group);
  const k = others.length;
  const adj = adjustedDelta(minDelta, k);
  const refValue = ref ? valueOf(ref) : null;

  if (!ref || refValue === null) {
    const why = !ref
      ? "Güvenilir referans grup yok — karşılaştırma yapılamaz."
      : "Referans grubun metriği hesaplanamadı — karşılaştırma yapılamaz.";
    return {
      metric, reference: ref?.group ?? null, referenceHow, comparisons: k,
      adjustedMinDelta: r6(adj), alpha, minN, results: [], worst: null,
      summary: `${why} «Yanlılık yok» denemez; kanıt yok.`,
    };
  }

  const results: BiasComparison[] = others.map((g) => {
    const v = valueOf(g);
    if (v === null || !g.reliable || g.n < minN || g.positives === 0 || g.negatives === 0) {
      const reason = v === null
        ? "Metrik hesaplanamadı (tek sınıf/boş örneklem) — 0 sayılmaz."
        : !g.reliable || g.n < minN
          ? `Örneklem yetersiz (n=${g.n} < ${minN}) — hüküm verilmez.`
          : "Grup iki sınıfı da içermiyor — hüküm verilmez.";
      return {
        group: g.group, n: g.n, value: v === null ? null : r6(v), referenceValue: r6(refValue),
        delta: null, worse: null, adjustedMinDelta: r6(adj), verdict: "kanit-yok", reason,
      };
    }
    const delta = v - refValue; // ikisi de «yüksek iyi»
    const worse = delta < 0;
    const mag = Math.abs(delta);
    let verdict: BiasVerdict;
    let reason: string;
    if (lt(mag, minDelta)) {
      verdict = "fark-yok";
      reason = `Fark ${mag.toFixed(3)} < ${minDelta} — bu örneklemde anlamlı fark görülmedi (yanlılık yok demek DEĞİL).`;
    } else if (lt(mag, adj)) {
      verdict = "uyari";
      reason = `Fark ${mag.toFixed(3)} ≥ ${minDelta} ama düzeltilmiş eşik ${adj.toFixed(3)} altında (${k} karşılaştırma) — tek başına inceleme nedeni değil.`;
    } else {
      verdict = "incelenmeli";
      reason = `Fark ${mag.toFixed(3)} ≥ düzeltilmiş eşik ${adj.toFixed(3)} (${k} karşılaştırma) — insan incelemesi gerekir.`;
    }
    return {
      group: g.group, n: g.n, value: r6(v), referenceValue: r6(refValue),
      delta: r6(delta), worse, adjustedMinDelta: r6(adj), verdict, reason,
    };
  });

  results.sort((a, b) =>
    Number(b.verdict === "incelenmeli") - Number(a.verdict === "incelenmeli")
    || (a.delta === null ? 1 : 0) - (b.delta === null ? 1 : 0)
    || (a.delta ?? 0) - (b.delta ?? 0)
    || a.group.localeCompare(b.group, "tr"),
  );

  const flagged = results.filter((r) => r.verdict === "incelenmeli" || r.verdict === "uyari");
  /**
   * «En kötü» **yalnız referanstan kötü** olan bir grup olabilir. Daha iyi
   * olan büyük fark da incelenmeye değerdir ama «worst» diye etiketlenirse
   * rapor yanlış yön gösterir (düzeltilen kusur).
   */
  const worseFlagged = flagged
    .filter((r) => r.worse === true && r.delta !== null)
    .sort((a, b) => (a.delta ?? 0) - (b.delta ?? 0));
  const worstFirst = worseFlagged[0] ?? null;
  const worst = worstFirst && worstFirst.delta !== null
    ? { group: worstFirst.group, delta: worstFirst.delta, verdict: worstFirst.verdict }
    : null;

  const counted = results.filter((r) => r.verdict !== "kanit-yok").length;
  const noEvidence = results.length - counted;
  // Yalnız **incelenmeli** sayılır: `uyari` (düzeltilmiş eşik altı) «kötü» diye
  // sayılırsa özet, tek başına karar nedeni olmayan farkları abartır.
  const worseCount = results.filter((r) => r.worse === true && r.verdict === "incelenmeli").length;

  let summary: string;
  if (counted === 0) {
    summary = `Referans «${ref.group}» seçildi; hiçbir grup karşılaştırılabilir değil (${noEvidence} grup kanıt yok). «Yanlılık yok» denemez.`;
  } else if (flagged.length === 0) {
    summary = `Referans «${ref.group}» (${BIAS_METRIC_LABEL[metric]}=${refValue.toFixed(3)}); ${counted} grupta düzeltilmiş eşiği (${adj.toFixed(3)}) aşan fark yok. Bu «yanlılık yok» demek DEĞİLDİR — yalnız bu örneklemde büyük fark görülmedi.`;
  } else {
    summary = `Referans «${ref.group}» (${BIAS_METRIC_LABEL[metric]}=${refValue.toFixed(3)}); ${flagged.length} grupta fark eşiği aştı (${worseCount} grup referanstan kötü). İnceleme gerekli; «yanlılık yok» denemez.`;
  }

  return {
    metric, reference: ref.group, referenceHow, comparisons: k,
    adjustedMinDelta: r6(adj), alpha, minN, results, worst, summary,
  };
}

/** `evaluateSubgroups` çıktısını denetim girdisine çevirir (bağlayıcı). */
export function biasGroupsFromSubgroups(
  subgroups: { groups: readonly { group: string; n: number; positives: number; negatives: number; auc: number | null; at05: { sensitivity: number | null }; reliable: boolean }[] },
): BiasGroup[] {
  return subgroups.groups.map((g) => ({
    group: g.group,
    n: g.n,
    positives: g.positives,
    negatives: g.negatives,
    auc: g.auc,
    sensitivity: g.at05.sensitivity,
    reliable: g.reliable,
  }));
}
