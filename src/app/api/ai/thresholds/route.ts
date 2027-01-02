/**
 * t-validation — sürüm bazlı performans eşiği izleme ucu.
 *
 * GET  /api/ai/thresholds?model=<ad>          → sürüm tablosu (değerler + eşik durumu)
 * PUT  /api/ai/thresholds                      → { model, version, thresholds } yazar
 * DELETE /api/ai/thresholds?model=&version=    → eşiği kaldırır (404 sessiz değil)
 *
 * Neden yalnız yönetici: eşik, modelin **kullanımda kalıp kalamayacağını** belirler.
 *
 * Dürüst sınırlar (yanıtta da yazılı):
 *  - Eşik **otomatik devre dışı bırakma yapmaz**: `altinda` bir uyarıdır, sürümü
 *    durdurmaz (bu kurumsal bir karardır ve klinik onay gerektirir).
 *  - Karşılaştırma kayıtlı değerlendirmeler üzerindendir; dış kohort doğrulaması
 *    ve çoklu karşılaştırma düzeltmesi yoktur.
 *  - n < 30 ise eşik hükmü verilmez (`belirsiz`) — küçük örneklemle alarm çalınmaz.
 */
import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { audit } from "@/lib/server/audit";
import { assessModel, assessSubgroups, parseThresholds, type SubgroupAssessment, type Thresholds } from "@/lib/modelThresholds";
import { standardizeHistoryByMetric } from "@/lib/modelStandardization";
import { loadEvalHistory, loadThresholds } from "@/lib/server/modelEvalRepo";
import { deleteSetting, setSetting } from "@/lib/server/settings";

export const dynamic = "force-dynamic";

const HONEST =
  "Eşik bir uyarıdır: sürümü otomatik durdurmaz. Karşılaştırma kayıtlı değerlendirmeler üzerindendir; " +
  "dış kohort doğrulaması ve çoklu karşılaştırma düzeltmesi yoktur. n<30 ise hüküm verilmez.";

export async function GET(req: NextRequest) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;
  const model = (req.nextUrl.searchParams.get("model") ?? "").trim().slice(0, 80);
  if (!model) return NextResponse.json({ error: "model parametresi zorunlu." }, { status: 400 });
  const hist = await loadEvalHistory(model);
  if (!hist.ok) return NextResponse.json({ error: `Değerlendirme geçmişi okunamadı: ${hist.error}`, honest: HONEST }, { status: 503 });
  const versions = [...new Set(hist.records.map((r) => r.modelVersion))];
  const thresholdsByVersion: Record<string, Thresholds> = {};
  for (const v of versions) {
    const t = await loadThresholds(model, v);
    if (t) thresholdsByVersion[v] = t;
  }
  const rows = assessModel(hist.records, thresholdsByVersion);
  const below = rows.filter((r) => r.overall === "altinda");
  // a-modelops: vaka karışımı standardizasyonu — sürüm başına **son** kaydın
  // tabaka dökümü havuzlanmış ağırlıklarla karşılaştırılır. Dökümü olmayan
  // sürüm sessizce atlanmaz: hesaplayıcı onu geçersiz/eksik diye listeler.
  // Hiçbir kayıtta döküm yoksa alan null kalır (uydurma standardizasyon yok).
  const latestByVersion = new Map<string, (typeof hist.records)[number]>();
  for (const r of hist.records) if (!latestByVersion.has(r.modelVersion)) latestByVersion.set(r.modelVersion, r);
  const latestAsc = [...latestByVersion.values()].reverse();
  const standardized = latestAsc.some((r) => (r.strata?.length ?? 0) > 0)
    ? standardizeHistoryByMetric(latestAsc.map((r) => ({ version: r.modelVersion, strata: r.strata ?? [] })))
    : null;
  // h-model-eval: son değerlendirmenin tabaka dökümü üzerinden alt grup eşik
  // hükümleri. Dökümde yalnız duyarlılık/özgüllük@0,5 var; AUC/Brier/ECE yok
  // (`hesaplanamadi`). Dökümsüz sürüm sessizce atlanmaz: yanıtta söylenir.
  const subgroupsByVersion: Record<string, SubgroupAssessment[]> = {};
  for (const v of versions) {
    const rec = latestByVersion.get(v);
    if (!rec?.strata?.length) continue;
    subgroupsByVersion[v] = assessSubgroups(
      rec.strata.map((s) => ({
        group: s.key, n: s.n, reliable: s.reliable,
        auc: null, brier: null, ece: null,
        at05: { sensitivity: s.sensitivity05, specificity: s.specificity05 },
      })),
      thresholdsByVersion[v] ?? null,
    );
  }
  return NextResponse.json({
    ok: true,
    model,
    rows,
    standardized,
    standardizedNote: standardized
      ? "Standardizasyon: sürüm başına son değerlendirmenin tabaka dökümü, havuzlanmış ağırlıklarla (duyarlılıkta pozitif, özgüllükte negatif sayıları). AUC standardize edilmez (rank istatistiğidir). Bu bir karşılaştırma yardımcısıdır; eşik hükmü değildir ve sürümü durdurmaz."
      : "Standardizasyon yok: hiçbir kayıtta tabaka dökümü bulunamadı (değerlendirmeler grup etiketsiz koşulmuş olabilir).",
    thresholds: thresholdsByVersion,
    subgroupsByVersion,
    subgroupNote:
      Object.keys(subgroupsByVersion).length > 0
        ? "Alt grup hükümleri son değerlendirmenin tabaka dökümündendir (yalnız duyarlılık/özgüllük@0,5; AUC/Brier/ECE dökümde yoktur). Güvenilir olmayan grup `belirsiz` alır; eşik sürümü durdurmaz. Dökümü olmayan sürümler bu alanda yoktur."
        : "Alt grup hükmü yok: hiçbir sürümün son değerlendirmesinde tabaka dökümü bulunamadı (değerlendirmeler grup etiketsiz koşulmuş olabilir).",
    alerts: below.map((r) => ({ version: r.modelVersion, warnings: r.warnings })),
    summary:
      hist.records.length === 0
        ? "Bu model için kayıtlı değerlendirme yok — önce /api/ai/evaluate ile değerlendirin."
        : `${rows.length} sürüm izleniyor; ${below.length} sürüm eşiğin altında.` +
          (Object.keys(thresholdsByVersion).length === 0 ? " Kurum eşiği tanımlı değil (yalnız değerler)." : ""),
    honest: HONEST,
  });
}

