"use client";

/**
 * a-modelops — vaka karışımı standardizasyonu **hesaplayıcı** paneli
 * (Yönetim → AI performans).
 *
 * Neden: sürümler arası ham metrik farkı, vaka karışımı değiştiyse performansı
 * değil karışımı yansıtır. Bu panel tabaka dökümlerini (`/api/ai/evaluate`
 * alt grup çıktısı gibi) sürüm başına yapıştırıp **doğrudan standardizasyon**
 * ile ortak referans dağılıma çevirir; ham ve standardize değerler yan yana
 * yazılır.
 *
 * Hesap **tarayıcıda** koşar (aynı `modelStandardization` çekirdeği); hasta
 * verisi içermez, sunucuya hiçbir şey gönderilmez.
 *
 * **Dürüst sınır (ekranda da yazılı):** hesaplayıcıdır — klinik/regülasyon
 * kanıtı değildir, eşik hükmü vermez («geçti/kaldı» yok). Eksik tabakalı
 * sürüm standardize edilmez, sessizce yeniden ağırlıklandırılmaz.
 */
import { useMemo, useState } from "react";
import {
  parseStandardizationInput, standardizeVersions,
  type StandardizationReport,
} from "@/lib/modelStandardization";

const card = "rounded-xl border border-[var(--t30)] bg-[var(--t06)] p-4";

// Örnek: v2 daha zor vakalarla sınanmış; ham değer düşer, standardize değer yükselir.
const EXAMPLE = JSON.stringify({
  versions: [
    {
      version: "v1",
      strata: [
        { key: "zorluk:kolay", n: 900, value: 0.9 },
        { key: "zorluk:zor", n: 100, value: 0.5 },
      ],
    },
    {
      version: "v2",
      strata: [
        { key: "zorluk:kolay", n: 100, value: 0.92 },
        { key: "zorluk:zor", n: 900, value: 0.55 },
      ],
    },
  ],
}, null, 0);

