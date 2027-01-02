/**
 * Toplu model değerlendirme (h-model-eval).
 *
 * POST /api/ai/evaluate — yalnız yönetici.
 * Gövde: { name, version, cases: [{ id?, score, label }], applyToCard?: boolean }
 *   - name/version kayıt defterinde (ai_model_registry) bulunmalıdır
 *   - cases: 0–1 skor + 0/1 referans etiketi; en çok 5000 satır
 * Yanıt: { ok, model, summary, report, subgroups, appliedToCard }
 *   - `subgroups`: her `case.group` için alt grup raporu (n, AUC, Brier, ECE,
 *     @0.5 duyarlılık/özgüllük, güvenilirlik). Küçük/tek sınıflı gruplar
 *     `reliable=false` ve uyarıyla döner; alt gruplar kart notuna YAZILMAZ.
 *   - `bias` (t-validation): alt grup **yanlılık denetimi** — referans grup,
 *     düzeltilmiş eşik (çoklu karşılaştırma), kararlar. `kanit-yok` hüküm
 *     vermez; hiçbir koşulda «yanlılık yok» denmez. Cron/CLI bu alanı
 *     otomatik kapı yapmaz (uyarıdır).
 *
 * Sonuçlar denetim kaydına (`model.evaluate`) yazılır; `applyToCard=true` ve
 * n ≥ EVAL_MIN_CASES ise kayıt defteri notuna `[EVAL …]` satırı eklenir
 * (mevcut not KORUNUR, 500 karakter sınırına budanır). n küçükse rapora
 * uyarı eklenir ama karta YAZILMAZ.
 *
 * SINIR: çıkarım bu uçta çalışmaz; skorlar çağıranın (ai-worker validate
 * betikleri, Workstation, etiketli batch işi) ürettiği listeden alınır.
 * Rapor örneklem-içi metriktir; dış doğrulama yapılmaz.
 */
