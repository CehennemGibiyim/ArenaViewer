/**
 * Vaka karışımı standardizasyonu — **hesaplayıcı** (a-modelops).
 *
 * Neden: iki model sürümünün ham metrikleri (duyarlılık, AUC…) vaka karışımı
 * farklıysa doğrudan karşılaştırılamaz. Sürüm 2 daha zor vakalarla sınandıysa
 * ham değeri düşer — model kötüleştiği için değil, karışım değiştiği için.
 * **Doğrudan standardizasyon** her sürümün tabaka değerlerini ortak bir
 * referans dağılımla ağırlıklandırır; böylece «aynı karışımda» karşılaştırma
 * yapılır.
 *
 * Kurallar (dürüst sınırlar):
 *  - Ağırlıklar ya **açık** verilir (toplamı 1 olmalı) ya **havuzlanmış**
 *    dağılımdan hesaplanır (geçerli sürümlerin tabaka n'leri). İkisi de
 *    yoksa standardizasyon yapılmaz — ham değerler yine de gösterilir.
 *  - Bir sürümde ağırlığı olan tabaka eksikse o sürümün standardize değeri
 *    **verilmez** (sessizce yeniden ağırlıklandırma yok); hangi tabakanın
 *    eksik olduğu yazılır.
 *  - Geçersiz tabaka girdisi (yinelenen anahtar, n ≤ 0, [0,1] dışı ya da
 *    sonlu olmayan değer) sürümü geçersiz sayar; havuzlanmış ağırlıklara
 *    da girmez.
 *  - Metrik ölçeği 0–1 oran/AUC varsayımıdır; bu aralığın dışındaki değer
 *    reddedilir (sessiz kırpma yok).
 *
 * Bu bir **hesaplayıcıdır**: girdi yapıştırılan tabaka dökümlerinden
 * standartlaştırılmış karşılaştırma üretir. Klinik/regülasyon kanıtı
 * değildir; eşik hükmü vermez ve değerlendirme geçmişine kendiliğinden
 * gömülmez. Kurum kalite dosyasına bağlama kurumda yapılır.
 */

export interface StandardStratumInput {
  /** Tabaka anahtarı (`modalite:CT`, `yaş:65+`, `zorluk:zor` …). */
  key: string;
  /** Tabaka örneklem büyüklüğü. */
  n: number;
  /** Tabaka metriği (0–1, örn. duyarlılık). */
  value: number;
}

export interface StandardVersionInput {
  version: string;
  strata: StandardStratumInput[];
}

export interface StandardVersionResult {
  version: string;
  /** Girdi doğrulamasından geçti mi (eksik tabaka bunu bozmaz). */
  valid: boolean;
  /** Doğrulama sorunları (Türkçe, tek tek). */
  problems: string[];
  /** Toplam örneklem (geçerliyse). */
  totalN: number;
  /** n-ağırlıklı ham metrik; geçersiz sürümde null. */
  crude: number | null;
  /** Referans ağırlıklarla standardize metrik; hesaplanamazsa null. */
  standardized: number | null;
  /** Ağırlığı olup bu sürümde değeri olmayan tabakalar. */
  missingStrata: string[];
  /** `standardized` null ise tek cümlelik neden. */
  reason: string | null;
}

export interface StandardizationReport {
  /** Kullanılan ağırlıklar (yoksa null). */
  weights: Record<string, number> | null;
  weightsHow: "acik" | "havuzlanmis" | "yok";
  results: StandardVersionResult[];
  /** İlk ve son standardize edilebilir sürüm arasındaki fark (son − ilk). */
  deltaStandardized: number | null;
  /** İlk ve son geçerli sürüm arasındaki ham fark (son − ilk). */
  deltaCrude: number | null;
  /** Tek paragraflık özet (sayılar + dürüst sınır). */
  summary: string;
}

const WEIGHT_SUM_TOL = 1e-6;
const KEY_MAX = 80;
const VERSION_MAX = 80;

const cleanKey = (v: unknown): string | null => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t.length >= 1 && t.length <= KEY_MAX ? t : null;
};

