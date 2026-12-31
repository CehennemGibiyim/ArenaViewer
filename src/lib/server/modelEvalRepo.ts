/**
 * Model değerlendirme geçmişi — DB katmanı (t-validation).
 *
 * `ai_model_evals` tablosu `modelServingRepo` deseniyle çalışma anında
 * `CREATE TABLE IF NOT EXISTS` ile de hazırlanır; DDL yetkisi yoksa migration'ın
 * işidir ve kayıt sessizce yutulmaz — çağırana `yok` döner.
 *
 * DÜRÜST SINIR: bu tablo **değerlendirme raporlarının** geçmişidir (çağıranın
 * verdiği skor/etiket listesinden hesaplanmış). Çıkarımın kendisini doğrulamaz,
 * dış kohort değildir ve hasta kimliği taşımaz.
 */
import { and, desc, eq } from "drizzle-orm";
import { canRunDdl } from "./schemaDdl";
import type { EvalRecord, EvalStratum, MetricKey, Thresholds } from "@/lib/modelThresholds";

let tableReady = false;
let dbRef: typeof import("@/db")["db"] | null = null;
let schemaRef: typeof import("@/db/schema") | null = null;

async function db() {
  if (!dbRef) dbRef = (await import("@/db")).db;
  return dbRef;
}
async function schema() {
  if (!schemaRef) schemaRef = await import("@/db/schema");
  return schemaRef;
}

export async function ensureModelEvalsTable(): Promise<void> {
  if (tableReady) return;
  if (!(await canRunDdl())) {
    tableReady = true;
    return;
  }
  const { sql } = await import("drizzle-orm");
  const d = await db();
  await d.execute(sql.raw(`CREATE TABLE IF NOT EXISTS ai_model_evals (
    id serial PRIMARY KEY,
    model_name text NOT NULL,
    model_version text NOT NULL,
    n integer NOT NULL DEFAULT 0,
    metrics text NOT NULL DEFAULT '{}',
    strata text NOT NULL DEFAULT '',
    by_name text NOT NULL DEFAULT '',
    created_at timestamp NOT NULL DEFAULT now()
  )`));
  // Eski dağıtımlarda sütun sonradan eklenir; yoksa kayıt yazımı sessizce düşerdi.
  await d.execute(sql.raw(`ALTER TABLE ai_model_evals ADD COLUMN IF NOT EXISTS strata text NOT NULL DEFAULT ''`));
  await d.execute(sql.raw(`CREATE INDEX IF NOT EXISTS ai_model_evals_model_idx ON ai_model_evals (model_name, model_version, created_at)`));
  tableReady = true;
}

/** Metrikleri JSON'dan okur; bozuk kayıt **sessizce boş sayılmaz** ama patlamaz da. */
function parseMetrics(raw: string): Partial<Record<MetricKey, number | null>> {
  try {
    const o = JSON.parse(raw || "{}") as Record<string, unknown>;
    const out: Partial<Record<MetricKey, number | null>> = {};
    for (const k of ["auc", "sensitivity", "specificity", "ece", "brier"] as MetricKey[]) {
      const v = o[k];
      if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
      else if (v === null) out[k] = null;
    }
    return out;
  } catch {
    return {};
  }
}

/** Tabaka dökümü sınırları: kayıt boyutu ve çağıran etiketi şişmesin. */
export const EVAL_STRATA_MAX = 20;
export const EVAL_STRATA_KEY_MAX = 120;

const finiteOrNull = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;

const nonNegInt = (v: unknown): number =>
  typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;

/** Kaydedilecek dökümü sınırlar; bozuk öğe sessizce atlanır (sayılar uydurulmaz). */
function pickStrata(strata: readonly EvalStratum[] | undefined): EvalStratum[] {
  if (!strata?.length) return [];
  const out: EvalStratum[] = [];
  const seen = new Set<string>();
  for (const s of strata) {
    if (out.length >= EVAL_STRATA_MAX) break;
    const key = typeof s?.key === "string" ? s.key.trim().slice(0, EVAL_STRATA_KEY_MAX) : "";
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({
      key,
      n: nonNegInt(s.n),
      positives: nonNegInt(s.positives),
      negatives: nonNegInt(s.negatives),
      sensitivity05: finiteOrNull(s.sensitivity05),
      specificity05: finiteOrNull(s.specificity05),
      reliable: s.reliable === true,
    });
  }
  return out;
}

/** Saklı dökümü okur; bozuk kayıt boş sayılmaz ama patlamaz da (metriklerle aynı desen). */
function parseStrata(raw: string): EvalStratum[] {
  try {
    const o = JSON.parse(raw || "[]") as unknown;
    if (!Array.isArray(o)) return [];
    return pickStrata(o as EvalStratum[]);
  } catch {
    return [];
  }
}