export default function StandardizationPanel() {
  const [raw, setRaw] = useState("");
  const [err, setErr] = useState("");

  const parsed = useMemo(() => (raw.trim() ? parseStandardizationInput(raw) : null), [raw]);
  const report: StandardizationReport | null = useMemo(() => {
    if (!parsed || "error" in parsed) return null;
    return standardizeVersions(parsed.versions, parsed.weights ? { weights: parsed.weights } : {});
  }, [parsed]);

  const parse = (text: string) => {
    setErr("");
    const p = parseStandardizationInput(text);
    if ("error" in p) { setErr(p.error); return; }
    setRaw(text);
  };

  const fmt = (x: number | null) => (x === null ? "—" : x.toFixed(3));

  return (
    <div className={`${card} space-y-2`} data-testid="model-standardization">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <b className="text-xs text-[var(--sl200)]">Vaka karışımı standardizasyonu (hesaplayıcı)</b>
        <span className="text-[10.5px] text-[var(--sl500)]">doğrudan standardizasyon · tarayıcıda hesaplanır</span>
      </div>
      <p className="text-[10.5px] leading-relaxed text-[var(--sl500)]">
        Sürümler arası ham fark, vaka karışımı değiştiyse performansı değil karışımı yansıtır. Tabaka dökümlerini
        sürüm başına yapıştırın; her sürümün tabaka değerleri ortak referans dağılımla (havuzlanmış ya da
        <span className="font-mono"> weights</span> ile açıkça verdiğiniz) ağırlıklandırılır. Eksik tabakalı sürüm
        standardize <b>edilmez</b> — sessizce atlanmaz. Bu bir hesaplayıcıdır: eşik hükmü vermez, klinik kanıt değildir;
        sonuçlar kurum kalite dosyasına ancak bağımsız doğrulamayla girer.
      </p>

      <div className="flex flex-wrap items-end gap-2">
        <button
          type="button"
          className="cursor-pointer rounded-lg border border-cyan-400/40 px-2.5 py-1 text-[11px] font-bold text-[var(--ac-cyan300)] hover:bg-cyan-400/10"
          onClick={() => parse(EXAMPLE)}
        >
          Örnekle dene
        </button>
        <span className="text-[10.5px] text-[var(--sl500)]">
          Örnekte v2 ham değeri düşük görünür ama zor vakalar ağırlıkta olduğu için karışım düzeltilince v1&apos;in üzerindedir.
        </span>
      </div>

      <textarea
        aria-label="Standardizasyon girdisi JSON (versions + isteğe bağlı weights)"
        className="h-24 w-full resize-y rounded border border-[var(--t30)] bg-[var(--t10)] p-2 font-mono text-[10px] text-[var(--sl200)]"
        placeholder='{"versions":[{"version":"v1","strata":[{"key":"zorluk:zor","n":100,"value":0.5}]}],"weights":{"zorluk:zor":0.5}}'
        value={raw}
        onChange={(e) => { setErr(""); setRaw(e.target.value); }}
      />
      {err && <p className="rounded border border-rose-400/30 bg-rose-400/10 px-2 py-1 text-[10.5px] text-rose-200" role="alert">{err}</p>}
      {parsed && "error" in parsed && !err && (
        <p className="rounded border border-rose-400/30 bg-rose-400/10 px-2 py-1 text-[10.5px] text-rose-200" role="alert">{parsed.error}</p>
      )}

      {report && (
        <div className="space-y-1.5">
          <p className="rounded border border-[var(--t30)] bg-[var(--t10)] px-2 py-1 text-[10.5px] leading-relaxed text-[var(--sl300)]">
            {report.summary}
          </p>
          {report.weights && (
            <div className="text-[10px] text-[var(--sl500)]">
              ağırlık kaynağı: {report.weightsHow === "acik" ? "açık" : "havuzlanmış"} ·{" "}
              {Object.entries(report.weights).map(([k, w]) => (
                <span key={k} className="font-mono text-[var(--sl300)]">{k}: {w.toFixed(3)} </span>
              ))}
            </div>
          )}
          <div className="max-h-56 overflow-auto rounded border border-[var(--t25)]">
            <table className="w-full text-[10.5px]">
              <thead className="bg-[var(--t06)] text-left text-[var(--sl500)]">
                <tr>{["Sürüm", "n", "Ham", "Standardize", "Not"].map((h) => <th key={h} className="border-b border-[var(--t25)] px-2 py-1 font-semibold">{h}</th>)}</tr>
              </thead>
              <tbody>
                {report.results.map((r) => (
                  <tr key={r.version} className="align-top hover:bg-[var(--t14)]">
                    <td className="border-b border-[var(--t18)] px-2 py-1 font-mono">{r.version}</td>
                    <td className="border-b border-[var(--t18)] px-2 py-1">{r.valid ? r.totalN : "—"}</td>
                    <td className="border-b border-[var(--t18)] px-2 py-1">{fmt(r.crude)}</td>
                    <td className="border-b border-[var(--t18)] px-2 py-1 font-bold text-[var(--sl100)]">{fmt(r.standardized)}</td>
                    <td className="border-b border-[var(--t18)] px-2 py-1 text-[10px] leading-snug text-[var(--sl400)]">
                      {r.problems.length > 0 ? r.problems.join("; ") : (r.reason ?? "—")}
                    </td>
                  </tr>
                ))}
                {report.results.length === 0 && (
                  <tr><td colSpan={5} className="px-2 py-3 text-center text-[var(--sl500)]">Karşılaştırılacak sürüm yok — veri ekleyin.</td></tr>
                )}
              </tbody>
            </table>
          </div>
          {(report.deltaCrude !== null || report.deltaStandardized !== null) && (
            <div className="text-[10px] text-[var(--sl500)]">
              Δ ham: <span className="font-mono text-[var(--sl300)]">{fmt(report.deltaCrude)}</span>
              {" · "}Δ standardize: <span className="font-mono text-[var(--sl300)]">{fmt(report.deltaStandardized)}</span>
              {" · "}farklar ilk → son sürüm (standarize edilebilir) arasıdır
            </div>
          )}
        </div>
      )}
    </div>
  );
}