interface CheckedVersion {
  version: string;
  /** anahtar → {n, value} (yalnız geçerli sürümlerde dolu) */
  byKey: Map<string, { n: number; value: number }>;
  problems: string[];
}

function checkVersion(raw: unknown, seenLabels: Set<string>): CheckedVersion {
  const problems: string[] = [];
  const obj = (raw ?? {}) as { version?: unknown; strata?: unknown };
  const version = cleanKey(obj.version) ?? "";
  if (!version) problems.push("geçersiz sürüm etiketi");
  else if (seenLabels.has(version)) problems.push(`yinelenen sürüm etiketi: ${version}`);
  else seenLabels.add(version);

  const byKey = new Map<string, { n: number; value: number }>();
  const strata = Array.isArray(obj.strata) ? obj.strata : null;
  if (!strata || strata.length === 0) {
    problems.push("tabaka listesi boş ya da yok");
  } else {
    for (const s of strata) {
      const so = (s ?? {}) as { key?: unknown; n?: unknown; value?: unknown };
      const key = cleanKey(so.key);
      if (!key) { problems.push("geçersiz tabaka anahtarı"); continue; }
      if (byKey.has(key)) { problems.push(`yinelenen tabaka anahtarı: ${key}`); continue; }
      const n = typeof so.n === "number" ? so.n : NaN;
      const value = typeof so.value === "number" ? so.value : NaN;
      if (!Number.isFinite(n) || n <= 0) { problems.push(`${key}: geçersiz n (sonlu ve >0 olmalı)`); continue; }
      if (!Number.isFinite(value) || value < 0 || value > 1) { problems.push(`${key}: geçersiz değer (0–1 aralığında sonlu olmalı)`); continue; }
      byKey.set(key, { n, value });
    }
  }
  return { version, byKey, problems: [...new Set(problems)] };
}

