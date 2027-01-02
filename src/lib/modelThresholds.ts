/**
 * t-validation — sürüm bazlı **performans eşiği izleme** (saf çekirdek).
 *
 * Neden gerekli: değerlendirme (`/api/ai/evaluate`) tek seferlik bir rapor üretir
 * ve en iyi hâliyle kayıt defteri kartına `[EVAL …]` satırı yazar. Bu, "bu sürüm
 * zamanla bozuldu mu?" sorusunu yanıtlamaz: geçmiş yok, eşik yok, uyarı yok.
 * Kurum onaylı bir sürümün performansı düştüğünde kimse fark etmez.
 *
 * Bu modül **kararı** verir (saf, DB'siz, test edilebilir):
 *  1. Her değerlendirme geçmişe yazılır (yürütücü: `server/modelEvalRepo.ts`).
 *  2. Bir sürümün eşiği (`AUC`, `duyarlılık@0.5`, `ECE`) altına düştüğünde
 *     durum `altinda` olur — **kurum eşiği** ya da yoksa hedef değer kullanılır.
 *  3. Aynı modelin **önceki sürümüne** göre fark raporlanır (regresyon uyarısı).
 *
 * Tasarım kararları:
 *  - **Varsayılan eşik yok:** kurum eşik tanımlamadıysa yalnız *karşılaştırma*
 *    yapılır (`esik-yok`), "geçti/kaldı" denmez. Uydurma eşik klinik iddia olur.
 *  - **Küçük örneklem:** `n < minN` ise durum `belirsiz`; eşik altında olsa bile
 *    `uyari` üretilmez (gürültüyle alarm çalmak alarmı değersizleştirir).
 *  - **Eksik metrik:** `null` metrik "0" sayılmaz; karşılaştırmaya girmez.
 *  - **Tek yön:** AUC/duyarlılık için "yüksek iyi", ECE ve Brier için "düşük iyi";
 *    yön karışırsa regresyon işareti ters dönerdi.
 */

export type MetricKey = "auc" | "sensitivity" | "specificity" | "ece" | "brier";
export type Direction = "yuksek-iyi" | "dusuk-iyi";

export const METRIC_META: Record<MetricKey, { label: string; direction: Direction; unit: string }> = {
  auc: { label: "ROC-AUC", direction: "yuksek-iyi", unit: "" },
  sensitivity: { label: "Duyarlılık @0.5", direction: "yuksek-iyi", unit: "%" },
  specificity: { label: "Özgüllük @0.5", direction: "yuksek-iyi", unit: "%" },
  ece: { label: "Kalibrasyon hatası (ECE)", direction: "dusuk-iyi", unit: "" },
  brier: { label: "Brier skoru", direction: "dusuk-iyi", unit: "" },
};

/** Kayıtlı tek değerlendirme (kayıt defteri sürümü + metrikler). */
/**
 * Değerlendirme geçmişine gömülü **tabaka dökümü** (a-modelops standardizasyon).
 * Her kayıt yalnız değerlendirmede kullanılan çağıran-etiketli grupları taşır
 * (PHI değildir; grup anahtarları değerlendiren kurumun etiketleridir) ve
 * standardizasyon yalnız `reliable` tabakaları kullanır.
 */
export interface EvalStratum {
  key: string;
  n: number;
  positives: number;
  negatives: number;
  /** @0,5 duyarlılık (pozitif yoksa null). */
  sensitivity05: number | null;
  /** @0,5 özgüllük (negatif yoksa null). */
  specificity05: number | null;
  reliable: boolean;
}

export interface EvalRecord {
  modelName: string;
  modelVersion: string;
  /** Değerlendirme zamanı (ISO). */
  at: string;
  /** Örneklem büyüklüğü. */
  n: number;
  metrics: Partial<Record<MetricKey, number | null>>;
  /** Değerlendirmeyi yapan (görünen ad). */
  by: string;
  /** Tabaka dökümü (eski kayıtlarda yok → alan yok). */
  strata?: EvalStratum[];
}

/** Kurumun sürüm için tanımladığı eşikler (yoksa `null` = tanımsız). */
export type Thresholds = Partial<Record<MetricKey, number>>;

