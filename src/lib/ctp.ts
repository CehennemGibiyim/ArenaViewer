/**
 * CTP perfüzyon — cSVD (circular/truncated SVD) dekonvolüsyonu ve otomatik AIF seçimi.
 *
 * `stroke.ts` içindeki `ctpSummary` yalnızca eğri özelliklerine (zirve, AUC)
 * bakar; gerçek CBF/CBV/MTT/Tmax için doku eğrisinin arteriyel giriş
 * fonksiyonu (AIF) ile DEKONVOLÜSYONU gerekir. Bu modül onu yapar:
 *
 *   c(t) = CBF · (a * R)(t)      →   h = A⁻¹c  (h: akış ölçekli impuls yanıtı)
 *   CBF = max(h),  CBV = ∫h dt,  MTT = CBV / CBF,  Tmax = argmax(R)
 *
 * Tekil değer kesme (truncation) gürültüyü bastırır (SVD dekonvolüsyonu).
 *
 * SINIRLAR (kullanıcıya da yazılır): değerler RÖLATİF'tir (mutlak mL/100 g/dk
 * vermek için dansite→konsantrasyon (ρ) kalibrasyonu ve venöz çıkış ölçümü
 * gerekir). Hareket düzeltmesi ve kan beyin bariyeri geçirgenliği modeli yoktur.
 * Klinik karar aracı DEĞİLDİR.
 */

export interface Curve {
  /** Saniye, artan */
  t: number[];
  /** HU (veya zıt) yoğunluk */
  v: number[];
}

export interface DeconvOptions {
  /**
   * Tekil değer kesme oranı (0–1). Kesme gürültüyü bastırır ama MTT'yi YUKARI
   * yanlı yapar; gürültüsüz/az gürültülü eğrilerde 0 (tam ters çözüm) en doğru
   * sonucu verir. Varsayılan 0.05; gürültülü veride 0,05–0,15 önerilir.
   */
  truncation?: number;
  /** Eğri tabanı (baseline) çıkarılsın mı. Varsayılan true. */
  subtractBaseline?: boolean;
  /** Negatif salınımlar sıfırlansın mı (cSVD sonrası standart). Varsayılan true. */
  clampNegative?: boolean;
  /**
   * Gecikme düzeltmesi (delay-shift). Varsayılan **true**.
   *
   * Kesilmiş SVD, doku eğrisi AIF'e göre geciktiğinde CBF'i olduğundan düşük,
   * CBV/MTT'yi yüksek gösterir (sentetik doğrulama: 2–6 sn gecikmede CBF
   * 0,30 → 0,13, MTT 1,0 → 9–11 sn). Düzeltme, taban-çıkarılmış normalize
   * çapraz korelasyonla **gecikmeyi kestirir** ve doku eğrisini o kadar örnek
   * erken kaydırıp yeniden çözer; kestirilen gecikme sonuçta `delaySec`
   * olarak raporlanır (Tmax'a eklenir).
   */
  delayCorrection?: boolean;
}

export interface DeconvResult {
  /** Örnekleme aralığı (sn) */
  dt: number;
  /** Akış ölçekli impuls yanıtı h(t) */
  h: number[];
  /** Kalıntı fonksiyonu R(t) = 1 - ∫h/CBV (0–1) */
  residue: number[];
  /** Rölatif CBF = max h */
  cbf: number;
  /** Rölatif CBV = ∫h dt */
  cbv: number;
  /** Ortalama geçiş süresi (sn) = CBV/CBF */
  mttSec: number;
  /**
   * Tmax benzeri gecikme (sn): kalıntı fonksiyonu R(t) ilk kez 0.9'un altına
   * indiği an — bolus geliş gecikmesi. (R, tanımı gereği t=0'da 1'e yakın başlar;
   * bu nedenle "tepe zamanı" değil "düşüş başlangıcı" kullanılır.)
   */
  tmaxSec: number;
  /** Kesilen tekil değer sayısı / toplam */
  truncated: string;
  /**
   * Kestirilen doku↔AIF gecikmesi (sn, pozitif = doku geç). Gecikme düzeltmesi
   * kapalıysa 0. `tmaxSec` bu değeri **içerir** (hizalanmış çözümden gelen
   * süreye eklenir) — böylece düzeltme Tmax'ı yapay olarak sıfırlamaz.
   */
  delaySec: number;
  caveat: string;
}

