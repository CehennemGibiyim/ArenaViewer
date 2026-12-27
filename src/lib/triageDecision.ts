/**
 * Bağımsız triyaj kararı kayıtları + eşik değişikliği geri dönük etki raporu (a-triage).
 *
 * İki birlik:
 * 1) **Triyaj kararı kaydı** — bir çalışmanın triyaj grubuna varıldığında,
 *    o anki eşikler, skor, grup ve neden metni birlikte **beklentilmek**
 *    (bağımsız kayıt). Eşikler değişse bile geçmiş kayıt değişmez: geçmiş
 *    oranlar yeniden etiketlenmez.
 * 2) **Eşik değişikliği geri dönük etki** — eğer eşikler bugün değişse,
 *    geçmiş çalışmaların ne kadarının grup değişeceğini **sadece rapor**
 *    eden bir hesap; kayıt güncellemedi, geçmiş oranlara dokunmaz.
 *
 * Dürüstlük sınırı: triyaj skoru doğrulanmamış bir model çıktısıdır;
 * bu kayıtlar **klinik önceliklendirme değildir**. Eşiği düşürmek «daha
 * çok kritik» üretir, daha doğru triyaj üretmez. Kuyruk ekranı bunu her
 * zaman yazar.
 */
import type { StudyRow } from "./types";
import {
  DEFAULT_TRIAGE_POLICY,
  parseTriagePolicy,
  triageGroupWithPolicy,
  type TriageGroup,
  type TriagePolicy,
} from "./triagePolicy";

export type { TriageGroup, TriagePolicy } from "./triagePolicy";

/** Triyaj karar kayıt defteri — tek bir çalışma içinbeklenen şablon. */
export interface TriageDecision {
  /** Çalışmanın kimliği (study id). */
  studyId: number;
  /** Çalışma UID (gösterim için). */
  studyUid: string;
  /** Hasta kimliği (gösterim için; denetimde sızmaz). */
  patientId: string;
  /** Model çıktısı skoru (0–1). */
  score: number;
  /** Analiz motoru adı. */
  engine: string;
  /** Karar anında kullanılan eşikler. */
  thresholds: TriagePolicy;
  /** Karar anında verilen grup. */
  group: TriageGroup;
  /** Neden metni (insani okunur — neden kaynaklı). */
  reason: string;
  /** Model sürümü (beklenense). */
  modelVersion: string;
  /** Kayıt zamanı (ISO). */
  recordedAt: string;
}

/** Triyaj grubunun insan okunur neden metni. */
export function triageDecisionReason(
  group: TriageGroup,
  score: number,
  policy: TriagePolicy
): string {
  switch (group) {
    case "kritik":
      return `Skor ${score.toFixed(2)} kritik eşiği (${policy.kritik}) üzerinde — kritik aday.`;
    case "yuksek":
      return `Skor ${score.toFixed(2)} yüksek eşiği (${policy.yuksek}) üzerinde, kritik eşiğinin altında — yüksek aday.`;
    case "diger":
      return `Skor ${score.toFixed(2)} yüksek eşiğinin (${policy.yuksek}) altında — diğer.`;
    case "analiz-yok":
      return "Triyaj skorunuz yok veya analiz motoru üretmedi — gruplandırılmadı.";
  }
}

/**
 * Bir çalışma için triyaj karar kaydı yapar.
 *
 * Eşikler politikadan gelir; politika verilmezse varsayılan kullanılır.
 * `now` varsayılan `new Date().toISOString()`dir (test için geçirilebilir).
 */
export function buildTriageDecision(
  s: Pick<StudyRow, "id" | "studyUid" | "patientId" | "triageLevel" | "triageScore" | "aiEngine">,
  policy: TriagePolicy = DEFAULT_TRIAGE_POLICY,
  opts: { modelVersion?: string; now?: string } = {}
): TriageDecision {
  const group = triageGroupWithPolicy(s, policy);
  return {
    studyId: s.id,
    studyUid: s.studyUid,
    patientId: s.patientId,
    score: s.triageScore,
    engine: s.aiEngine,
    thresholds: policy,
    group,
    reason: triageDecisionReason(group, s.triageScore, policy),
    modelVersion: opts.modelVersion ?? "",
    recordedAt: opts.now ?? new Date().toISOString(),
  };
}

/** Bir WorkingRow'dan triyaj karar kayıt listesini üretir (saf, DB yok). */
export function buildTriageDecisions(
  rows: Array<Pick<StudyRow, "id" | "studyUid" | "patientId" | "triageLevel" | "triageScore" | "aiEngine">>,
  policy: TriagePolicy = DEFAULT_TRIAGE_POLICY,
  opts: { modelVersion?: string; now?: string } = {}
): TriageDecision[] {
  return rows.map((r) => buildTriageDecision(r, policy, opts));
}

