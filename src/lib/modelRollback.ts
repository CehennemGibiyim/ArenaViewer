/**
 * Kanarya (canary) değerlendirmesi ve **otomatik geri alma kararı** (a-modelops).
 *
 * Neden: kayıt defteri trafik payı atayabiliyordu ama "yeni sürüm gerçekten daha
 * kötü mü?" sorusuna ölçülü bir yanıt yoktu; geri alma hekimin sezgisine
 * kalıyordu. Bu modül iki sürümün **hekim onay oranlarını** (ve varsa kalibrasyon
 * hatasını, ECE) karşılaştırır ve `terfi | bekle | geri-al` kararını **gerekçesiyle**
 * verir.
 *
 * Yöntem:
 *  - Oranlar için Wilson skor aralığı, fark için **Newcombe hibrit skor aralığı**
 *    (küçük örnekte Wald aralığı yanıltıcıdır).
 *  - Karar eşikleri: `minCanaryN` (varsayılan 50) altında **karar verilmez**;
 *    `minPromoteN` (varsayılan 200) ve fark GA'sının alt sınırı `-marj` üstünde
 *    ise **terfi**; fark GA'sının üst sınırı `-marj` altında ise (yani kanarya
 *    marjdan daha kötü) **geri-al**; aksi hâlde **bekle**.
 *  - ECE farkı `maxEceIncrease`'tan fazlaysa geri-al; terfi engellenir.
 *
 * DÜRÜST SINIRLAR:
 *  - Onay oranı **klinik doğruluk değildir**: hekimin AI önerisini kabul etmesi
 *    demektir; iş yükü, vardiya ve vaka karışımından etkilenir.
 *  - Test vaka karışımı (case mix) düzeltmesi yoktur; iki grup farklı hasta
 *    popülasyonundan geliyorsa yorumlanamaz.
 *  - Bu modül **karar üretir**, kayıt değiştirmez: uygulama `POST
 *    /api/ai/registry/rollback` ucunda **açık onayla** (`dryRun:false`) yapılır,
 *    varsayılan kuru çalıştırmadır ve her uygulama denetime yazılır.
 */

export interface CanaryArm {
  /** Değerlendirilen öneri sayısı. */
  n: number;
  /** Hekimin onayladığı öneri sayısı. */
  approved: number;
  /** İsteğe bağlı: kalibrasyon hatası (ECE, 0–1). */
  ece?: number | null;
}

export interface CanaryThresholds {
  /** Karar için gereken en küçük kanarya örneği. */
  minCanaryN?: number;
  /** Terfi için gereken en küçük kanarya örneği. */
  minPromoteN?: number;
  /** Kabul edilebilir gerileme marjı (oran farkı, örn. 0.05 = 5 puan). */
  margin?: number;
  /** Kabul edilebilir ECE artışı (örn. 0.05). */
  maxEceIncrease?: number;
}

export type CanaryDecision = "terfi" | "bekle" | "geri-al";

