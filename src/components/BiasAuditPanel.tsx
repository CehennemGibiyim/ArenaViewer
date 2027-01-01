"use client";

/**
 * t-validation — alt grup **yanlılık denetimi** paneli (Yönetim → AI performans).
 *
 * Neden: alt gruplar yan yana gösterildiğinde «hangi grup kötü?» sorusu
 * gözle yanıtlanır ve bu **veri madenciliğidir** (20 gruptan biri şans eseri
 * düşük çıkar). Panel bir **referans grup** ve **çoklu karşılaştırma düzeltmesi**
 * uygular; hüküm vermeyen durumları («kanıt yok») açıkça yazar.
 *
 * Girdi: kullanıcı `/api/ai/evaluate` yanıtındaki `subgroups` JSON'unu yapıştırır
 * ya da örnekle dener. Denetim **tarayıcıda** koşar (aynı `modelBias` çekirdeği);
 * hasta verisi içermez.
 *
 * **Dürüst sınır (ekranda da yazılı):** hüküm büyüklük kuralına dayanır;
 * %95 güven aralığı ve Bonferroni düzeltilmiş p değeri **destekleyici**
 * istatistiktir (duyarlılıkta Wilson/Newcombe + Fisher, AUC'ta Hanley–McNeil;
 * ham skor yokken bootstrap yapılamaz). «Yanlılık yok» sonucu yoktur; en iyi
 * hâl `fark-yok` = «bu örneklemde eşiği aşan fark görülmedi». Klinik/regülasyon
 * kanıtı değil, kurum doğrulamasına girdidir.
 */
import { useMemo, useState } from "react";
import {
  BIAS_DEFAULTS, BIAS_METRIC_LABEL, biasAudit, biasGroupsFromSubgroups,
  type BiasGroup, type BiasMetric, type BiasVerdict,
} from "@/lib/modelBias";

const card = "rounded-xl border border-[var(--t30)] bg-[var(--t06)] p-4";

const VERDICT_STYLE: Record<BiasVerdict, string> = {
  incelenmeli: "border-rose-400/50 bg-rose-400/10 text-rose-200",
  uyari: "border-amber-400/40 bg-amber-400/10 text-amber-200",
  "fark-yok": "border-[var(--t30)] bg-[var(--t10)] text-[var(--sl300)]",
  "kanit-yok": "border-[var(--t25)] bg-transparent text-[var(--sl500)]",
  referans: "border-cyan-400/40 bg-cyan-400/10 text-[var(--ac-cyan300)]",
};

const fmtP = (v: number | null): string => (v === null ? "—" : v < 0.001 ? "<0.001" : v.toFixed(3));

const EXAMPLE = JSON.stringify({
  groups: [
    { group: "modalite:CT", n: 200, positives: 100, negatives: 100, auc: 0.9, at05: { sensitivity: 0.88 }, reliable: true },
    { group: "modalite:MR", n: 180, positives: 90, negatives: 90, auc: 0.89, at05: { sensitivity: 0.87 }, reliable: true },
    { group: "modalite:US", n: 120, positives: 60, negatives: 60, auc: 0.62, at05: { sensitivity: 0.55 }, reliable: true },
    { group: "modalite:DX", n: 25, positives: 12, negatives: 13, auc: 0.4, at05: { sensitivity: 0.3 }, reliable: false },
  ],
}, null, 0);