export type MetricStatus =
  /** Eşik tanımlı ve metrik eşiğin iyi tarafında. */
  | "gecerli"
  /** Eşik tanımlı ve metrik eşiğin kötü tarafında. */
  | "altinda"
  /** Eşik tanımlı değil — yalnız değer raporlanır, hüküm verilmez. */
  | "esik-yok"
  /** Metrik hesaplanamadı (tek sınıf, boş örneklem). */
  | "hesaplanamadi"
  /** Örneklem eşik denetimi için çok küçük. */
  | "belirsiz";

export interface MetricAssessment {
  key: MetricKey;
  label: string;
  value: number | null;
  threshold: number | null;
  direction: Direction;
  /** Eşiğe olan fark (iyi taraf pozitif). Eşik yoksa `null`. */
  margin: number | null;
  status: MetricStatus;
}

export interface VersionAssessment {
  modelName: string;
  modelVersion: string;
  latestAt: string;
  n: number;
  overall: "gecerli" | "altinda" | "esik-yok" | "belirsiz";
  metrics: MetricAssessment[];
  /** Aynı modelin bir önceki sürümüne göre değişim (varsa). */
  previous: { version: string; at: string; deltas: Partial<Record<MetricKey, number>> } | null;
  /** İnsan diliyle uyarılar (boş dizi = uyarı yok). */
  warnings: string[];
  note: string;
}

/** Örneklem bu sayının altındaysa eşik hükmü verilmez (gürültü). */
export const MIN_N_FOR_THRESHOLD = 30;

function isNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

/** İyi taraftaki fark: yuksek-iyi ise value-threshold, dusuk-iyi ise threshold-value. */
export function marginOf(key: MetricKey, value: number, threshold: number): number {
  const dir = METRIC_META[key].direction;
  return dir === "yuksek-iyi" ? value - threshold : threshold - value;
}

/** Tek metriği değerlendirir. */
export function assessMetric(
  key: MetricKey,
  value: number | null | undefined,
  threshold: number | null | undefined,
  n: number,
): MetricAssessment {
  const meta = METRIC_META[key];
  const v = isNum(value) ? value : null;
  const t = isNum(threshold) ? threshold : null;
  const base = { key, label: meta.label, value: v, threshold: t, direction: meta.direction };
  if (v === null) return { ...base, margin: null, status: "hesaplanamadi" };
  if (t === null) return { ...base, margin: null, status: "esik-yok" };
  const margin = marginOf(key, v, t);
  if (n < MIN_N_FOR_THRESHOLD) return { ...base, margin, status: "belirsiz" };
  return { ...base, margin, status: margin >= 0 ? "gecerli" : "altinda" };
}

/**
 * Bir sürümün **son** değerlendirmesini eşiklere göre değerlendirir.
 * `history` aynı modelin tüm kayıtları (sıra önemsiz; zaman damgasına göre
 * sıralanır). Son kayıt seçilir çünkü kart "şu anki" durumu göstermelidir.
 */