const EPS = 1e-12;

/** İlk `upto` örneğin medyanı (kontrast öncesi taban için). */
function medianOf(v: number[], upto: number): number {
  const n = Math.max(1, Math.min(v.length, upto));
  const head = [...v.slice(0, n)].sort((a, b) => a - b);
  return head[Math.floor(head.length / 2)] ?? 0;
}

/**
 * Kontrast geliş anı: AIF'in ilk %10 yükseldiği örnek. Taban (baseline) yalnızca
 * bu andan ÖNCEKİ örneklerden hesaplanır — ilk %20 dilim kullanılırsa yükselişin
 * başlangıcı da tabana karışır ve perfüzyon değerleri olduğundan düşük çıkar.
 */
export function bolusOnset(curve: Curve): number {
  const n = Math.max(1, Math.min(curve.t.length, curve.v.length));
  const b = medianOf(curve.v, Math.max(1, Math.min(3, n)));
  let peak = -Infinity;
  for (let i = 0; i < n; i++) if (curve.v[i] > peak) peak = curve.v[i];
  const amp = peak - b;
  if (!(amp > 0)) return 1;
  const thr = b + 0.1 * amp;
  for (let i = 0; i < n; i++) if (curve.v[i] >= thr) return Math.max(1, i);
  return 1;
}

/** Simetrik matrisin özayrışımı (Jacobi rotasyonları). Küçük N (≤ 128) için yeterli. */
export function jacobiEigen(a0: number[][], maxSweeps = 60): { values: number[]; vectors: number[][] } {
  const n = a0.length;
  const a = a0.map((r) => [...r]);
  const v: number[][] = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)));
  for (let sweep = 0; sweep < maxSweeps; sweep++) {
    let off = 0;
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) off += a[i][j] * a[i][j];
    if (off <= EPS) break;
    for (let p = 0; p < n - 1; p++) {
      for (let q = p + 1; q < n; q++) {
        if (Math.abs(a[p][q]) < EPS) continue;
        const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const s = t * c;
        for (let k = 0; k < n; k++) {
          const akp = a[k][p], akq = a[k][q];
          a[k][p] = c * akp - s * akq;
          a[k][q] = s * akp + c * akq;
        }
        for (let k = 0; k < n; k++) {
          const apk = a[p][k], aqk = a[q][k];
          a[p][k] = c * apk - s * aqk;
          a[q][k] = s * apk + c * aqk;
        }
        for (let k = 0; k < n; k++) {
          const vkp = v[k][p], vkq = v[k][q];
          v[k][p] = c * vkp - s * vkq;
          v[k][q] = s * vkp + c * vkq;
        }
      }
    }
  }
  return { values: a.map((r, i) => r[i]), vectors: v };
}

/**
 * Mutlak akış kalibrasyonu — dansite → konsantrasyon dönüşümü (ρ).
 *
 * Rölatif CBF (cSVD) **doku ve arter sinyallerinin aynı ölçekte** olduğunu
 * varsayar. Gerçekte kontrast konsantrasyonu sinyal değişimine doğrusal değil,
 * efektif dansiteye (ρ · hematokrit düzeltmesi) bölünerek bağlıdır:
 *
 *   C(t) = ΔHU(t) / (ρ · k_Hct)
 *
 * `relToAbsoluteCbf`, rölatif CBF'yi verilen ρ ve hematokritle mL/100 g/dk'ya
 * çevirir. **Girdi ρ kullanıcı/kurum kalibrasyonundan gelir** — bu modül onu
 * ölçmez, ölçüyormuş gibi de yapmaz:
 *  - ρ, tarayıcı protokolünden (kVp) veya büyük damar dansite ölçümünden gelir;
 *  - k_Hct = (1 − Hct) / (1 − 0,4) — venöz Hct örneklemesi gerekir;
 *  - venöz çıkış (drain) ölçümü ayrıca gerekir; burada YOK.
 *
 * Kullanılan literatür bağıntısı (Wintermark ve ark. cSVD): CBF_mutlak ≈
 * rCBF × (ρ · k_Hct) ile ölçeklenir — yani kalibrasyon **tek çarpan**dır ve
 * kalibrasyon yoksa mutlak değer üretilmez (`null`), uydurulmaz.
 */