/** Eşik değişikliği geri dönük etki — **sadece rapor**, kayıt değişmez. */
export interface ThresholdImpactItem {
  studyId: number;
  studyUid: string;
  score: number;
  /** Eski eşikler altındaki grup. */
  oldGroup: TriageGroup;
  /** Yeni eşikler altındaki grup. */
  newGroup: TriageGroup;
  /** Grup değişti mi? */
  changed: boolean;
}

export interface ThresholdImpactReport {
  /** Eski eşikler. */
  oldPolicy: TriagePolicy;
  /** Yeni eşikler. */
  newPolicy: TriagePolicy;
  /** Her çalışma için karşılaştırma. */
  items: ThresholdImpactItem[];
  /** Toplam çalışma sayısı. */
  total: number;
  /** Grubu değişen çalışma sayısı. */
  changedCount: number;
  /** Grup değişikliği dağılımı (eski → yeni). */
  transitions: Array<{ from: TriageGroup; to: TriageGroup; count: number }>;
  /** Özet metin. */
  summary: string;
}

/**
 * Eşik değişikliğinin geçmiş çalışmalar üzerindeki etkisini **rapor eder**.
 *
 * Geçmiş oranlar **yeniden etiketlenmez**: bu bir raporlama aracıdır,
 * kayıt güncellemedi. `rows` içinde triyaj skorlu çalışmalar değerlendirilir;
 * analizi olmayanlar dışlanır (gürültü yaramaz).
 *
 * Politika geçersizse `parseTriagePolicy` hata döner — çağrıcı bunu
 * kullanıcıya göstermeli, sessizce varsayılana düşmemelı.
 */
export function computeThresholdImpact(
  rows: Array<Pick<StudyRow, "id" | "studyUid" | "triageScore" | "triageLevel" | "aiEngine">>,
  oldPolicy: TriagePolicy,
  newPolicy: TriagePolicy
): ThresholdImpactReport {
  const evaluable = rows.filter(
    (r) => r.triageLevel && r.aiEngine && r.aiEngine !== "no-model" && r.aiEngine !== "image-review" && Number.isFinite(r.triageScore)
  );
  const items: ThresholdImpactItem[] = [];
  const transitionMap = new Map<string, number>();
  for (const r of evaluable) {
    const oldGroup = triageGroupWithPolicy(r, oldPolicy);
    const newGroup = triageGroupWithPolicy(r, newPolicy);
    const changed = oldGroup !== newGroup;
    items.push({ studyId: r.id, studyUid: r.studyUid, score: r.triageScore, oldGroup, newGroup, changed });
    if (changed) {
      const key = `${oldGroup}->${newGroup}`;
      transitionMap.set(key, (transitionMap.get(key) ?? 0) + 1);
    }
  }
  const transitions = [...transitionMap.entries()]
    .map(([key, count]) => {
      const [from, to] = key.split("->");
      return { from: from as TriageGroup, to: to as TriageGroup, count };
    })
    .sort((a, b) => b.count - a.count);
  const changedCount = items.filter((i) => i.changed).length;
  const total = items.length;

  const parts: string[] = [];
  if (total === 0) {
    parts.push("Değerlendirilecek triyaj skorlu çalışma yok.");
  } else {
    parts.push(`${total} çalışma değerlendirildi; ${changedCount}'ın grup değişecek.`);
    if (changedCount > 0) {
      const t = transitions.map((t) => `${t.from} → ${t.to}: ${t.count}`).join(", ");
      parts.push(`Değişiklikler: ${t}`);
    } else {
      parts.push("Eşik değişikliği hiçbir çalışmanın grubunu değiştirmeyecek.");
    }
  }
  parts.push("Bu yalnızca bir rapordur; geçmiş oranlar yeniden etiketlenmez.");

  return {
    oldPolicy,
    newPolicy,
    items,
    total,
    changedCount,
    transitions,
    summary: parts.join(" "),
  };
}

/** Eşik değişikliği raporunu CSV satırlarına çevirir. */
export function thresholdImpactCsv(report: ThresholdImpactReport): string {
  const header = "study_uid,score,old_group,new_group,changed";
  const rows = report.items.map(
    (i) => `${i.studyUid},${i.score},${i.oldGroup},${i.newGroup},${i.changed ? "1" : "0"}`
  );
  return [header, ...rows].join("\n");
}

/** Eşik ikilisini doğrudan geçerli politika olarak parse eder (API/UI için). */
export function parseThresholdPair(
  raw: unknown
): { ok: true; policy: TriagePolicy } | { ok: false; error: string } {
  return parseTriagePolicy(raw);
}
