/**
 * Model sahibi geri bildirim paketi (t-automation kalanı).
 *
 * Neden: hekim gerekçeleri artık sınıflı saklanıyor (r-review) ve AI panosu
 * uyuşmazlığı gösteriyor; ama model sahibine **teslim edilebilir tek artifact**
 * yoktu — pano yalnız ekranda listeliyordu. Bu modül, aynı kayıtlardan
 * deterministik, taşınabilir bir paket üretir: kategori bazlı uyuşmazlık,
 * gerekçe sınıfı sayımları (hekim seçimi / kural önerisi ayrımıyla), sınıf
 * başına sınırlı örnek gerekçeler ve kalibrasyon özeti.
 *
 * Dürüst çerçeve: paket **hekim uyumu** verisidir, klinik doğruluk değildir;
 * altın standart yoktur. Yeniden eğitim kararı ve süreci model sahibinindir —
 * bu paket modeli değiştirmez, yalnız geri bildirimi taşır. Hasta kimliği
 * taşımaz (gerekçe metni hekimin yazdığı serbest metindir; örnekler bu yüzden
 * sınıf başına sınırlıdır ve paket yalnız radyolog/yönetici tarafından
 * üretilir, üretimi denetime sayaçlarla yazılır).
 */
import type { CategoryDisagreement, ReasonDigestEntry } from "./aiDisagreement";
import type { CalibrationBin } from "./modelOps";
import { REASON_CLASS_LABEL, isReasonClass } from "./findingReview";
import type { ReasonClass } from "./types";

export const FEEDBACK_PACKAGE_KIND = "atikviewer.model-feedback-package";
export const FEEDBACK_PACKAGE_VERSION = 1;
/** Sınıf başına pakete giren örnek gerekçe üst sınırı. */
export const FEEDBACK_PACKAGE_EXAMPLES_PER_CLASS = 3;

export interface FeedbackPackageCalibrationRow {
  model: string;
  category: string;
  n: number;
  ece: number | null;
  bins: Array<{ lo: number; hi: number; n: number; meanPred: number | null; empirical: number | null }>;
}

export interface FeedbackPackageReasonExample {
  engine: string;
  category: string;
  label: string;
  status: "reddedildi" | "duzenlendi";
  reason: string;
  cls: ReasonClass;
  clsSource: "hekim" | "oneri";
}

export interface FeedbackPackageReasonClass {
  cls: ReasonClass;
  label: string;
  /** Hekimin kaydettiği seçim sayısı. */
  hekim: number;
  /** Kural önerisiyle sınıflanan (hekim seçmemiş) sayısı. */
  oneri: number;
  total: number;
}

export interface FeedbackPackage {
  kind: typeof FEEDBACK_PACKAGE_KIND;
  version: typeof FEEDBACK_PACKAGE_VERSION;
  generatedAt: string;
  scope: { org: string | null; studies: number; draftReports: number };
  totals: {
    decided: number;
    rejected: number;
    edited: number;
    disagreementRate: number | null;
    reasons: number;
    reasonsBySource: { hekim: number; oneri: number };
  };
  categories: CategoryDisagreement[];
  reasonClasses: FeedbackPackageReasonClass[];
  reasonExamples: FeedbackPackageReasonExample[];
  calibration: FeedbackPackageCalibrationRow[];
  notes: string[];
}

export interface FeedbackPackageInput {
  generatedAt: string;
  org?: string | null;
  studies: number;
  draftReports: number;
  categories: CategoryDisagreement[];
  /** Çözümlenmiş gerekçeler (cls/clsSource dolu; reasonDigest çıktısı). */
  reasons: ReasonDigestEntry[];
  calibration: Array<{ model: string; category: string; n: number; ece: number | null; bins: CalibrationBin[] }>;
}

export const FEEDBACK_PACKAGE_NOTES: string[] = [
  "Bu paket hekim kararlarına dayanır (hekim uyumu); klinik doğruluk/altın standart değildir.",
  "Gerekçe sınıfı kural tabanlıdır (anahtar sözcük); 'hekim' kaynağı hekimin kaydını, 'oneri' kural önerisini gösterir.",
  "Yeniden eğitim ve doğrulama protokolü model sahibinin sürecidir; paket modeli değiştirmez.",
  "Hasta kimliği içermez; örnek gerekçeler sınıf başına sınırlıdır.",
];