/** Sürüm tabaka dökümlerini ortak ağırlıklarla karşılaştırır (saf hesap). */
export function standardizeVersions(
  versions: readonly StandardVersionInput[],
  opts: { weights?: Record<string, number> } = {},
): StandardizationReport {
  const seen = new Set<string>();
  const checked = (versions ?? []).map((v) => checkVersion(v, seen));
  const valid = checked.filter((c) => c.problems.length === 0 && c.version.length > 0);

  // ── Ağırlıklar ──
  let weights: Record<string, number> | null = null;
  let weightsHow: StandardizationReport["weightsHow"] = "yok";
  const weightProblems: string[] = [];

  if (opts.weights) {
    const w: Record<string, number> = {};
    let okW = true;
    for (const [rawKey, rawVal] of Object.entries(opts.weights)) {
      const key = cleanKey(rawKey);
      const val = typeof rawVal === "number" ? rawVal : NaN;
      if (!key || !Number.isFinite(val) || val < 0) { okW = false; weightProblems.push(`geçersiz ağırlık: ${rawKey}`); continue; }
      w[key] = val;
    }
    const sum = Object.values(w).reduce((a, b) => a + b, 0);
    if (okW && Math.abs(sum - 1) > WEIGHT_SUM_TOL) { okW = false; weightProblems.push(`ağırlık toplamı 1 olmalı (gelen: ${sum.toFixed(4)})`); }
    if (okW) {
      // Hiçbir geçerli sürümde geçmeyen ağırlık anahtarı sessizce yok sayılmaz.
      const present = new Set<string>();
      for (const c of valid) for (const k of c.byKey.keys()) present.add(k);
      for (const k of Object.keys(w)) if (!present.has(k)) { okW = false; weightProblems.push(`ağırlık tablosundaki tabaka hiçbir sürümde yok: ${k}`); }
    }
    if (okW) { weights = w; weightsHow = "acik"; }
  } else if (valid.length > 0) {
    const pooled = new Map<string, number>();
    let total = 0;
    for (const c of valid) for (const [k, s] of c.byKey) { pooled.set(k, (pooled.get(k) ?? 0) + s.n); total += s.n; }
    if (total > 0) {
      weights = {};
      for (const [k, n] of pooled) weights[k] = n / total;
      weightsHow = "havuzlanmis";
    }
  }

  // ── Sürüm sonuçları ──
  const results: StandardVersionResult[] = checked.map((c) => {
    const isValid = c.problems.length === 0 && c.version.length > 0;
    let totalN = 0;
    let crude: number | null = null;
    let standardized: number | null = null;
    const missingStrata: string[] = [];
    let reason: string | null = null;
    if (isValid) {
      let acc = 0;
      for (const s of c.byKey.values()) { acc += s.n * s.value; totalN += s.n; }
      crude = totalN > 0 ? acc / totalN : null;
      if (weights) {
        for (const k of Object.keys(weights)) if (!c.byKey.has(k)) missingStrata.push(k);
        if (missingStrata.length === 0) {
          standardized = 0;
          for (const [k, w] of Object.entries(weights)) standardized += w * (c.byKey.get(k)?.value ?? 0);
        } else {
          reason = `eksik tabaka(lar): ${missingStrata.join(", ")}`;
        }
      } else {
        reason = weightProblems.length > 0 ? weightProblems.join("; ") : "referans ağırlık hesaplanamadı";
      }
    } else {
      reason = c.problems.join("; ") || "geçersiz sürüm";
    }
    return { version: c.version || "(etiketsiz)", valid: isValid, problems: c.problems, totalN, crude, standardized, missingStrata, reason };
  });

  const stdReady = results.filter((r) => r.valid && r.standardized !== null);
  const crudeReady = results.filter((r) => r.valid && r.crude !== null);
  const deltaStandardized = stdReady.length >= 2
    ? (stdReady[stdReady.length - 1].standardized as number) - (stdReady[0].standardized as number)
    : null;
  const deltaCrude = crudeReady.length >= 2
    ? (crudeReady[crudeReady.length - 1].crude as number) - (crudeReady[0].crude as number)
    : null;

  const fmt = (x: number | null) => (x === null ? "—" : x.toFixed(3));
  const parts: string[] = [];
  if (checked.length === 0) parts.push("Karşılaştırılacak sürüm yok.");
  else if (weights === null) parts.push(weightProblems.length > 0 ? `Standardizasyon yapılmadı: ${weightProblems.join("; ")}.` : "Standardizasyon yapılmadı: referans ağırlık hesaplanamadı (geçerli sürüm yok).");
  else parts.push(`Ağırlıklar ${weightsHow === "acik" ? "açık verildi" : "geçerli sürümlerin havuzlanmış dağılımından hesaplandı"} (${Object.keys(weights).length} tabaka).`);
  if (stdReady.length >= 2) {
    parts.push(
      `Ham fark ${fmt(deltaCrude)} iken standardize fark ${fmt(deltaStandardized)} (${stdReady[0].version} → ${stdReady[stdReady.length - 1].version}); ` +
      `iki farkın işareti/büyüklüğü farklıysa ham karşılaştırma vaka karışımını yansıtır, performansı değil.`,
    );
  } else if (weights !== null) {
    parts.push("Standardize fark için en az iki sürümde eksiksiz tabaka dökümü gerekir.");
  }
  parts.push("Hesaplayıcıdır; klinik/regülasyon kanıtı değildir ve eşik hükmü vermez.");

  return { weights, weightsHow, results, deltaStandardized, deltaCrude, summary: parts.join(" ") };
}

/**
 * Yapıştırılan JSON'dan girdi ayrıştırır (panel girdisi).
 * Beklenen biçim: `{versions: [{version, strata: [{key, n, value}]}], weights?: {anahtar: agirlik}}`.
 * Biçim hataları Türkçe mesajla döner; sayısal doğrulama hesap çekirdeğindedir.
 */