export interface AbsoluteFlowInput {
  /** Rölatif CBF (deconvolve().cbf) */
  rcbf: number;
  /** Efektif dansite ρ (0,3–0,9 aralığı tipik; birimi keyfi) */
  rho: number;
  /** Venöz hematokrit (0–1). Verilmezse 0,45 varsayılmaz → null. */
  hematocrit?: number;
}

export interface AbsoluteFlowResult {
  /** mL/100 g/dk; kalibrasyon yoksa null */
  cbfMl: number | null;
  /** Uygulanan toplam çarpan (ρ · k_Hct); kalibrasyon yoksa null */
  factor: number | null;
  /** Kullanılan Hct (verilmediyse null) */
  hematocrit: number | null;
  /** Neden hesaplanamadı (tanılama) */
  reason?: string;
}

/** Referans hematokrit: literatür bağıntısındaki 0,4 — **varsayılan değil**. */
export const REFERENCE_HCT = 0.4;
/** ρ'nun fiziksel olarak anlamlı kabul edilen aralığı (dışı reddedilir). */
export const RHO_RANGE: readonly [number, number] = [0.3, 0.9];

/**
 * Rölatif CBF'yi mutlak mL/100 g/dk'ya çevirir.
 *
 * Kalibrasyonsuz çağrı **null** döner (sessizce varsayılan üretmez). ρ veya Hct
 * aralık dışıysa yine null + `reason` döner. Bu, "mutlak akım" iddiasının
 * yalnız gerçek kalibrasyon girdisiyle yapılmasını zorlar.
 */
export function relToAbsoluteCbf(input: AbsoluteFlowInput): AbsoluteFlowResult {
  const { rcbf, rho, hematocrit } = input;
  const fail = (reason: string): AbsoluteFlowResult => ({ cbfMl: null, factor: null, hematocrit: hematocrit ?? null, reason });
  if (!Number.isFinite(rcbf) || !Number.isFinite(rho)) return fail("rho/rcbf sonlu değil");
  if (rho < RHO_RANGE[0] || rho > RHO_RANGE[1]) return fail(`rho ${RHO_RANGE.join("–")} aralığı dışında`);
  if (hematocrit === undefined) return fail("hematokrit verilmedi");
  if (!(hematocrit > 0.1) || !(hematocrit < 0.75)) return fail("hematokrit fizyolojik aralık dışında");
  const kHct = (1 - hematocrit) / (1 - REFERENCE_HCT);
  const factor = rho * kHct;
  return { cbfMl: rcbf * factor, factor, hematocrit };
}

/**
 * Doku ile AIF arasındaki gecikmeyi **çapraz korelasyonla** kestirir.
 *
 * Yöntem: iki eğri de ilk 3 örnekten taban-çıkarılıp negatifler sıfırlanır ve
 * L2-normalize edilir (genlik farkı eşleşmeyi bozmasın). Tüm gecikmeler denenir
 * (`|lag| ≤ n−1`); en yüksek normalize korelasyonu veren kayma gecikmedir.
 * Bu, perfüzyon yazılımlarında standart "delay-shift cSVD" ön adımıdır: AIF
 * gecikmeli dokuyla hizalanmadığında kesilmiş SVD yanlı sonuç verir.
 *
 * Dönen değer **örnek** cinsindendir; saniyeye çevirmek çağıranın işidir.
 * Eğri çok kısaysa veya AIF düzse 0 (düzeltme yok) döner — uydurma yok.
 */
/** İki eğrinin taban-çıkarılmış, L2-normalize korelasyonu (verilen kaymada). */
function normalizedCorrelation(tData: readonly number[], aData: readonly number[], lag: number): number {
  const n = Math.min(tData.length, aData.length);
  if (n < 2) return 0;
  const bT = Math.min(...tData.slice(0, Math.min(3, n)));
  const bA = Math.min(...aData.slice(0, Math.min(3, n)));
  let dot = 0, nt = 0, na = 0;
  for (let i = 0; i < n; i++) {
    const tv = Math.max(0, tData[i] - bT);
    const j = i - lag;
    const av = j >= 0 && j < n ? Math.max(0, aData[j] - bA) : 0;
    dot += tv * av;
    nt += tv * tv;
    na += av * av;
  }
  return nt > 0 && na > 0 ? dot / Math.sqrt(nt * na) : 0;
}