import { NextRequest, NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { aiModelRegistry } from "@/db/schema";
import { authorize } from "@/lib/server/auth";
import { audit } from "@/lib/server/audit";
import { loadThresholds, recordEval } from "@/lib/server/modelEvalRepo";
import { assessSubgroups, parseSubgroupThresholds } from "@/lib/modelThresholds";
import { insertRegistryEntry, resolveRegistryRow } from "@/lib/server/modelRegistryRepo";
import {
  appendEvalToNotes,
  evaluateBatch,
  evaluateSubgroups,
  formatMetricSummary,
  parseEvalCases,
  EVAL_MIN_CASES,
} from "@/lib/modelEvaluate";
import { biasAudit, biasGroupsFromSubgroups, type BiasMetric } from "@/lib/modelBias";

export const dynamic = "force-dynamic";

interface Body {
  name?: string;
  version?: string;
  cases?: unknown;
  applyToCard?: boolean;
  /**
   * t-validation — alt grup yanlılık denetimi seçenekleri.
   * `reference` verilmezse **en büyük güvenilir grup** referans olur ve bu
   * yanıtta `bias.referenceHow` ile **açıkça söylenir** (gizli varsayım yok).
   */
  bias?: { metric?: BiasMetric; reference?: string; minDelta?: number; minN?: number };
  /**
   * h-model-eval — grup bazlı eşik politikası: `{ "cihaz-A": { "auc": 0.8 } }`.
   * Verilmezse saklı genel eşik (/api/ai/thresholds) alt gruplara uygulanır.
   */
  subgroupThresholds?: unknown;
}

export async function POST(req: NextRequest) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;
  const b = (await req.json().catch(() => null)) as Body | null;
  if (!b) return NextResponse.json({ error: "Eksik veri" }, { status: 400 });
  const name = (b.name ?? "").trim().slice(0, 80);
  const version = (b.version ?? "").trim().slice(0, 40);
  if (!name || !version) return NextResponse.json({ error: "name ve version zorunlu." }, { status: 400 });

  const parsed = parseEvalCases(b.cases);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });

  // Etkin kayıt kurum kopyası ya da platform kaydıdır (bkz. modelRegistryRepo).
  const org = (a.user.org ?? "").trim();
  const entry = await resolveRegistryRow(name, version, org);
  if (!entry) {
    return NextResponse.json(
      { error: `«${name}@${version}» kayıt defterinde yok — önce /api/ai/registry ile aday olarak kaydedin.` },
      { status: 404 },
    );
  }

  const report = evaluateBatch(parsed.cases);
  const subgroups = evaluateSubgroups(parsed.cases);
  // t-validation: alt gruplar **ölçülüyordu** ama «bu grup diğerlerinden kötü mü?»
  // sorusu yanıtsızdı (referans yok, düzeltilmiş eşik yok). Denetim saf ve
  // deterministiktir; hiçbir koşulda «yanlılık yok» demez.
  const biasOpts = b.bias && typeof b.bias === "object" ? b.bias : {};
  const bias = biasAudit(biasGroupsFromSubgroups(subgroups), {
    metric: biasOpts.metric === "sensitivity" ? "sensitivity" : "auc",
    reference: typeof biasOpts.reference === "string" ? biasOpts.reference.slice(0, 120) : undefined,
    minDelta: typeof biasOpts.minDelta === "number" ? biasOpts.minDelta : undefined,
    minN: typeof biasOpts.minN === "number" ? biasOpts.minN : undefined,
  });
  const summary = formatMetricSummary(report);

  // h-model-eval: alt grup eşik politikası (saf hesap `modelThresholds`'ta).
  // Sıra: gruba özel eşik (gövde) → saklı genel eşik → eşiksiz. Güvenilir
  // olmayan grup hüküm almaz; eşik sürümü durdurmaz (uyarıdır).
  const parsedSub = parseSubgroupThresholds(b.subgroupThresholds);
  if (!parsedSub.ok) return NextResponse.json({ error: parsedSub.error }, { status: 400 });
  const globalThresholds = await loadThresholds(name, version).catch(() => null);
  const subgroupAssessment = assessSubgroups(subgroups.groups, globalThresholds, parsedSub.value);

  // Geçmişe yaz (t-validation): sürüm bazlı eşik izleme bu kayıtlarla çalışır.
  // DB yoksa `yok` döner ve yanıtta **söylenir** — sessizce "kaydedildi" denmez.
  // Tabaka dökümü de yazılır (a-modelops): vaka karışımı standardizasyonu
  // sürümler arası karşılaştırmada bu dökümü kullanır; çağıran etiketi hasta verisi değildir.
  const at05 = report.at.find((m) => m.threshold === 0.5) ?? null;
  const strata = subgroups.groups.map((g) => ({
    key: g.group,
    n: g.n,
    positives: g.positives,
    negatives: g.negatives,
    sensitivity05: g.at05.sensitivity,
    specificity05: g.at05.specificity,
    reliable: g.reliable,
  }));
  const history = await recordEval({
    modelName: name,
    modelVersion: version,
    n: report.n,
    metrics: {
      auc: report.auc,
      sensitivity: at05?.sensitivity ?? null,
      specificity: at05?.specificity ?? null,
      ece: report.ece,
      brier: report.brier,
    },
    by: a.user.fullName || a.user.username || "",
    strata,
  });

  let appliedToCard = false;
  let cardForked = false;
  if (b.applyToCard === true && report.n >= EVAL_MIN_CASES) {
    const dateISO = new Date().toISOString().slice(0, 10);
    const nextNotes = appendEvalToNotes(entry.notes ?? "", report, dateISO);
    if ((entry.org ?? "") === org) {
      await db
        .update(aiModelRegistry)
        .set({ notes: nextNotes, updatedBy: a.user.id, updatedAt: new Date() })
        .where(eq(aiModelRegistry.id, entry.id));
    } else {
      // Platform kartına kurum bağlamından yazılmaz: değerlendirme notu
      // kuruma kopya (fork) olarak yazılır, platform notu değişmez.
      cardForked = true;
      await insertRegistryEntry({
        org,
        name: entry.name, version: entry.version, modality: entry.modality, task: entry.task,
        stage: entry.stage, trafficPercent: entry.trafficPercent,
        fingerprint: entry.fingerprint, notes: nextNotes,
        createdBy: a.user.id, updatedBy: a.user.id,
      });
    }
    appliedToCard = true;
  }

  await audit(a.user, "model.evaluate", "ai_model", `${name}@${version}`, {
    n: report.n,
    positives: report.positives,
    auc: report.auc,
    brier: report.brier,
    ece: report.ece,
    at05: {
      sensitivity: report.at[1].sensitivity,
      specificity: report.at[1].specificity,
      ppv: report.at[1].ppv,
      f1: report.at[1].f1,
    },
    appliedToCard,
    cardForked,
    registryOrg: entry.org || "(platform)",
    warning: report.warning,
    subgroups: {
      groups: subgroups.groups.length,
      reliable: subgroups.groups.filter((g) => g.reliable).length,
      ungrouped: subgroups.ungrouped,
      truncatedGroups: subgroups.truncatedGroups,
      strataStored: strata.length,
    },
    bias: {
      metric: bias.metric,
      reference: bias.reference,
      referenceHow: bias.referenceHow,
      comparisons: bias.comparisons,
      flagged: bias.results.filter((r) => r.verdict === "incelenmeli").length,
      warnings: bias.results.filter((r) => r.verdict === "uyari").length,
      noEvidence: bias.results.filter((r) => r.verdict === "kanit-yok").length,
    },
    subgroupThresholds: {
      perGroup: Object.keys(parsedSub.value).length,
      global: !!globalThresholds,
      altinda: subgroupAssessment.filter((s) => s.verdict === "altinda").length,
      belirsiz: subgroupAssessment.filter((s) => s.verdict === "belirsiz").length,
      gecerli: subgroupAssessment.filter((s) => s.verdict === "gecerli").length,
      esikYok: subgroupAssessment.filter((s) => s.verdict === "esik-yok").length,
    },
  }).catch(() => undefined);

  return NextResponse.json({
    ok: true,
    model: { name, version },
    summary,
    bias,
    history,
    report,
    subgroups,
    subgroupAssessment,
    subgroupThresholdNote:
      Object.keys(parsedSub.value).length > 0 || globalThresholds
        ? "Alt grup eşikleri: gruba özel eşik → saklı genel eşik sırası uygulanır. Güvenilir olmayan grup (küçük n/tek sınıf) hüküm almaz (`belirsiz`); eşik sürümü durdurmaz, uyarıdır. Çoklu karşılaştırma düzeltmesi yoktur."
        : "Alt grup eşiği yok: gövdede `subgroupThresholds` verilmemiş ve bu sürüm için saklı genel eşik bulunamadı — alt gruplar hükümsüzdür (`esik-yok`).",
    appliedToCard,
    cardForked,
    cardScope: appliedToCard ? (cardForked ? org : (entry.org || "(platform)")) : null,
    applyToCardRefused: b.applyToCard === true && report.n < EVAL_MIN_CASES ? `n=${report.n} < ${EVAL_MIN_CASES}; karta yazılmadı` : null,
  });
}