export default function BiasAuditPanel() {
  const [raw, setRaw] = useState("");
  const [err, setErr] = useState("");
  const [metric, setMetric] = useState<BiasMetric>("auc");
  const [reference, setReference] = useState("");
  const [minDelta, setMinDelta] = useState(String(BIAS_DEFAULTS.minDelta));
  const [minN, setMinN] = useState(String(BIAS_DEFAULTS.minN));

  const groups: BiasGroup[] = useMemo(() => {
    if (!raw.trim()) return [];
    try {
      const d = JSON.parse(raw) as { groups?: unknown };
      if (!Array.isArray(d.groups)) { return []; }
      return biasGroupsFromSubgroups({ groups: d.groups as Parameters<typeof biasGroupsFromSubgroups>[0]["groups"] });
    } catch { return []; }
  }, [raw]);

  const report = useMemo(() => {
    if (groups.length === 0) return null;
    return biasAudit(groups, {
      metric,
      reference: reference.trim() || undefined,
      minDelta: Number(minDelta),
      minN: Number(minN),
    });
  }, [groups, metric, reference, minDelta, minN]);

  const parse = (text: string) => {
    setErr("");
    try {
      const d = JSON.parse(text) as { groups?: unknown };
      if (!Array.isArray(d.groups)) { setErr("JSON'da `groups` dizisi yok. /api/ai/evaluate yanıtının `subgroups` alanını yapıştırın."); return; }
      setRaw(text);
    } catch {
      setErr("Geçersiz JSON.");
    }
  };

  return (
    <div className={`${card} space-y-2`} data-testid="bias-audit">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <b className="text-xs text-[var(--sl200)]">Alt grup yanlılık denetimi</b>
        <span className="text-[10.5px] text-[var(--sl500)]">referans + çoklu karşılaştırma düzeltmesi</span>
      </div>
      <p className="text-[10.5px] leading-relaxed text-[var(--sl500)]">
        Alt grupları yan yana görmek yanlılık kanıtı değildir: çok gruptan biri şans eseri düşük çıkar. Bu denetim bir
        <b> referans grup</b> seçer, farkı <b>karşılaştırma sayısına göre sıkılaşan</b> bir eşikle karşılaştırır ve
        <b> «kanıt yok»</b> durumlarını ayrı yazar. <b>«Yanlılık yok» sonucu yoktur</b>; en iyi hâl
        «bu örneklemde eşiği aşan fark görülmedi»dir. Hüküm büyüklük kuralınadır; %95 güven aralığı ve düzeltilmiş p
        destekleyici istatistiktir (ham skor yokken bootstrap yapılamaz). Klinik veya regülasyon kanıtı değil,
        kurum doğrulamasına girdidir.
      </p>

      <div className="flex flex-wrap items-end gap-2">
        <button
          type="button"
          className="cursor-pointer rounded-lg border border-cyan-400/40 px-2.5 py-1 text-[11px] font-bold text-[var(--ac-cyan300)] hover:bg-cyan-400/10"
          onClick={() => parse(EXAMPLE)}
        >
          Örnekle dene
        </button>
        <label className="text-[10.5px] text-[var(--sl400)]">
          Metrik{" "}
          <select aria-label="Karşılaştırma metriği" className="rounded border border-[var(--t30)] bg-[var(--t10)] px-1 py-0.5 text-[10.5px] text-[var(--sl200)]" value={metric} onChange={(e) => setMetric(e.target.value as BiasMetric)}>
            <option value="auc">{BIAS_METRIC_LABEL.auc}</option>
            <option value="sensitivity">{BIAS_METRIC_LABEL.sensitivity}</option>
          </select>
        </label>
        <label className="text-[10.5px] text-[var(--sl400)]">
          Referans{" "}
          <input aria-label="Referans grup (boşsa en büyük güvenilir)" className="w-40 rounded border border-[var(--t30)] bg-[var(--t10)] px-1 py-0.5 font-mono text-[10.5px] text-[var(--sl200)]" placeholder="(en büyük güvenilir)" value={reference} onChange={(e) => setReference(e.target.value)} />
        </label>
        <label className="text-[10.5px] text-[var(--sl400)]">
          minDelta{" "}
          <input aria-label="En küçük anlamlı fark" type="number" step="0.01" min="0" max="1" className="w-16 rounded border border-[var(--t30)] bg-[var(--t10)] px-1 py-0.5 text-[10.5px] text-[var(--sl200)]" value={minDelta} onChange={(e) => setMinDelta(e.target.value)} />
        </label>
        <label className="text-[10.5px] text-[var(--sl400)]">
          minN{" "}
          <input aria-label="Grup başına en küçük örneklem" type="number" step="1" min="1" className="w-16 rounded border border-[var(--t30)] bg-[var(--t10)] px-1 py-0.5 text-[10.5px] text-[var(--sl200)]" value={minN} onChange={(e) => setMinN(e.target.value)} />
        </label>
      </div>

      <textarea
        aria-label="Alt gruplar JSON (/api/ai/evaluate → subgroups)"
        className="h-24 w-full resize-y rounded border border-[var(--t30)] bg-[var(--t10)] p-2 font-mono text-[10px] text-[var(--sl200)]"
        placeholder='{"groups":[{"group":"modalite:CT","n":200,"positives":100,"negatives":100,"auc":0.9,"at05":{"sensitivity":0.88},"reliable":true}]}'
        value={raw}
        onChange={(e) => { setErr(""); setRaw(e.target.value); }}
      />
      {err && <p className="rounded border border-rose-400/30 bg-rose-400/10 px-2 py-1 text-[10.5px] text-rose-200" role="alert">{err}</p>}

      {report && (
        <div className="space-y-1.5">
          <p className={`rounded border px-2 py-1 text-[10.5px] leading-relaxed ${report.results.some((r) => r.verdict === "incelenmeli") ? "border-rose-400/40 bg-rose-400/10 text-rose-100" : "border-[var(--t30)] bg-[var(--t10)] text-[var(--sl300)]"}`}>
            {report.summary}
          </p>
          <div className="text-[10px] text-[var(--sl500)]">
            referans: <span className="font-mono text-[var(--sl300)]">{report.reference ?? "—"}</span>
            {" · "}seçim: {report.referenceHow === "acik" ? "açık" : report.referenceHow === "en-buyuk-guvenilir" ? "en büyük güvenilir" : "yok"}
            {" · "}karşılaştırma: {report.comparisons}
            {" · "}düzeltilmiş eşik: {report.adjustedMinDelta.toFixed(3)}
            {" · "}minN: {report.minN}
          </div>
          <div className="max-h-56 overflow-auto rounded border border-[var(--t25)]">
            <table className="w-full text-[10.5px]">
              <thead className="bg-[var(--t06)] text-left text-[var(--sl500)]">
                <tr>{["Grup", "n", BIAS_METRIC_LABEL[metric], "Δ", "%95 GA · p", "Karar", "Neden"].map((h) => <th key={h} className="border-b border-[var(--t25)] px-2 py-1 font-semibold">{h}</th>)}</tr>
              </thead>
              <tbody>
                {report.results.map((r) => (
                  <tr key={r.group} className="align-top hover:bg-[var(--t14)]">
                    <td className="border-b border-[var(--t18)] px-2 py-1 font-mono">{r.group}</td>
                    <td className="border-b border-[var(--t18)] px-2 py-1">{r.n}</td>
                    <td className="border-b border-[var(--t18)] px-2 py-1">{r.value === null ? "—" : r.value.toFixed(3)}</td>
                    <td className={`border-b border-[var(--t18)] px-2 py-1 font-mono ${r.delta !== null && r.delta < 0 ? "text-[var(--ac-rose300)]" : "text-[var(--sl300)]"}`}>{r.delta === null ? "—" : `${r.delta > 0 ? "+" : ""}${r.delta.toFixed(3)}`}</td>
                    <td className="border-b border-[var(--t18)] px-2 py-1 font-mono text-[var(--sl400)]">
                      {r.stats ? <>{`[${r.stats.ci95Lo.toFixed(3)}, ${r.stats.ci95Hi.toFixed(3)}]`}<br /><span className="text-[var(--sl500)]">{`p${r.stats.pAdjusted !== null ? " (düz.)" : ""} ${fmtP(r.stats.pAdjusted ?? r.stats.pValue)}`}</span></> : "—"}
                    </td>
                    <td className="border-b border-[var(--t18)] px-2 py-1">
                      <span className={`rounded border px-1.5 py-0.5 text-[10px] font-bold ${VERDICT_STYLE[r.verdict]}`}>{r.verdict}</span>
                    </td>
                    <td className="border-b border-[var(--t18)] px-2 py-1 text-[10px] leading-snug text-[var(--sl400)]">{r.reason}</td>
                  </tr>
                ))}
                {report.results.length === 0 && (
                  <tr><td colSpan={7} className="px-2 py-3 text-center text-[var(--sl500)]">Karşılaştırılabilir grup yok — veri ekleyin.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