/**
 * Kaydırmanın korelasyonu **ne kadar** iyileştirdiği (0–1). Gerçek gecikmede
 * büyük, eğri genişliğinden kaynaklanan sahte kaymada küçüktür; gecikme
 * düzeltmesinin devreye girip girmeyeceğine bu değer karar verir.
 */
export function correlationGain(tissue: Curve, aif: Curve, lag: number): number {
  return normalizedCorrelation(tissue.v, aif.v, lag) - normalizedCorrelation(tissue.v, aif.v, 0);
}

/**
 * Gecikme düzeltmesi için en küçük korelasyon kazancı — **tek başına yeterli
 * değil**: dağılma kapısı (`MAX_WIDTH_RATIO_FOR_DELAY`) ve BAT penceresi de
 * sağlanmalı. Aynı şekilli eğrilerde gerçek gecikme 2/4/6 sn'de kazanç
 * 0,19/0,58/0,86; kaydırmanın kendisi düzeltmeyi bozabildiği için eşik düşük
 * tutulur (0,06) ve asıl koruma genişlik kapısıdır. Ampirik, veriye bağlı.
 */
export const DELAY_MIN_GAIN = 0.06;

/**
 * Eğrinin yarı yükseklik genişliği (örnek). Dağılma (dispersiyon) göstergesi:
 * doku eğrisi AIF'ten çok daha genişse, gecikme ile genişleme birbirine
 * karışır ve kaydırma kestirimi güvenilmez olur.
 */
export function curveWidth(curve: Curve): number {
  const n = Math.min(curve.t.length, curve.v.length);
  if (n < 3) return 0;
  let peak = -Infinity;
  for (let i = 0; i < n; i++) if (curve.v[i] > peak) peak = curve.v[i];
  const base = Math.min(...curve.v.slice(0, Math.min(3, n)));
  if (!(peak > base)) return 0;
  const half = base + 0.5 * (peak - base);
  let count = 0;
  for (let i = 0; i < n; i++) if (curve.v[i] >= half) count++;
  return count;
}

/**
 * Gecikme düzeltmesinin uygulanabileceği en büyük genişlik oranı
 * (doku / AIF). Üstünde kestirim dağılmaya karışır; düzeltme **yapılmaz** ve
 * sonuç rölatif kalır (sessizce yanlış kaydırma yapmaktansa düzeltmemek).
 */
export const MAX_WIDTH_RATIO_FOR_DELAY = 1.25;

export function estimateDelaySamples(tissue: Curve, aif: Curve, search?: { min: number; max: number }): number {
  const n = Math.max(0, Math.min(tissue.v.length, aif.v.length));
  if (n < 4) return 0;
  const lo = Math.max(-(n - 1), search ? search.min : -(n - 1));
  const hi = Math.min(n - 1, search ? search.max : n - 1);
  const base = (v: number[]) => Math.min(...v.slice(0, Math.min(3, n)));
  const bT = base(tissue.v), bA = base(aif.v);
  const c = tissue.v.slice(0, n).map((x) => Math.max(0, x - bT));
  const a = aif.v.slice(0, n).map((x) => Math.max(0, x - bA));
  const nc = Math.hypot(...c), na = Math.hypot(...a);
  if (!(nc > EPS) || !(na > EPS)) return 0; // düz eğri: kestirim yok
  const cn = c.map((x) => x / nc), an = a.map((x) => x / na);
  let bestLag = 0, best = -Infinity;
  for (let lag = lo; lag <= hi; lag++) {
    let dot = 0;
    for (let i = 0; i < n; i++) {
      const j = i - lag;
      if (j >= 0 && j < n) dot += cn[i] * an[j];
    }
    // Eşitlikte küçük |lag| tercih edilir (belirsizliği azaltır).
    if (dot > best + EPS) { best = dot; bestLag = lag; }
  }
  return bestLag;
}

/**
 * Doku eğrisini `lag` örnek **erken** kaydırır (gecikmeyi kapatmak için).
 * Kaydırma sonrası örnek sayısı `n − |lag|` olur; zaman ekseni korunur.
 */
export function shiftCurve(curve: Curve, lag: number): Curve {
  const n = Math.min(curve.t.length, curve.v.length);
  if (!lag) return { t: curve.t.slice(0, n), v: curve.v.slice(0, n) };
  const v: number[] = [], t: number[] = [];
  for (let i = 0; i < n; i++) {
    const j = i + lag;
    if (j >= 0 && j < n) { v.push(curve.v[j]); t.push(curve.t[i]); }
  }
  return { t, v };
}