export async function PUT(req: NextRequest) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;
  const b = (await req.json().catch(() => null)) as { model?: unknown; version?: unknown; thresholds?: unknown } | null;
  if (!b) return NextResponse.json({ error: "Eksik veri" }, { status: 400 });
  const model = String(b.model ?? "").trim().slice(0, 80);
  const version = String(b.version ?? "").trim().slice(0, 40);
  if (!model || !version) return NextResponse.json({ error: "model ve version zorunlu." }, { status: 400 });
  const parsed = parseThresholds(b.thresholds);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  if (Object.keys(parsed.thresholds).length === 0) {
    return NextResponse.json({ error: "En az bir eşik gerekli (ör. { \"auc\": 0.85 })." }, { status: 400 });
  }
  await setSetting(`ai.thresholds.${model}.${version}`, JSON.stringify(parsed.thresholds));
  await audit(a.user, "model.thresholds", "ai_model", `${model}@${version}`, {
    keys: Object.keys(parsed.thresholds).sort(),
  }).catch(() => undefined);
  return NextResponse.json({ ok: true, model, version, thresholds: parsed.thresholds, honest: HONEST });
}

export async function DELETE(req: NextRequest) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;
  const model = (req.nextUrl.searchParams.get("model") ?? "").trim().slice(0, 80);
  const version = (req.nextUrl.searchParams.get("version") ?? "").trim().slice(0, 40);
  if (!model || !version) return NextResponse.json({ error: "model ve version zorunlu." }, { status: 400 });
  const key = `ai.thresholds.${model}.${version}`;
  const existing = await loadThresholds(model, version);
  // Sessiz başarı yok: eşik yokken "kaldırıldı" denmez.
  if (!existing) return NextResponse.json({ error: "Bu sürüm için tanımlı eşik yok." }, { status: 404 });
  await deleteSetting(key);
  await audit(a.user, "model.thresholds_clear", "ai_model", `${model}@${version}`, {}).catch(() => undefined);
  return NextResponse.json({ ok: true, model, version, cleared: true });
}