export interface CanaryResult {
  valid: boolean;
  decision: CanaryDecision;
  baselineRate: number | null;
  canaryRate: number | null;
  /** Kanarya − bazal (oran; pozitif = kanarya daha iyi). */
  delta: number | null;
  /** Farkın %95 Newcombe aralığı (oran biriminde). */
  ci95: { lo: number; hi: number } | null;
  eceDelta: number | null;
  reasons: string[];
  note: string;
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/** Wilson skor aralığı (95%). */
export function wilsonInterval(successes: number, n: number, z = 1.96): { lo: number; hi: number } | null {
  if (!Number.isFinite(n) || n <= 0 || !Number.isFinite(successes)) return null;
  const s = Math.max(0, Math.min(n, successes));
  const p = s / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const half = (z / denom) * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  return { lo: clamp01(center - half), hi: clamp01(center + half) };
}

/** İki oranın farkı için Newcombe hibrit skor aralığı. */
export function newcombeDifference(
  successesA: number,
  nA: number,
  successesB: number,
  nB: number,
  z = 1.96,
): { lo: number; hi: number } | null {
  const a = wilsonInterval(successesA, nA, z);
  const b = wilsonInterval(successesB, nB, z);
  if (!a || !b) return null;
  const pA = clamp01(successesA / nA);
  const pB = clamp01(successesB / nB);
  const diff = pA - pB;
  const lo = diff - Math.sqrt((pA - a.lo) ** 2 + (b.hi - pB) ** 2);
  const hi = diff + Math.sqrt((a.hi - pA) ** 2 + (pB - b.lo) ** 2);
  return { lo: Math.max(-1, lo), hi: Math.min(1, hi) };
}

function validArm(arm: CanaryArm | undefined): boolean {
  if (!arm) return false;
  if (!Number.isFinite(arm.n) || arm.n <= 0) return false;
  if (!Number.isFinite(arm.approved) || arm.approved < 0 || arm.approved > arm.n) return false;
  if (arm.ece !== undefined && arm.ece !== null && (!Number.isFinite(arm.ece) || arm.ece < 0 || arm.ece > 1)) return false;
  return true;
}

/** Kanarya sürümünün bazal sürüme göre değerlendirmesi. */
export function evaluateCanary(
  baseline: CanaryArm,
  canary: CanaryArm,
  thresholds: CanaryThresholds = {},
): CanaryResult {
  const minCanaryN = Math.max(1, Math.round(thresholds.minCanaryN ?? 50));
  const minPromoteN = Math.max(minCanaryN, Math.round(thresholds.minPromoteN ?? 200));
  const margin = Number.isFinite(thresholds.margin) && (thresholds.margin as number) >= 0 ? (thresholds.margin as number) : 0.05;
  const maxEce = Number.isFinite(thresholds.maxEceIncrease) && (thresholds.maxEceIncrease as number) >= 0
    ? (thresholds.maxEceIncrease as number)
    : 0.05;

  const base: CanaryResult = {
    valid: false,
    decision: "bekle",
    baselineRate: null,
    canaryRate: null,
    delta: null,
    ci95: null,
    eceDelta: null,
    reasons: [],
    note:
      "Onay oranı klinik doğruluk değildir (hekimin AI önerisini kabulü); vaka karışımı düzeltmesi yapılmaz. " +
      "Karar tek başına trafiği değiştirmez; uygulama açık onaylı uçla (`dryRun:false`) ve denetim iziyle yapılır.",
  };

  if (!validArm(baseline) || !validArm(canary)) {
    return {
      ...base,
      reasons: ["Geçersiz sayılar: n > 0, 0 ≤ onay ≤ n ve ECE 0–1 aralığında olmalı."],
    };
  }

  const pB = baseline.approved / baseline.n;
  const pC = canary.approved / canary.n;
  const delta = pC - pB;
  const ci = newcombeDifference(canary.approved, canary.n, baseline.approved, baseline.n);
  const eceDelta =
    baseline.ece !== undefined && baseline.ece !== null && canary.ece !== undefined && canary.ece !== null
      ? canary.ece - baseline.ece
      : null;
  const reasons: string[] = [];
  reasons.push(`Bazal onay %${(pB * 100).toFixed(1)} (n=${baseline.n}), kanarya %${(pC * 100).toFixed(1)} (n=${canary.n}).`);
  if (ci) {
    reasons.push(
      `Fark %${(delta * 100).toFixed(1)} (%95 GA ${(ci.lo * 100).toFixed(1)}…${(ci.hi * 100).toFixed(1)} puan).`,
    );
  }
  if (eceDelta !== null) {
    reasons.push(`Kalibrasyon hatası (ECE) değişimi ${eceDelta >= 0 ? "+" : ""}${eceDelta.toFixed(3)}.`);
  }

  if (canary.n < minCanaryN) {
    reasons.push(`Kanarya örneği yetersiz (n=${canary.n} < ${minCanaryN}); erken karar verilmez.`);
    return { ...base, valid: true, baselineRate: pB, canaryRate: pC, delta, ci95: ci, eceDelta, reasons };
  }

  const eceWorse = eceDelta !== null && eceDelta > maxEce;
  if (ci && ci.hi < -margin) {
    reasons.push(`Kanarya marjdan (${(margin * 100).toFixed(0)} puan) daha kötü: fark GA'sının üst sınırı ${(ci.hi * 100).toFixed(1)} puan.`);
    if (eceWorse) reasons.push("Kalibrasyon hatası da arttı.");
    return { ...base, valid: true, decision: "geri-al", baselineRate: pB, canaryRate: pC, delta, ci95: ci, eceDelta, reasons };
  }
  if (eceWorse) {
    reasons.push(`ECE ${eceDelta!.toFixed(3)} arttı (> ${maxEce}); kalibrasyon bozuldu.`);
    return { ...base, valid: true, decision: "geri-al", baselineRate: pB, canaryRate: pC, delta, ci95: ci, eceDelta, reasons };
  }
  if (canary.n >= minPromoteN && ci && ci.lo > -margin && ci.hi >= 0) {
    reasons.push(`Kanarya en az ${minPromoteN} örnekte marj içinde kaldı (GA alt sınırı ${(ci.lo * 100).toFixed(1)} puan).`);
    return { ...base, valid: true, decision: "terfi", baselineRate: pB, canaryRate: pC, delta, ci95: ci, eceDelta, reasons };
  }
  if (ci && ci.hi < 0) {
    // Anlamlı düşüş var ama marjın içinde: terfi ettirmek gerekçe ister.
    reasons.push("Kanarya bazaldan anlamlı olarak düşük (GA tamamen 0'ın altında); marj içinde olsa da terfi için gerekçe gerekir.");
  } else {
    reasons.push(
      canary.n < minPromoteN
        ? `Terfi için daha fazla örnek gerekli (n=${canary.n} < ${minPromoteN}).`
        : "Fark belirsiz: GA marjı kesiyor; daha fazla örnek toplanmalı.",
    );
  }
  return { ...base, valid: true, decision: "bekle", baselineRate: pB, canaryRate: pC, delta, ci95: ci, eceDelta, reasons };
}