export function assessVersion(
  history: EvalRecord[],
  thresholds: Thresholds | null | undefined,
  prevHistory?: EvalRecord[],
): VersionAssessment {
  const own = [...history].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const latest = own[own.length - 1];
  if (!latest) {
    return {
      modelName: "", modelVersion: "", latestAt: "", n: 0, overall: "belirsiz",
      metrics: [], previous: null, warnings: [], note: "Bu sürüm için değerlendirme kaydı yok.",
    };
  }
  const keys = (Object.keys(METRIC_META) as MetricKey[]).filter((k) => k in (latest.metrics ?? {}));
  const metrics = keys.map((k) => assessMetric(k, latest.metrics[k], thresholds?.[k] ?? null, latest.n));

  const warnings: string[] = [];
  const below = metrics.filter((m) => m.status === "altinda");
  if (below.length) {
    warnings.push(
      `${below.length} metrik eşiğin altında: ${below.map((m) => `${m.label} ${fmt(m.value)} < ${fmt(m.threshold)}`).join(", ")}.`,
    );
  }
  if (latest.n < MIN_N_FOR_THRESHOLD) {
    warnings.push(`Örneklem küçük (n=${latest.n} < ${MIN_N_FOR_THRESHOLD}) — eşik hükmü verilmedi.`);
  }

  // Önceki sürüme göre değişim: en yeni kaydı olan, bu sürümden farklı ilk sürüm.
  let previous: VersionAssessment["previous"] = null;
  if (prevHistory?.length) {
    const other = [...prevHistory]
      .filter((r) => r.modelVersion !== latest.modelVersion && Date.parse(r.at) < Date.parse(latest.at))
      .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
    if (other) {
      const deltas: Partial<Record<MetricKey, number>> = {};
      for (const k of keys) {
        const a = other.metrics[k];
        const b = latest.metrics[k];
        if (isNum(a) && isNum(b)) deltas[k] = b - a;
      }
      previous = { version: other.modelVersion, at: other.at, deltas };
      const regressions = (Object.entries(deltas) as [MetricKey, number][])
        .filter(([k, d]) => (METRIC_META[k].direction === "yuksek-iyi" ? d < 0 : d > 0))
        .filter(([k, d]) => Math.abs(d) >= REGRESSION_EPS[k]);
      if (regressions.length) {
        warnings.push(
          `Önceki sürüme (${other.modelVersion}) göre kötüleşme: ${regressions
            .map(([k, d]) => `${METRIC_META[k].label} ${d > 0 ? "+" : ""}${d.toFixed(3)}`)
            .join(", ")}.`,
        );
      }
    }
  }

  const overall: VersionAssessment["overall"] =
    below.length > 0 ? "altinda"
    : latest.n < MIN_N_FOR_THRESHOLD ? "belirsiz"
    : metrics.some((m) => m.status === "gecerli") ? "gecerli"
    : "esik-yok";

  return {
    modelName: latest.modelName,
    modelVersion: latest.modelVersion,
    latestAt: latest.at,
    n: latest.n,
    overall,
    metrics,
    previous,
    warnings,
    note:
      overall === "esik-yok"
        ? "Kurum eşiği tanımlı değil — yalnız değerler ve sürüm farkı raporlanır; «geçti» denmez."
        : "Eşik karşılaştırması kayıtlı değerlendirmeler üzerinden yapılır; dış doğrulama değildir.",
  };
}

/** Regresyon uyarısı için anlamlı fark (metrik başına). */
export const REGRESSION_EPS: Record<MetricKey, number> = {
  auc: 0.03, sensitivity: 5, specificity: 5, ece: 0.03, brier: 0.03,
};

function fmt(v: number | null | undefined): string {
  if (!isNum(v)) return "—";
  return Math.abs(v) >= 1 && v <= 100 && !Number.isInteger(v) ? v.toFixed(1) : v.toFixed(3);
}

/**
 * Bir modelin tüm sürümlerini tek tabloda özetler (panel: sürüm bazlı izleme).
 * Sürümler en yeni değerlendirme zamanına göre azalan sırada döner.
 */
export function assessModel(
  records: EvalRecord[],
  thresholdsByVersion: Record<string, Thresholds> = {},
): VersionAssessment[] {
  const byVersion = new Map<string, EvalRecord[]>();
  for (const r of records) {
    const list = byVersion.get(r.modelVersion) ?? [];
    list.push(r);
    byVersion.set(r.modelVersion, list);
  }
  const out: VersionAssessment[] = [];
  for (const [version, list] of byVersion) {
    const others = records.filter((r) => r.modelVersion !== version);
    out.push(assessVersion(list, thresholdsByVersion[version] ?? null, others));
  }
  return out.sort((a, b) => Date.parse(b.latestAt) - Date.parse(a.latestAt));
}

export interface SubgroupAssessmentInput {
  group: string;
  n: number;
  reliable: boolean;
  auc: number | null;
  brier: number | null;
  ece: number | null;
  at05: { sensitivity: number | null; specificity: number | null };
}

export interface SubgroupAssessment {
  group: string;
  n: number;
  reliable: boolean;
  /** Hangi eşik kümesi uygulandı: gruba özel, genel (sürüm) ya da hiçbiri. */
  source: "group" | "global" | "none";
  verdict: "gecerli" | "altinda" | "belirsiz" | "esik-yok";
  /** Eşik uygulanmadıysa null (uydurma hüküm yok). */
  metrics: MetricAssessment[] | null;
}

const nonEmpty = (t: Thresholds | null | undefined): t is Thresholds =>
  !!t && Object.keys(t).length > 0;

/**
 * Alt grup metriklerini eşik politikasına göre değerlendirir (h-model-eval).
 *
 * Politika sırası: gruba özel eşik → genel eşik → eşiksiz. Küçük/tek-sınıf
 * gruplarda `assessMetric` zaten "belirsiz" döner; güvenilir olmayan grup
 * "geçti" alamaz. Bu, çoklu karşılaştırma düzeltmesi değildir — grup
 * sayısıyla birlikte okunur; dış doğrulama kanıtı üretmez.
 */