/** Deterministik paket kurucusu (saf; DB/HTTP yok). */
export function buildFeedbackPackage(input: FeedbackPackageInput): FeedbackPackage {
  const byClass = new Map<ReasonClass, FeedbackPackageReasonClass>();
  const examples: FeedbackPackageReasonExample[] = [];
  const examplesPerClass = new Map<ReasonClass, number>();
  let hekim = 0;
  let oneri = 0;
  for (const r of input.reasons) {
    const cls = isReasonClass(r.cls) ? r.cls : null;
    if (!cls) continue;
    const src = r.clsSource === "hekim" ? "hekim" : "oneri";
    if (src === "hekim") hekim++; else oneri++;
    const row = byClass.get(cls) ?? { cls, label: REASON_CLASS_LABEL[cls], hekim: 0, oneri: 0, total: 0 };
    row[src]++;
    row.total++;
    byClass.set(cls, row);
    const taken = examplesPerClass.get(cls) ?? 0;
    if (taken < FEEDBACK_PACKAGE_EXAMPLES_PER_CLASS) {
      examplesPerClass.set(cls, taken + 1);
      examples.push({ engine: r.engine, category: r.category, label: r.label, status: r.status, reason: r.reason, cls, clsSource: src });
    }
  }
  const reasonClasses = [...byClass.values()].sort((a, b) => b.total - a.total || a.label.localeCompare(b.label, "tr"));
  let decided = 0, rejected = 0, edited = 0;
  for (const c of input.categories) { decided += c.decided; rejected += c.rejected; edited += c.edited; }
  return {
    kind: FEEDBACK_PACKAGE_KIND,
    version: FEEDBACK_PACKAGE_VERSION,
    generatedAt: input.generatedAt,
    scope: { org: input.org?.trim() ? input.org.trim() : null, studies: input.studies, draftReports: input.draftReports },
    totals: {
      decided, rejected, edited,
      disagreementRate: decided > 0 ? (rejected + edited) / decided : null,
      reasons: hekim + oneri,
      reasonsBySource: { hekim, oneri },
    },
    categories: input.categories,
    reasonClasses,
    reasonExamples: examples,
    calibration: input.calibration.map((c) => ({
      model: c.model, category: c.category, n: c.n, ece: c.ece,
      bins: c.bins.map((b) => ({ lo: b.binLo, hi: b.binHi, n: b.n, meanPred: b.meanPred, empirical: b.empirical })),
    })),
    notes: [...FEEDBACK_PACKAGE_NOTES],
  };
}

const pct = (v: number | null) => (v === null ? "—" : `%${Math.round(v * 100)}`);

/** Paketin insan-okunur özeti (mesaj/talep metnine yapıştırmak için). */
export function feedbackPackageText(pkg: FeedbackPackage): string {
  const lines: string[] = [
    `Model sahibi geri bildirim paketi — ${pkg.generatedAt}`,
    `Kapsam: ${pkg.scope.org ? `kurum ${pkg.scope.org}` : "kurum yok"} · ${pkg.scope.studies} çalışma (son rapor) · ${pkg.scope.draftReports} taslak rapor`,
    `Karar: ${pkg.totals.decided} (ret ${pkg.totals.rejected} · düzenleme ${pkg.totals.edited}) · uyuşmazlık ${pct(pkg.totals.disagreementRate)}`,
    `Gerekçeli: ${pkg.totals.reasons} (hekim seçimi ${pkg.totals.reasonsBySource.hekim} · kural önerisi ${pkg.totals.reasonsBySource.oneri})`,
    "",
    "Kategori bazlı uyuşmazlık:",
  ];
  if (pkg.categories.length === 0) lines.push("  (karar verilmiş bulgu yok)");
  for (const c of pkg.categories) {
    lines.push(`  ${c.engine} · ${c.category}: ${c.decided} karar, uyuşmazlık ${pct(c.disagreementRate)}`);
  }
  lines.push("", "Gerekçe sınıfları (hekim/öneri):");
  if (pkg.reasonClasses.length === 0) lines.push("  (kayıtlı gerekçe yok)");
  for (const r of pkg.reasonClasses) lines.push(`  ${r.label}: ${r.total} (hekim ${r.hekim} · öneri ${r.oneri})`);
  if (pkg.calibration.length > 0) {
    lines.push("", "Kalibrasyon (ECE):");
    for (const c of pkg.calibration) lines.push(`  ${c.model} · ${c.category}: n=${c.n}, ECE=${c.ece === null ? "—" : c.ece.toFixed(3)}`);
  }
  lines.push("", ...pkg.notes.map((n) => `Not: ${n}`));
  return lines.join("\n");
}