/**
 * SVD (kesilmiş) dekonvolüsyon: c = dt · A · h, A Toeplitz (AIF).
 * h = V Λ⁻¹ Vᵀ (dt·Aᵀc), λ < trunc·λmax olan bileşenler atılır.
 */
export function deconvolve(tissue: Curve, aif: Curve, opts: DeconvOptions = {}): DeconvResult {
  const trunc = Math.min(0.9, Math.max(0, opts.truncation ?? 0));
  const n = Math.min(tissue.t.length, tissue.v.length, aif.v.length);
  const dt = n > 1 ? (tissue.t[n - 1] - tissue.t[0]) / (n - 1) : 1;
  const caveat = "Rölatif perfüzyon değerleri (cSVD dekonvolüsyonu). Mutlak mL/100 g/dk için dansite kalibrasyonu ve venöz çıkış ölçümü gerekir; klinik karar aracı değildir.";

  if (n < 3 || !(dt > 0)) {
    return { dt: dt > 0 ? dt : 1, h: new Array(Math.max(0, n)).fill(0), residue: [], cbf: 0, cbv: 0, mttSec: 0, tmaxSec: 0, truncated: "0/0", caveat, delaySec: 0 };
  }

  // ── Gecikme düzeltmesi: kestir → doku eğrisini erken kaydır → yeniden çöz ──
  // (Kesilmiş SVD gecikmeye karşı yanlıdır; kaydırma sonrası eğri AIF ile hizalıdır.)
  const delayCorr = opts.delayCorrection !== false;
  let delaySamples = 0, delaySec = 0, work = tissue;
  if (delayCorr) {
    // Arama penceresi: BAT farkı ± 2 örnek. Serbest arama, yavaş doku
    // eğrilerinde (büyük MTT) genişliği gecikmeyle karıştırıp aşırı kaydırıyor
    // (ölçüldü: gerçek 8 → korelasyon 13, MTT 12,5 → 1,4). BAT gecikmenin
    // fiziksel tanımıdır; pencere kestirimi ona bağlar.
    const batIdx = (c: Curve) => {
      const m = Math.min(c.t.length, c.v.length);
      if (m < 3) return 0;
      const b = Math.min(...c.v.slice(0, 3));
      let peak = -Infinity;
      for (let i = 0; i < m; i++) if (c.v[i] > peak) peak = c.v[i];
      const thr = b + 0.1 * (peak - b);
      for (let i = 0; i < m; i++) if (c.v[i] >= thr) return i;
      return 0;
    };
    const batGap = Math.max(0, batIdx(tissue) - batIdx(aif));
    const lag = estimateDelaySamples(tissue, aif, { min: Math.max(0, batGap - 2), max: batGap + 2 });
    // Yalnız **anlamlı** gecikmede kaydır. Çapraz korelasyon, doku eğrisi AIF'ten
    // daha yavaş yükseldiğinde (normal MTT farkı) 1–4 örneklik sahte kayma
    // bulur; körü körüne kaydırmak doğru MTT'yi bozar (ölçüldü: MTT 4,5 → 1,5).
    // Eşik: **korelasyon kazancı**. Yalnız kaydırmanın eşleşmeyi gerçekten
    // iyileştirdiği durumda düzelt. Kesilmiş eğrilerde en iyi kayma, eğri
    // genişliğinden dolayı kayar (sahte gecikme) — kaydırma kazancı küçük
    // kalır. Ölçüldü (sentetik, gecikme 0): MTT 4–12 için kazanç 0,09–0,18;
    // **gerçek** gecikme 2/4/8 sn'de 0,31/0,52/0,71. Eşik 0,25 arada oturur.
    // Dağılma kapısı: doku eğrisi AIF'ten belirgin genişse (MTT büyük) kaydırma
    // kestirimi genişlemeyle karışır. Ölçüldü: genişlik oranı 1,0 iken kaydırma
    // MTT'yi korur; 1,4–1,9 iken bozar (4,5→1,5). Bu yüzden düzeltme yalnız
    // **saf kayma** rejiminde uygulanır; aksi hâlde değerler rölatif kalır.
    const widthRatio = curveWidth(aif) > 0 ? curveWidth(tissue) / curveWidth(aif) : Infinity;
    const pureShift = widthRatio <= MAX_WIDTH_RATIO_FOR_DELAY;
    if (pureShift && lag >= 2 && lag <= Math.max(2, batGap) && correlationGain(tissue, aif, lag) >= DELAY_MIN_GAIN) {
      delaySamples = lag;
      delaySec = lag * dt;
      work = shiftCurve(tissue, lag);
      // Kaydırma en az 4 örnek bırakmalı; bırakmıyorsa düzeltme uygulanmaz.
      if (work.v.length < 4) { delaySamples = 0; delaySec = 0; work = tissue; }
    }
  }

  const sub = opts.subtractBaseline !== false;
  const onset = Math.min(n - 1, bolusOnset(aif));
  // Hizalanmış eğri kısalmış olabilir: matris boyutu onun uzunluğudur.
  const nr = Math.max(0, Math.min(work.v.length, work.t.length, aif.v.length, n));
  const bT = sub ? medianOf(work.v.slice(0, nr), Math.min(onset, nr)) : 0;
  const bA = sub ? medianOf(aif.v.slice(0, nr), Math.min(onset, nr)) : 0;
  const c = work.v.slice(0, nr).map((x) => Math.max(0, x - bT));
  const a = aif.v.slice(0, nr).map((x) => Math.max(0, x - bA));

  // Aᵀc (Toeplitz çarpımı) — A[i][j] = a[i-j], j ≤ i
  const atc = new Array(nr).fill(0);
  for (let i = 0; i < nr; i++) for (let j = 0; j <= i; j++) atc[j] += a[i - j] * c[i];
  const scale = dt;
  for (let j = 0; j < nr; j++) atc[j] *= scale;

  // AᵀA (simetrik) — (AᵀA)[j][k] = Σ_i a[i-j]a[i-k], i ≥ max(j,k)
  const ata: number[][] = Array.from({ length: nr }, () => new Array(nr).fill(0));
  for (let j = 0; j < nr; j++) {
    for (let k = j; k < nr; k++) {
      let s = 0;
      for (let i = k; i < nr; i++) s += a[i - j] * a[i - k];
      const val = s * scale * scale;
      ata[j][k] = val;
      ata[k][j] = val;
    }
  }

  const { values, vectors } = jacobiEigen(ata);
  const lmax = Math.max(...values.map((x) => Math.abs(x)), 0);
  const cut = lmax * trunc;
  const h = new Array(nr).fill(0);
  let kept = 0;
  for (let m = 0; m < nr; m++) {
    if (values[m] <= cut || values[m] <= EPS) continue; // küçük tekil değer → gürültü
    kept++;
    let proj = 0;
    for (let i = 0; i < nr; i++) proj += vectors[i][m] * atc[i];
    const coef = proj / values[m];
    for (let i = 0; i < nr; i++) h[i] += coef * vectors[i][m];
  }

  if (opts.clampNegative !== false) for (let i = 0; i < nr; i++) if (h[i] < 0) h[i] = 0;
  const cbf = Math.max(...h, 0);
  const cbv = h.reduce((s, x) => s + x, 0) * dt;
  const mttSec = cbf > EPS ? cbv / cbf : 0;

  // Kalıntı fonksiyonu ve Tmax
  const residue: number[] = new Array(nr).fill(0);
  if (cbv > EPS) {
    let acc = 0;
    for (let i = 0; i < nr; i++) {
      acc += h[i] * dt;
      residue[i] = Math.max(0, Math.min(1, 1 - acc / cbv));
    }
  }
  let tmaxSec = 0;
  const drop = residue.findIndex((x) => x < 0.9);
  // Hizalanmış çözümde süre AIF referansındadır; gecikme geri eklenir ki
  // düzeltme Tmax'ı yapay olarak sıfırlamasın.
  if (drop > 0) tmaxSec = work.t[drop] - work.t[0] + Math.max(0, delaySec);
  else if (delaySec > 0) tmaxSec = Math.max(0, delaySec);

  return { dt, h, residue, cbf, cbv, mttSec, tmaxSec, truncated: `${kept}/${nr}`, caveat, delaySec };
}

