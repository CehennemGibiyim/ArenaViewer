"use client";

/**
 * Renkli seride **renk haritası / pencere denetimi** — `f-pixel`.
 *
 * Renkli serilerde (RGB/YBR/palet) pencere (WL/WW) uygulanmaz: tuval 32-bit
 * RGBA tamponunu doğrudan yazar. Bu kart hangi yolun kullanıldığını, dosyada
 * tanımlı pencerenin neden kullanılmadığını ve palet serilerinde LUT'un
 * durumunu (bit derinliği, giriş sayısı, segmentli mi, gerçekten kullanılan
 * indeks aralığı, aralık dışı/boş eşleme) gösterir — «sessiz yanlış renk»
 * yerine görünür denetim.
 */
import { colorMapInfo, paletteCoverage, paletteLutInfo, photometricLabel } from "@/lib/photometric";
import type { SeriesData } from "@/lib/types";

const PATH_LABEL: Record<string, string> = {
  "ybr-601": "BT.601 YBR → RGB",
  rct: "YBR_RCT → RGB (dönüştürülebilir)",
  ict: "YBR_ICT → RGB (BT.709)",
  "rgb-direct": "RGB doğrudan",
  "palette-lut": "Palet LUT indeksi → RGB",
};

function Row({ k, v, mono = false }: { k: string; v: string; mono?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-2 border-b border-[var(--t18)] py-1">
      <span className="shrink-0 text-[var(--sl400)]">{k}</span>
      <span className={`text-right text-[var(--sl100)] ${mono ? "font-mono" : ""}`}>{v}</span>
    </div>
  );
}

export default function ColorMapPanel({ series }: { series: SeriesData | null }) {
  // React Compiler eşlemesi kendisi yapar; elle useMemo kullanmıyoruz.
  if (!series || !series.isColor) return null;
  const paletteLut = series.paletteLut;
  const info = colorMapInfo(series.photometric || "RGB", series.photometric === "PALETTE COLOR" ? 1 : 3);
  const lutInfo = paletteLut ? paletteLutInfo(paletteLut) : null;
  const coverage = paletteLut && series.slices.length > 0 ? paletteCoverage(series.slices[0], paletteLut) : null;

  const hasFileWindow = Math.abs(series.defaultWL) > 0.001 || Math.abs(series.defaultWW) > 0.001;
  const windowText = hasFileWindow
    ? `Dosyada WL ${Math.round(series.defaultWL)} / WW ${Math.round(series.defaultWW)} tanımlı — renkli seride uygulanmaz`
    : "Pencere tanımlı değil — renkli seride uygulanmaz";
  const frames = series.slices.length > 1 ? `${series.slices.length} kare` : "tek kare";

  return (
    <div className="mb-3 rounded-lg border border-[var(--t30)] bg-[var(--t10)] p-2.5 text-[10.5px]">
      <div className="mb-1.5 flex items-center justify-between">
        <span className="text-[10px] font-bold uppercase tracking-widest text-[var(--sl400)]">Renk haritası denetimi</span>
        <span className="rounded border border-[var(--ac-cyan400)]/30 bg-[var(--ac-cyan400)]/10 px-1.5 py-0.5 font-mono text-[9.5px] text-[var(--ac-cyan200)]">
          {series.photometric || "RGB"}
        </span>
      </div>
      <Row k="Görüntüleme" v={photometricLabel(series.photometric ?? "RGB", series.photometric === "PALETTE COLOR" ? 1 : 3)} />
      <Row k="Yol" v={PATH_LABEL[info.path] ?? info.path} />
      <Row k="Not" v={info.note} />
      {info.partial && <Row k="Aralık" v="Dar aralıklı (partial) YBR — BT.601 dönüşümü" />}
      <Row k="Pencere" v={windowText} />
      <Row k="Kare" v={`${frames} · ${series.width}×${series.height}`} mono />

      {lutInfo?.alphaEntries && (
        <Row k="Alfa kanalı" v={`${lutInfo.alphaEntries} giriş — opaklık alfa LUT'undan (0028,1204/1224)`} />
      )}
      {series.icc && (
        <Row
          k="ICC profili"
          v={`${series.icc.byteLength} bayt · girdi ${series.icc.inputSpace} · PCS ${series.icc.pcs}${series.icc.signatureOk ? "" : " · İMZA GEÇERSİZ"} — uyarlanmaz, yalnızca tanımlanır`}
          mono
        />
      )}
      {lutInfo && (
        <div className="mt-2">
          <div className="mb-1 flex items-center justify-between">
            <span className="text-[10px] font-bold uppercase tracking-widest text-[var(--sl400)]">Palet LUT</span>
            <span className="font-mono text-[9.5px] text-[var(--sl400)]">{lutInfo.note}</span>
          </div>
          <div className="flex flex-wrap gap-[2px]">
            {lutInfo.swatches.map((s) => (
              <span
                key={s.index}
                title={`indeks ${s.index} · RGB ${s.r},${s.g},${s.b}`}
                className="h-4 w-4 rounded-[2px] border border-[var(--t30)]"
                style={{ background: `rgb(${s.r}, ${s.g}, ${s.b})` }}
              />
            ))}
          </div>
          {coverage && (
            <div className="mt-1.5 space-y-0.5 font-mono text-[9.5px] text-[var(--sl400)]">
              <div>kullanılan indeks: {coverage.min}–{coverage.max} · eşlenen giriş: {coverage.used}/{lutInfo.entries}</div>
              {coverage.outOfRange > 0 && (
                <div className="text-[var(--ac-amber300,#fbbf24)]">⚠ {coverage.outOfRange} piksel LUT aralığı dışında (uç girişe kırpıldı)</div>
              )}
              {coverage.unmapped > 0 && (
                <div className="text-[var(--ac-amber300,#fbbf24)]">⚠ kullanılan {coverage.unmapped} indeksin LUT karşılığı boş (siyah)</div>
              )}
              {coverage.outOfRange === 0 && coverage.unmapped === 0 && (
                <div className="text-[var(--ac-emerald300)]">✓ tüm kullanılan indeksler LUT&apos;ta eşlenmiş</div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