export function parseStandardizationInput(
  text: string,
): { versions: StandardVersionInput[]; weights?: Record<string, number> } | { error: string } {
  let data: unknown;
  try { data = JSON.parse(text); } catch { return { error: "Geçersiz JSON." }; }
  const root = (data ?? {}) as { versions?: unknown; weights?: unknown };
  if (!Array.isArray(root.versions) || root.versions.length === 0) {
    return { error: "`versions` dizisi yok ya da boş. Örn. {\"versions\":[{\"version\":\"v1\",\"strata\":[{\"key\":\"zorluk:zor\",\"n\":100,\"value\":0.55}]}]}" };
  }
  const versions: StandardVersionInput[] = [];
  for (let i = 0; i < root.versions.length; i++) {
    const v = (root.versions[i] ?? {}) as { version?: unknown; strata?: unknown };
    if (typeof v.version !== "string" || !v.version.trim()) return { error: `versions[${i}]: sürüm etiketi yok.` };
    if (v.version.trim().length > VERSION_MAX) return { error: `versions[${i}]: sürüm etiketi çok uzun.` };
    if (!Array.isArray(v.strata) || v.strata.length === 0) return { error: `versions[${i}] (${v.version}): strata dizisi boş ya da yok.` };
    const strata: StandardStratumInput[] = [];
    for (let j = 0; j < v.strata.length; j++) {
      const s = (v.strata[j] ?? {}) as { key?: unknown; n?: unknown; value?: unknown };
      if (typeof s.key !== "string" || !s.key.trim()) return { error: `versions[${i}].strata[${j}]: key yok.` };
      if (typeof s.n !== "number" || typeof s.value !== "number") return { error: `versions[${i}].strata[${j}] (${s.key}): n ve value sayı olmalı.` };
      strata.push({ key: s.key.trim(), n: s.n, value: s.value });
    }
    versions.push({ version: v.version.trim(), strata });
  }
  let weights: Record<string, number> | undefined;
  if (root.weights !== undefined) {
    if (typeof root.weights !== "object" || root.weights === null || Array.isArray(root.weights)) {
      return { error: "`weights` nesne olmalı: {\"tabaka\": agirlik, …}." };
    }
    weights = {};
    for (const [k, val] of Object.entries(root.weights as Record<string, unknown>)) {
      if (typeof val !== "number") return { error: `weights.${k}: sayı olmalı.` };
      weights[k] = val;
    }
  }
  return weights ? { versions, weights } : { versions };
}

// ── Değerlendirme geçmişinden standardizasyon (a-modelops devamı) ──────────

/** Geçmiş kaydının tabaka dökümü girdisi (yalnız gerekli alanlar). */
export interface HistoryStratumInput {
  key: string;
  positives: number;
  negatives: number;
  sensitivity05: number | null;
  specificity05: number | null;
  reliable: boolean;
}

export interface HistoryVersionInput {
  version: string;
  strata: readonly HistoryStratumInput[];
}

/**
 * Değerlendirme geçmişindeki **sürüm başına son kayıtların** tabaka dökümlerini
 * duyarlılık (@0,5) ve özgüllük (@0,5) için havuzlanmış ağırlıklarla
 * standardize eder.
 *
 * Kurallar (hesaplayıcıyla aynı dürüstlük):
 *  - Yalnız `reliable` tabakalar girer; güvenilir olmayan tabaka yok sayılmaz —
 *    sürümde eksik kalır ve ağırlığı olan anahtar eksikse sürümün standardize
 *    değeri verilmez.
 *  - Duyarlılık ağırlıkları **pozitif** sayılarından, özgüllük **negatif**
 *    sayılarından kurulur (oranların paydaları bunlardır).
 *  - AUC standardize edilmez: AUC tabaka içi rank istatistiğidir, vaka
 *    ağırlığıyla doğrusal bileşim değildir — uydurma bileşim yapılmaz.
 */
export function standardizeHistoryByMetric(versions: readonly HistoryVersionInput[]): {
  sensitivity: StandardizationReport;
  specificity: StandardizationReport;
} {
  const build = (metric: "sensitivity05" | "specificity05", basis: "positives" | "negatives"): StandardizationReport =>
    standardizeVersions(
      versions.map((v) => ({
        version: v.version,
        strata: v.strata
          .filter((s) => s.reliable && s[metric] !== null)
          .map((s) => ({ key: s.key, n: s[basis], value: s[metric] as number })),
      })),
    );
  return {
    sensitivity: build("sensitivity05", "positives"),
    specificity: build("specificity05", "negatives"),
  };
}