/**
 * Otomatik AIF seçimi (klinik yazılımların yaptığı basit eleme):
 *  - erken ve yüksek zirve,
 *  - yeterli genlik (gürültü değil),
 *  - makul genişlik (çok geniş eğri venöz/geç faz).
 */
export function selectAif(curves: Curve[]): number {
  let best = -1;
  let bestScore = -Infinity;
  for (let i = 0; i < curves.length; i++) {
    const c = curves[i];
    const n = Math.min(c.t.length, c.v.length);
    if (n < 5) continue;
    const b = medianOf(c.v.slice(0, n), Math.min(n, Math.max(1, bolusOnset(c))));
    let peak = -Infinity, iPeak = 0;
    for (let k = 0; k < n; k++) if (c.v[k] > peak) { peak = c.v[k]; iPeak = k; }
    const amp = peak - b;
    if (!(amp > 0)) continue;
    // Yarım yükseklik genişliği
    const half = b + amp / 2;
    let k1 = iPeak, k2 = iPeak;
    while (k1 > 0 && c.v[k1] > half) k1--;
    while (k2 < n - 1 && c.v[k2] > half) k2++;
    const width = (c.t[k2] - c.t[k1]) || 1e-6;
    const tPeak = c.t[iPeak] - c.t[0];
    // Skor: genlik ↑, erken zirve ↑, dar eğri ↑
    const score = (amp / 100) * (1 / (1 + tPeak / 10)) * (1 / (1 + width / 8));
    if (score > bestScore) { bestScore = score; best = i; }
  }
  return best;
}