export function assessSubgroups(
  groups: readonly SubgroupAssessmentInput[],
  globalThresholds: Thresholds | null | undefined,
  subgroupThresholds?: Record<string, Thresholds>,
): SubgroupAssessment[] {
  return groups.map((g) => {
    const own = subgroupThresholds?.[g.group];
    const source: SubgroupAssessment["source"] = nonEmpty(own) ? "group" : nonEmpty(globalThresholds) ? "global" : "none";
    if (source === "none") {
      return { group: g.group, n: g.n, reliable: g.reliable, source, verdict: "esik-yok", metrics: null };
    }
    const t = (source === "group" ? own : globalThresholds) as Thresholds;
    const values: [MetricKey, number | null][] = [
      ["auc", g.auc],
      ["sensitivity", g.at05.sensitivity],
      ["specificity", g.at05.specificity],
      ["ece", g.ece],
      ["brier", g.brier],
    ];
    const metrics = values.map(([k, v]) => assessMetric(k, v, t[k] ?? null, g.n));
    const verdict: SubgroupAssessment["verdict"] =
      !g.reliable || g.n < MIN_N_FOR_THRESHOLD ? "belirsiz"
      : metrics.some((m) => m.status === "altinda") ? "altinda"
      : metrics.some((m) => m.status === "gecerli") ? "gecerli"
      : "esik-yok";
    return { group: g.group, n: g.n, reliable: g.reliable, source, verdict, metrics };
  });
}

/** Grup başına en çok eşik kümesi (girdi şişmesi yok). */
export const SUBGROUP_THRESHOLDS_MAX_GROUPS = 50;
/** Grup adı üst sınırı (değerlendirme grup etiketiyle aynı mertebe). */
export const SUBGROUP_NAME_MAX = 80;

/** `subgroupThresholds` gövdesini doğrular (her grup için `parseThresholds`). */
export function parseSubgroupThresholds(
  input: unknown,
): { ok: true; value: Record<string, Thresholds> } | { ok: false; error: string } {
  if (input === null || input === undefined) return { ok: true, value: {} };
  if (typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "subgroupThresholds nesne olmalı (ör. { \"cihaz-A\": { \"auc\": 0.8 } })." };
  }
  const entries = Object.entries(input as Record<string, unknown>);
  if (entries.length > SUBGROUP_THRESHOLDS_MAX_GROUPS) {
    return { ok: false, error: `subgroupThresholds en çok ${SUBGROUP_THRESHOLDS_MAX_GROUPS} grup içerebilir (${entries.length} geldi).` };
  }
  const out: Record<string, Thresholds> = {};
  for (const [rawKey, rawVal] of entries) {
    const group = rawKey.trim();
    if (!group || group.length > SUBGROUP_NAME_MAX) {
      return { ok: false, error: `subgroupThresholds grup adı boş ya da ${SUBGROUP_NAME_MAX} karakter üstünde olamaz.` };
    }
    const parsed = parseThresholds(rawVal);
    if (!parsed.ok) return { ok: false, error: `«${group}»: ${parsed.error}` };
    out[group] = parsed.thresholds;
  }
  return { ok: true, value: out };
}

/** Değerlendirme kaydını doğrular (ucun gövdesi için; kayıt defteri satırı değil). */
export function parseThresholds(input: unknown): { ok: true; thresholds: Thresholds } | { ok: false; error: string } {
  if (input === null || input === undefined) return { ok: true, thresholds: {} };
  if (typeof input !== "object" || Array.isArray(input)) return { ok: false, error: "Eşikler nesne olmalı (ör. { \"auc\": 0.85 })." };
  const out: Thresholds = {};
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    if (!(k in METRIC_META)) return { ok: false, error: `Bilinmeyen metrik: ${k}. Geçerli: ${Object.keys(METRIC_META).join(", ")}.` };
    if (typeof v !== "number" || !Number.isFinite(v)) return { ok: false, error: `${k} sayı olmalı.` };
    const key = k as MetricKey;
    const max = key === "sensitivity" || key === "specificity" ? 101 : 1.0001;
    const min = 0;
    if (v < min || v > max) return { ok: false, error: `${k} 0–${max} aralığında olmalı (duyarlılık/özgüllük yüzde).` };
    out[key] = v;
  }
  return { ok: true, thresholds: out };
}