export interface RecordEvalInput {
  modelName: string;
  modelVersion: string;
  n: number;
  metrics: Partial<Record<MetricKey, number | null>>;
  by: string;
  /** Alt grup (tabaka) dökümü; yoksa standardizasyon bu kaydı kullanamaz. */
  strata?: EvalStratum[];
}

/** Değerlendirmeyi geçmişe yazar. DB yoksa/DDL yoksa `yok` (sessiz başarı yok). */
export async function recordEval(input: RecordEvalInput): Promise<"yazildi" | "yok"> {
  try {
    await ensureModelEvalsTable();
    const s = await schema();
    const d = await db();
    await d.insert(s.aiModelEvals).values({
      modelName: input.modelName.slice(0, 80),
      modelVersion: input.modelVersion.slice(0, 40),
      n: Math.max(0, Math.floor(input.n)),
      metrics: JSON.stringify(pickMetrics(input.metrics)),
      strata: JSON.stringify(pickStrata(input.strata)),
      byName: input.by.slice(0, 80),
    });
    return "yazildi";
  } catch (e) {
    console.error("model değerlendirmesi yazılamadı:", e);
    return "yok";
  }
}

function pickMetrics(m: Partial<Record<MetricKey, number | null>>): Record<string, number | null> {
  const out: Record<string, number | null> = {};
  for (const k of ["auc", "sensitivity", "specificity", "ece", "brier"] as MetricKey[]) {
    if (k in m) out[k] = m[k] ?? null;
  }
  return out;
}

/**
 * Bir modelin tüm sürümlerinin değerlendirme geçmişi (en yeni `limit` kayıt).
 * DB yoksa **boş dizi değil** hata yüzeyi: `{ ok:false }` döner ki panel
 * "kayıt yok" ile "okunamadı"yı karıştırmasın.
 */
export async function loadEvalHistory(
  modelName: string,
  limit = 500,
): Promise<{ ok: true; records: EvalRecord[] } | { ok: false; error: string }> {
  try {
    await ensureModelEvalsTable();
    const s = await schema();
    const d = await db();
    const rows = await d
      .select()
      .from(s.aiModelEvals)
      .where(eq(s.aiModelEvals.modelName, modelName))
      .orderBy(desc(s.aiModelEvals.id))
      .limit(Math.max(1, Math.min(1000, limit)));
    return {
      ok: true,
      records: rows.map((r) => {
        const strata = parseStrata(r.strata);
        return {
          modelName: r.modelName,
          modelVersion: r.modelVersion,
          at: r.createdAt.toISOString(),
          n: r.n,
          metrics: parseMetrics(r.metrics),
          by: r.byName,
          ...(strata.length ? { strata } : {}),
        };
      }),
    };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "değerlendirme geçmişi okunamadı" };
  }
}

/** Tek sürümün son değerlendirmesi (kart/uyarı için). */
export async function latestEval(modelName: string, modelVersion: string): Promise<EvalRecord | null> {
  try {
    await ensureModelEvalsTable();
    const s = await schema();
    const d = await db();
    const rows = await d
      .select()
      .from(s.aiModelEvals)
      .where(and(eq(s.aiModelEvals.modelName, modelName), eq(s.aiModelEvals.modelVersion, modelVersion)))
      .orderBy(desc(s.aiModelEvals.id))
      .limit(1);
    const r = rows[0];
    if (!r) return null;
    const strata = parseStrata(r.strata);
    return {
      modelName: r.modelName, modelVersion: r.modelVersion, at: r.createdAt.toISOString(),
      n: r.n, metrics: parseMetrics(r.metrics), by: r.byName,
      ...(strata.length ? { strata } : {}),
    };
  } catch {
    return null;
  }
}

/**
 * Sürüm eşikleri: kayıt defteri notundaki `[ESIK …]` satırı değil, **ayrı ayar**
 * (`ai.thresholds.<model>.<version>`). Ayar okunamazsa eşik **tanımsız** sayılır
 * (uydurma eşikle "geçti" denmez).
 */
export async function loadThresholds(modelName: string, modelVersion: string): Promise<Thresholds | null> {
  try {
    const { getSetting } = await import("./settings");
    const raw = await getSetting(`ai.thresholds.${modelName}.${modelVersion}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: Thresholds = {};
    for (const k of ["auc", "sensitivity", "specificity", "ece", "brier"] as MetricKey[]) {
      const v = parsed[k];
      if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
    }
    return Object.keys(out).length ? out : null;
  } catch {
    return null;
  }
}