export interface CtpThresholds {
  /** Core: rölatif CBF eşiği (normal dokuya göre) */
  coreCbf: number;
  /** Penumbra: Tmax eşiği (sn) */
  penumbraTmax: number;
}

export const CTP_THRESHOLDS: CtpThresholds = { coreCbf: 0.3, penumbraTmax: 6 };

export interface CtpSvdSummary {
  aifIndex: number;
  /** Orijinal indekslerle doku sonuçları */
  lesions: { index: number; cbf: number; cbv: number; mttSec: number; tmaxSec: number; delaySec?: number }[];
  /** Referans (normal) dokuya göre rölatif değerler */
  relative: { index: number; relCbf: number; relCbv: number }[];
  coreIndices: number[];
  penumbraIndices: number[];
  mismatchRatio: number | null;
  note: string;
}

/**
 * Çok bölgeli özet: AIF otomatik seçilir, her doku eğrisi dekonvolüsyona girer,
 * referans bölge (en yüksek CBF'li doku) normal kabul edilir; core/penumbra
 * eşikleri buna göre hesaplanır.
 */
export function ctpSvdSummary(curves: Curve[], ref?: { coreCbf?: number; penumbraTmax?: number }): CtpSvdSummary | null {
  if (curves.length < 2) return null;
  const aifIndex = selectAif(curves);
  if (aifIndex < 0) return null;
  const aif = curves[aifIndex];
  const lesions: CtpSvdSummary["lesions"] = [];
  curves.forEach((c, i) => {
    if (i === aifIndex) return;
    const d = deconvolve(c, aif);
    lesions.push({ index: i, cbf: d.cbf, cbv: d.cbv, mttSec: d.mttSec, tmaxSec: d.tmaxSec, delaySec: d.delaySec });
  });
  if (!lesions.length) return null;

  const refCbf = Math.max(...lesions.map((l) => l.cbf));
  const refCbv = Math.max(...lesions.map((l) => l.cbv));
  const coreCbf = ref?.coreCbf ?? CTP_THRESHOLDS.coreCbf;
  const penumbraTmax = ref?.penumbraTmax ?? CTP_THRESHOLDS.penumbraTmax;

  const relative = lesions.map((l) => ({
    index: l.index,
    relCbf: refCbf > 0 ? l.cbf / refCbf : 0,
    relCbv: refCbv > 0 ? l.cbv / refCbv : 0,
  }));
  const coreIndices = relative.filter((r) => r.relCbf < coreCbf).map((r) => r.index);
  const penumbraIndices = lesions.filter((l) => l.tmaxSec >= penumbraTmax && !coreIndices.includes(l.index)).map((l) => l.index);
  const mismatchRatio = coreIndices.length > 0 ? penumbraIndices.length / coreIndices.length : penumbraIndices.length > 0 ? null : 0;

  return {
    aifIndex,
    lesions,
    relative,
    coreIndices,
    penumbraIndices,
    mismatchRatio,
    note:
      `AIF otomatik seçildi (#${aifIndex + 1}). Core: röl. CBF < ${coreCbf} (${coreIndices.length} bölge); ` +
      `penumbra: Tmax ≥ ${penumbraTmax} sn (${penumbraIndices.length} bölge). Ölçümler rölatiftir, hekim doğrulaması gerekir.`,
  };
}

/**
 * Yapıştırılan eğrileri çözer. Biçim (satır başına bir bölge):
 *   `ad | t1,t2,t3 | v1,v2,v3`
 * Boş satırlar ve `#` ile başlayan yorumlar yok sayılır.
 */
export function parseCtpCurves(text: string): Curve[] {
  const out: Curve[] = [];
  for (const raw of (text ?? "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const parts = line.split("|").map((p) => p.trim());
    if (parts.length < 3) continue;
    const tn = parts[1].split(/[\s;,]+/).filter(Boolean).map(Number);
    const vn = parts[2].split(/[\s;,]+/).filter(Boolean).map(Number);
    if (tn.length < 3 || tn.length !== vn.length || tn.some((x) => !Number.isFinite(x)) || vn.some((x) => !Number.isFinite(x))) continue;
    out.push({ t: tn, v: vn });
  }
  return out;
}

export interface CtpRegion {
  label: string;
  curve: Curve;
  /** Bölgenin voksel sayısı (hacim için; verilmezse 0). */
  voxels: number;
}

/**
 * `parseCtpCurves`un etiketli/voksel sayılı sürümü:
 *   `ad | t1,t2,… | v1,v2,… | [voksel sayısı]`
 * Voksel sayısı verilmezse 0 (hacim hesaplanmaz). Etiket 40 karaktere kırpılır.
 */
export function parseCtpRegions(text: string): CtpRegion[] {
  const out: CtpRegion[] = [];
  for (const raw of (text ?? "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const parts = line.split("|").map((p) => p.trim());
    if (parts.length < 3) continue;
    const label = (parts[0] || `#${out.length + 1}`).slice(0, 40);
    const tn = parts[1].split(/[\s;,]+/).filter(Boolean).map(Number);
    const vn = parts[2].split(/[\s;,]+/).filter(Boolean).map(Number);
    if (tn.length < 3 || tn.length !== vn.length || tn.some((x) => !Number.isFinite(x)) || vn.some((x) => !Number.isFinite(x))) continue;
    // Zaman ekseni artan olmalı; aksi hâlde satır atlanır.
    let increasing = true;
    for (let i = 1; i < tn.length; i++) if (tn[i] <= tn[i - 1]) { increasing = false; break; }
    if (!increasing) continue;
    const rawVox = parts[3] ? Number(parts[3].replace(/[^0-9]/g, "")) : 0;
    out.push({ label, curve: { t: tn, v: vn }, voxels: Number.isFinite(rawVox) ? Math.max(0, Math.round(rawVox)) : 0 });
  }
  return out;
}

/** Paneli/raporu besleyen kısa metin. */
export function ctpSvdText(s: CtpSvdSummary): string {
  const fmt = (v: number, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : "-");
  const rel = new Map(s.relative.map((r) => [r.index, r]));
  const rows = s.lesions.map((l) => {
    const r = rel.get(l.index);
    const delay = l.delaySec && l.delaySec > 0 ? ` · gecikme ${fmt(l.delaySec)} sn (düzeltildi)` : "";
    return `#${l.index + 1}) rCBF ${fmt((r?.relCbf ?? 0) * 100, 0)}% · rCBV ${fmt((r?.relCbv ?? 0) * 100, 0)}% · MTT ${fmt(l.mttSec)} sn · Tmax ${fmt(l.tmaxSec)} sn${delay}`;
  });
  return [
    `CTP (cSVD): ${rows.join(" | ")}`,
    `Core adayı: ${s.coreIndices.length ? s.coreIndices.map((i) => `#${i + 1}`).join(", ") : "yok"} · Penumbra adayı: ${s.penumbraIndices.length ? s.penumbraIndices.map((i) => `#${i + 1}`).join(", ") : "yok"}`,
    "Ölçümler rölatiftir (dekonvolüsyon); tanı ve tedavi kararı hekim değerlendirmesine tabidir.",
  ].join("\n");
}
