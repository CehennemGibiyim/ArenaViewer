"use client";

/**
 * Yapılandırılmış radyoloji skorlama paneli (Lung-RADS, TI-RADS, BI-RADS,
 * PI-RADS v2.1, ACR meme yoğunluğu).
 *
 * Panel yalnızca hekimin seçtiği özelliklerden skoru hesaplar; sonucu rapora
 * “öneri” satırı olarak ekler ve isteğe bağlı olarak takip görevi oluşturur.
 * Klinik karar aracı değildir; her satır “hekim onayına tabidir” notu taşır.
 */
import { useMemo, useState } from "react";
import {
  ASPECTS_LABELS, ASPECTS_REGIONS, ASPECTS_TERRITORY, ASPECTS_TERRITORY_LABELS,
  aspectsAssessment, aspectsScore,
} from "@/lib/stroke";
import { ctpSvdSummary, ctpSvdText, parseCtpCurves, parseCtpRegions } from "@/lib/ctp";
import { apiFetch } from "@/lib/csrfClient";
import {
  ASSOCIATED_FEATURES, CALC_TYPES, MASS_DENSITIES, MASS_MARGINS, MASS_SHAPES,
  biradsReportLine, composeBiradsLexicon,
  type Associated, type CalcType, type MassDensity, type MassMargin, type MassShape,
} from "@/lib/biradsLexicon";
import { cxrProjection, cxrQuality, cxrQualityLine, type CxrProjection } from "@/lib/cxr";
import {
  acrDensity, agatston, biRads, boneDensity, cxrCardiothoracicRatio, lungRads, piRadsV2,
  scoreSystem, scoreToText, tiRads, CALCIUM_VESSELS, aspectsToScore,
  type AgatstonResult,
  SCORE_SYSTEMS as SCORE_LIST,
  type ScoreResult, type ScoreSystemId,
} from "@/lib/structuredReport";

interface Props {
  modality: string;
  bodyPart: string;
  /** Skor satırını rapora ekler (izlenim/öneri alanı). */
  onApply: (text: string) => void;
  /** Takip görevi oluşturur; mesaj ve süre hazır gelir. */
  onCreateTask?: (t: { message: string; intervalDays: number | null; severity: string }) => Promise<void> | void;
}

const lbl = "block text-[10px] font-bold uppercase tracking-wide text-[var(--sl400)]";
const sel = "mt-0.5 w-full rounded border border-[var(--t34)] bg-[var(--t17)] px-2 py-1 text-xs text-[var(--sl200)]";
const num = "mt-0.5 w-full rounded border border-[var(--t34)] bg-[var(--t17)] px-2 py-1 text-xs text-[var(--sl200)]";

export default function StructuredScorePanel({ modality, bodyPart, onApply, onCreateTask }: Props) {
  const candidates = useMemo(() => {
    const m = (modality ?? "").toUpperCase();
    const b = (bodyPart ?? "").toLocaleUpperCase("tr-TR");
    const exact = SCORE_LIST.filter((s) => s.modality === m);
    const region = exact.filter((s) => !s.bodyPart || b.includes(s.bodyPart));
    return region.length > 0 ? region : exact.length > 0 ? exact : SCORE_LIST;
  }, [modality, bodyPart]);

  const [system, setSystem] = useState<ScoreSystemId>(candidates[0].id);

  // Lung-RADS
  const [lrSolid, setLrSolid] = useState("");
  const [lrPartSolid, setLrPartSolid] = useState("");
  const [lrNonsolid, setLrNonsolid] = useState("");
  const [lrCalc, setLrCalc] = useState("none");
  const [lrSusp, setLrSusp] = useState(false);
  // TI-RADS
  const [tiComp, setTiComp] = useState("solid");
  const [tiEcho, setTiEcho] = useState("hypoechoic");
  const [tiShape, setTiShape] = useState("wider");
  const [tiMargin, setTiMargin] = useState("smooth");
  const [tiFoci, setTiFoci] = useState<string[]>([]);
  // BI-RADS
  const [biCat, setBiCat] = useState("3");
  // BI-RADS sözlük tanımlayıcıları (a-mg): boş seçim = tanımlayıcı yok.
  const [biLoc, setBiLoc] = useState("");
  const [biSize, setBiSize] = useState("");
  const [biShape, setBiShape] = useState<MassShape | "">("");
  const [biMargin, setBiMargin] = useState<MassMargin | "">("");
  const [biDensity, setBiDensity] = useState<MassDensity | "">("");
  const [biCalc, setBiCalc] = useState<CalcType | "">("");
  const [biAssoc, setBiAssoc] = useState<Associated[]>([]);
  // PI-RADS
  const [piZone, setPiZone] = useState<"TZ" | "PZ">("TZ");
  const [piT2, setPiT2] = useState("3");
  const [piDwi, setPiDwi] = useState("3");
  const [piDce, setPiDce] = useState(false);
  // Yoğunluk
  const [dens, setDens] = useState<"a" | "b" | "c" | "d">("b");
  // ASPECTS: anormal işaretli bölgeler + "tüm bölgeler değerlendirildi" onayı.
  // Onay kaldırılırsa skor kesinleşmiş sayılmaz (eksik bölge normal sayılmaz).
  const [aspectsSet, setAspectsSet] = useState<string[]>([]);
  const [aspectsComplete, setAspectsComplete] = useState(true);
  const [aspectsMsg, setAspectsMsg] = useState("");
  // CTP eğrileri (yapıştırılan; kesilmiş SVD dekonvolüsyonu) + voksel geometrisi
  const [ctpText, setCtpText] = useState("");
  const [ctpMsg, setCtpMsg] = useState("");
  const [ctpSx, setCtpSx] = useState("");
  const [ctpSy, setCtpSy] = useState("");
  const [ctpTz, setCtpTz] = useState("");
  // Agatston: damar bazlı (peck HU, alan mm²)
  const [ca, setCa] = useState<Record<string, { hu: string; area: string }>>({
    LM: { hu: "", area: "" }, LAD: { hu: "", area: "" }, LCx: { hu: "", area: "" }, RCA: { hu: "", area: "" },
  });
  // Kemik yoğunluğu
  const [boneHu, setBoneHu] = useState("");
  // Akciğer grafisi ölçümleri
  const [cxrCardiac, setCxrCardiac] = useState("");
  const [cxrThoracic, setCxrThoracic] = useState("");
  // CXR teknik kalite (QC)
  const [cxrProj, setCxrProj] = useState<CxrProjection>("belirsiz");
  const [cxrRibs, setCxrRibs] = useState("");
  const [cxrRot, setCxrRot] = useState("");
  const [cxrPen, setCxrPen] = useState<boolean | null>(null);

  const result: ScoreResult = useMemo(() => {
    if (system === "lungRads") {
      return lungRads({
        solidMm: lrSolid ? Number(lrSolid.replace(",", ".")) : null,
        partSolidMm: lrPartSolid ? Number(lrPartSolid.replace(",", ".")) : null,
        nonsolidMm: lrNonsolid ? Number(lrNonsolid.replace(",", ".")) : null,
        calcification: lrCalc as "none" | "benign" | "malignant",
        suspiciousFeature: lrSusp,
      });
    }
    if (system === "tiRads") {
      return tiRads({
        composition: tiComp as "cystic" | "spongiform" | "mixed" | "solid",
        echogenicity: tiEcho as "anechoic" | "hyperIso" | "hypoechoic" | "veryHypoechoic",
        shape: tiShape as "wider" | "taller",
        margin: tiMargin as "smooth" | "illDefined" | "lobulated" | "extrathyroidal",
        foci: tiFoci as Array<"none" | "cometTail" | "macrocalc" | "rim" | "punctate">,
      });
    }
    if (system === "biRads") return biRads(biCat);
    if (system === "piRads") {
      return piRadsV2({
        zone: piZone,
        t2: piT2 ? Number(piT2) : null,
        dwi: piDwi ? Number(piDwi) : null,
        dce: piDce,
      });
    }
    if (system === "aspects") {
      // Tam değerlendirme varsa eski (tam) skor; yoksa kesinleşmemiş skor metni.
      if (aspectsComplete) return aspectsToScore(aspectsScore(aspectsSet));
      const a = aspectsAssessment(aspectsSet, []);
      return aspectsToScore({ score: a.assessedScore, abnormal: a.abnormal, normal: a.normal, note: a.note });
    }
    if (system === "agatston") {
      const num = (v: string) => Number(v.replace(",", "."));
      return agatston(CALCIUM_VESSELS.map((v) => ({
        vessel: v,
        peakHu: Number.isFinite(num(ca[v].hu)) ? num(ca[v].hu) : 0,
        areaMm2: Number.isFinite(num(ca[v].area)) ? num(ca[v].area) : 0,
      })));
    }
    if (system === "boneDensity") {
      const v = boneHu.trim() ? Number(boneHu.replace(",", ".")) : null;
      return boneDensity(Number.isFinite(v) ? v : null);
    }
    if (system === "cxr") {
      const c = cxrCardiac.trim() ? Number(cxrCardiac.replace(",", ".")) : null;
      const t = cxrThoracic.trim() ? Number(cxrThoracic.replace(",", ".")) : null;
      return cxrCardiothoracicRatio(
        c !== null && Number.isFinite(c) ? c : null,
        t !== null && Number.isFinite(t) ? t : null,
      );
    }
    return acrDensity(dens);
  }, [system, lrSolid, lrPartSolid, lrNonsolid, lrCalc, lrSusp, tiComp, tiEcho, tiShape, tiMargin, tiFoci, biCat, piZone, piT2, piDwi, piDce, dens, ca, boneHu, cxrCardiac, cxrThoracic, aspectsSet, aspectsComplete]);

  const qc = useMemo(() => {
    const ribs = cxrRibs.trim() ? Number(cxrRibs) : null;
    const rot = cxrRot.trim() ? Number(cxrRot.replace(",", ".")) : null;
    return cxrQuality({
      anteriorRibs: ribs !== null && Number.isFinite(ribs) ? ribs : null,
      rotationMm: rot !== null && Number.isFinite(rot) ? rot : null,
      penetrationAdequate: cxrPen,
      projection: cxrProj,
    });
  }, [cxrRibs, cxrRot, cxrPen, cxrProj]);

  const meta = scoreSystem(system);
  const canTask = result.followUpDays !== null || result.tissueSampling;

  const toggleFoci = (f: string) =>
    setTiFoci((cur) => (cur.includes(f) ? cur.filter((x) => x !== f) : [...cur, f]));

  return (
    <div className="rounded-lg border border-[var(--t34)] bg-[var(--t05)] p-3 text-xs text-[var(--sl300)]">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-bold text-[var(--sl200)]">📊 Yapılandırılmış skor</span>
        <select value={system} onChange={(e) => setSystem(e.target.value as ScoreSystemId)} aria-label="Skor sistemi" className={sel}>
          {candidates.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
        </select>
        <span className="text-[10px] text-[var(--sl500)]">{meta.source}</span>
      </div>

      <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-2 sm:grid-cols-3 md:grid-cols-4">
        {system === "lungRads" && (
          <>
            <label className={lbl}>Solid nodül çapı (mm)
              <input className={num} inputMode="decimal" placeholder="örn. 7" value={lrSolid} onChange={(e) => setLrSolid(e.target.value)} />
            </label>
            <label className={lbl}>Kısmi solid komponent (mm)
              <input className={num} inputMode="decimal" placeholder="opsiyonel" value={lrPartSolid} onChange={(e) => setLrPartSolid(e.target.value)} />
            </label>
            <label className={lbl}>Non-solid boyut (mm)
              <input className={num} inputMode="decimal" placeholder="opsiyonel" value={lrNonsolid} onChange={(e) => setLrNonsolid(e.target.value)} />
            </label>
            <label className={lbl}>Kalsifikasyon
              <select className={sel} value={lrCalc} onChange={(e) => setLrCalc(e.target.value)}>
                <option value="none">yok / endşeli</option>
                <option value="benign">benign görünümlü</option>
                <option value="malignant">malign</option>
              </select>
            </label>
            <label className="col-span-2 flex items-center gap-2 self-end pb-1">
              <input type="checkbox" checked={lrSusp} onChange={(e) => setLrSusp(e.target.checked)} />
              Şüpheli özellik (spikülasyon / büyüme / kavitasyon)
            </label>
          </>
        )}

        {system === "tiRads" && (
          <>
            <label className={lbl}>Kompozisyon
              <select className={sel} value={tiComp} onChange={(e) => setTiComp(e.target.value)}>
                <option value="cystic">kistik / tamamen kistik</option>
                <option value="spongiform">spongiform</option>
                <option value="mixed">karma kistik-solid</option>
                <option value="solid">solid / hemen hemen solid</option>
              </select>
            </label>
            <label className={lbl}>Ekojenisite
              <select className={sel} value={tiEcho} onChange={(e) => setTiEcho(e.target.value)}>
                <option value="anechoic">anekojen</option>
                <option value="hyperIso">hiper/izojen</option>
                <option value="hypoechoic">hipoekojen</option>
                <option value="veryHypoechoic">çok hipoekojen</option>
              </select>
            </label>
            <label className={lbl}>Şekil
              <select className={sel} value={tiShape} onChange={(e) => setTiShape(e.target.value)}>
                <option value="wider">genişlik &gt; yükseklik</option>
                <option value="taller">yükseklik &gt; genişlik</option>
              </select>
            </label>
            <label className={lbl}>Sınır
              <select className={sel} value={tiMargin} onChange={(e) => setTiMargin(e.target.value)}>
                <option value="smooth">düzgün</option>
                <option value="illDefined">belirsiz</option>
                <option value="lobulated">lobüle/düzensiz</option>
                <option value="extrathyroidal">ekstratiroidal yayılım</option>
              </select>
            </label>
            <div className="col-span-2 sm:col-span-3 md:col-span-4">
              <span className={lbl}>Ekojenik fokus(lar)</span>
              <div className="mt-1 flex flex-wrap gap-2">
                {(["none", "cometTail", "macrocalc", "rim", "punctate"] as const).map((f) => {
                  const names: Record<string, string> = { none: "yok", cometTail: "kuyruk", macrocalc: "makrokals.", rim: "rim", punctate: "punctate" };
                  const on = tiFoci.includes(f);
                  return (
                    <button key={f} type="button" onClick={() => toggleFoci(f)} className={`cursor-pointer rounded border px-2 py-1 text-[11px] ${on ? "border-cyan-400/60 bg-cyan-400/15 text-[var(--ac-cyan200)]" : "border-[var(--t34)] text-[var(--sl400)] hover:bg-[var(--t17)]"}`}>{names[f]}</button>
                  );
                })}
              </div>
            </div>
          </>
        )}

        {system === "biRads" && (
          <>
            <label className={lbl}>BI-RADS kategorisi
              <select className={sel} value={biCat} onChange={(e) => setBiCat(e.target.value)}>
                {["0", "1", "2", "3", "4A", "4B", "4C", "5", "6"].map((c) => <option key={c} value={c}>BI-RADS {c}</option>)}
              </select>
            </label>
            <div className="col-span-2 mt-1 space-y-1.5 rounded border border-[var(--t30)] bg-[var(--t05)] p-2 sm:col-span-3 md:col-span-4" data-testid="birads-lexicon">
              <div className="flex flex-wrap items-center gap-2">
                <b className="text-[11px] text-[var(--sl200)]">BI-RADS sözlüğü</b>
                <span className="text-[10px] text-[var(--sl500)]">tanımlayıcılar standart terimlerle cümleye dönüşür; kategoriyi hekim seçer</span>
              </div>
              <div className="grid gap-1.5 sm:grid-cols-2 md:grid-cols-3">
                <label className={lbl}>Konum
                  <input className={num} value={biLoc} onChange={(e) => setBiLoc(e.target.value)} placeholder="sağ meme üst dış kadran" maxLength={80} />
                </label>
                <label className={lbl}>Boyut (mm)
                  <input className={num} inputMode="decimal" value={biSize} onChange={(e) => setBiSize(e.target.value)} placeholder="14" />
                </label>
                <label className={lbl}>Kalsifikasyon
                  <select className={sel} value={biCalc} onChange={(e) => setBiCalc(e.target.value as CalcType | "")}>
                    <option value="">yok</option>
                    {Object.entries(CALC_TYPES).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
                  </select>
                </label>
                <label className={lbl}>Kitle şekli
                  <select className={sel} value={biShape} onChange={(e) => setBiShape(e.target.value as MassShape | "")}>
                    <option value="">yok</option>
                    {Object.entries(MASS_SHAPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </select>
                </label>
                <label className={lbl}>Kenar
                  <select className={sel} value={biMargin} onChange={(e) => setBiMargin(e.target.value as MassMargin | "")}>
                    <option value="">yok</option>
                    {Object.entries(MASS_MARGINS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </select>
                </label>
                <label className={lbl}>Dansite
                  <select className={sel} value={biDensity} onChange={(e) => setBiDensity(e.target.value as MassDensity | "")}>
                    <option value="">yok</option>
                    {Object.entries(MASS_DENSITIES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </select>
                </label>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {Object.entries(ASSOCIATED_FEATURES).map(([k, label]) => {
                  const on = biAssoc.includes(k as Associated);
                  return (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setBiAssoc((cur) => (on ? cur.filter((x) => x !== (k as Associated)) : [...cur, k as Associated]))}
                      className={`cursor-pointer rounded border px-2 py-0.5 text-[10.5px] ${on ? "border-cyan-400/60 bg-cyan-400/15 text-[var(--ac-cyan200)]" : "border-[var(--t34)] text-[var(--sl400)] hover:bg-[var(--t17)]"}`}
                    >{label}</button>
                  );
                })}
              </div>
              {(() => {
                const input = {
                  location: biLoc, sizeMm: biSize.trim() ? Number(biSize.replace(",", ".")) : null,
                  mass: biShape || biMargin || biDensity ? { shape: biShape || undefined, margin: biMargin || undefined, density: biDensity || undefined } : null,
                  calc: biCalc || null, associated: biAssoc, category: biCat,
                };
                const r = composeBiradsLexicon(input);
                return (
                  <div className="space-y-1">
                    <div className="text-[11px] leading-relaxed text-[var(--sl200)]">
                      {r.sentence || "Tanımlayıcı seçilmedi."} <b className="text-[var(--ac-cyan200)]">BI-RADS {biCat}</b>
                      {r.management && <span className="text-[var(--sl300)]"> — {r.management}</span>}
                    </div>
                    {r.warnings.length > 0 && (
                      <ul className="list-disc pl-4 text-[10.5px] text-[var(--ac-amber300)]">
                        {r.warnings.map((w) => <li key={w}>{w}</li>)}
                      </ul>
                    )}
                    <button
                      type="button"
                      onClick={() => onApply(biradsReportLine(input))}
                      className="cursor-pointer rounded border border-cyan-400/40 bg-cyan-400/10 px-2 py-1 text-[11px] font-bold text-[var(--ac-cyan200)] hover:bg-cyan-400/20"
                    >BI-RADS sözlük satırını rapora ekle</button>
                    <div className="text-[10px] text-[var(--sl500)]">Sözlük özetidir; mamografi + US + klinik birleşimi ve hekim doğrulaması gerekir. Kategori bu panelde atanmaz.</div>
                  </div>
                );
              })()}
            </div>
          </>
        )}

        {system === "piRads" && (
          <>
            <label className={lbl}>Zon
              <select className={sel} value={piZone} onChange={(e) => setPiZone(e.target.value as "TZ" | "PZ")}>
                <option value="TZ">geçiş zonu (TZ)</option>
                <option value="PZ">periferal zon (PZ)</option>
              </select>
            </label>
            <label className={lbl}>T2 puanı (1–5)
              <input className={num} inputMode="numeric" value={piT2} onChange={(e) => setPiT2(e.target.value)} />
            </label>
            <label className={lbl}>DWI puanı (1–5)
              <input className={num} inputMode="numeric" value={piDwi} onChange={(e) => setPiDwi(e.target.value)} />
            </label>
            <label className="flex items-center gap-2 self-end pb-1">
              <input type="checkbox" checked={piDce} onChange={(e) => setPiDce(e.target.checked)} />
              DCE pozitif
            </label>
          </>
        )}

        {system === "aspects" && (
          <div className="col-span-2 sm:col-span-3 md:col-span-4">
            <span className={lbl}>Anormal bulgu verilen bölgeler (işaretleyin)</span>
            <div className="mt-1 flex flex-wrap gap-1.5">
              {ASPECTS_REGIONS.map((r) => {
                const on = aspectsSet.includes(r);
                return (
                  <button key={r} type="button" onClick={() => setAspectsSet((cur) => (on ? cur.filter((x) => x !== r) : [...cur, r]))} className={`cursor-pointer rounded border px-2 py-1 text-[11px] ${on ? "border-rose-400/60 bg-rose-400/15 text-[var(--ac-rose200)]" : "border-[var(--t34)] text-[var(--sl400)] hover:bg-[var(--t17)]"}`}>{ASPECTS_LABELS[r]}</button>
                );
              })}
            </div>
            <label className="mt-1 flex items-center gap-2 text-[11px] text-[var(--sl400)]">
              <input type="checkbox" checked={aspectsComplete} onChange={(e) => setAspectsComplete(e.target.checked)} />
              On bölgenin tamamını değerlendirdim (işaretsiz bölgeler normal kabul edilir)
            </label>
            {!aspectsComplete && (
              <p className="mt-1 rounded border border-amber-400/40 bg-amber-400/10 px-2 py-1 text-[10.5px] text-[var(--ac-amber200)]">
                Skor <b>kesinleşmedi</b>: değerlendirilmemiş bölge normal sayılmaz. Tamamlamadan ASPECTS raporlanmamalıdır.
              </p>
            )}
            {aspectsMsg && <p className="mt-1 whitespace-pre-wrap rounded bg-[var(--t10)] p-2 text-[10px] text-[var(--sl300)]">{aspectsMsg}</p>}
            <div className="mt-1 flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="cursor-pointer rounded border border-cyan-400/40 px-2 py-0.5 text-[11px] font-bold text-[var(--ac-cyan200)] hover:bg-cyan-400/10"
                onClick={() => {
                  const assessed = aspectsComplete ? ASPECTS_REGIONS : [];
                  const a = aspectsAssessment(aspectsSet, assessed);
                  setAspectsMsg(a.text);
                  onApply(a.text);
                }}
              >🧠 ASPECTS metnini ekle</button>
              <button
                type="button"
                className="cursor-pointer rounded border border-emerald-400/40 px-2 py-0.5 text-[11px] font-bold text-[var(--ac-emerald300)] hover:bg-emerald-400/10"
                onClick={async () => {
                  setAspectsMsg("Sunucuya gönderiliyor…");
                  try {
                    const r = await apiFetch("/api/stroke/aspects", {
                      method: "POST", headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ abnormal: aspectsSet, assessed: aspectsComplete ? ASPECTS_REGIONS : [] }),
                    });
                    const d = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string; assessment?: { text: string; score: number | null } };
                    if (!r.ok || !d.ok || !d.assessment) { setAspectsMsg(d.error ?? `Sunucu hatası (${r.status})`); return; }
                    setAspectsMsg(`${d.assessment.text}\n— Denetim zincirine yazıldı (stroke.aspects).`);
                  } catch { setAspectsMsg("Ağ hatası — değerlendirme kaydedilemedi."); }
                }}
              >🗂 Denetime yaz</button>
              <span className="text-[10px] text-[var(--sl500)]">
                {(Object.keys(ASPECTS_TERRITORY_LABELS) as (keyof typeof ASPECTS_TERRITORY_LABELS)[])
                  .map((k) => `${ASPECTS_TERRITORY_LABELS[k]}: ${ASPECTS_REGIONS.filter((r) => ASPECTS_TERRITORY[r] === k && aspectsSet.includes(r)).length}/${ASPECTS_REGIONS.filter((r) => ASPECTS_TERRITORY[r] === k).length}`)
                  .join(" · ")}
              </span>
            </div>
          </div>
        )}

        {system === "aspects" && (
          <div className="col-span-2 sm:col-span-3 md:col-span-4">
            <span className={lbl}>CTP perfüzyon (isteğe bağlı · kesilmiş SVD dekonvolüsyonu)</span>
            <textarea
              aria-label="CTP eğrileri"
              value={ctpText}
              onChange={(e) => setCtpText(e.target.value)}
              rows={3}
              placeholder={"satır başına bir bölge:  ad | t1,t2,… | HU1,HU2,… | [voksel]\nAIF | 0,1,2,3 | 40,120,300,180\nCore | 0,1,2,3 | 20,45,60,50 | 1200"}
              className="mt-1 w-full rounded border border-[var(--t34)] bg-[var(--t17)] px-2 py-1 font-mono text-[11px] text-[var(--sl200)]"
            />
            <div className="mt-1 flex flex-wrap items-center gap-2 text-[10.5px] text-[var(--sl400)]">
              <span>Voksel boyutu (mm, isteğe bağlı):</span>
              <input aria-label="Piksel aralığı X (mm)" inputMode="decimal" value={ctpSx} onChange={(e) => setCtpSx(e.target.value)} placeholder="x" className="w-12 rounded border border-[var(--t34)] bg-[var(--t17)] px-1 py-0.5 text-[var(--sl200)]" />
              <input aria-label="Piksel aralığı Y (mm)" inputMode="decimal" value={ctpSy} onChange={(e) => setCtpSy(e.target.value)} placeholder="y" className="w-12 rounded border border-[var(--t34)] bg-[var(--t17)] px-1 py-0.5 text-[var(--sl200)]" />
              <input aria-label="Kesit kalınlığı (mm)" inputMode="decimal" value={ctpTz} onChange={(e) => setCtpTz(e.target.value)} placeholder="kesit" className="w-16 rounded border border-[var(--t34)] bg-[var(--t17)] px-1 py-0.5 text-[var(--sl200)]" />
              <span className="text-[10px] text-[var(--sl500)]">Boş bırakılırsa hacim mL hesaplanmaz.</span>
            </div>
            <div className="mt-1 flex items-center gap-2">
              <button
                type="button"
                className="cursor-pointer rounded border border-cyan-400/40 px-2 py-0.5 text-[11px] font-bold text-[var(--ac-cyan200)] hover:bg-cyan-400/10"
                onClick={() => {
                  const curves = parseCtpCurves(ctpText);
                  const s = ctpSvdSummary(curves);
                  if (!s) { setCtpMsg("Geçerli AIF ve pozitif doku referansı olan en az iki eğri gerekir (ad | zaman | değer)."); return; }
                  const text = ctpSvdText(s);
                  setCtpMsg(text);
                  onApply(text);
                  if ((s.coreIndices.length > 0 || s.penumbraIndices.length > 0) && onCreateTask) {
                    void onCreateTask({ message: `CTP: core-penumbra adayı — ${text.slice(0, 160)}`, intervalDays: 2, severity: s.coreIndices.length > 0 ? "kritik" : "yuksek" });
                  }
                }}
              >🧠 CTP çöz (core/penumbra)</button>
              <button
                type="button"
                className="cursor-pointer rounded border border-emerald-400/40 px-2 py-0.5 text-[11px] font-bold text-[var(--ac-emerald300)] hover:bg-emerald-400/10"
                onClick={async () => {
                  const regions = parseCtpRegions(ctpText);
                  if (regions.length < 2) { setCtpMsg("En az iki geçerli bölge gerekir (ad | zaman | HU | voksel)."); return; }
                  const num = (v: string) => { const n = Number(v.replace(",", ".")); return Number.isFinite(n) && n > 0 ? n : null; };
                  const sx = num(ctpSx); const sy = num(ctpSy); const tz = num(ctpTz);
                  setCtpMsg("Sunucuda hesaplanıyor…");
                  try {
                    const r = await apiFetch("/api/stroke/perfusion", {
                      method: "POST", headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({
                        regions: regions.map((x) => ({ label: x.label, voxels: x.voxels, curve: x.curve })),
                        ...(sx && sy ? { pixelSpacingMm: [sx, sy] } : {}),
                        ...(tz ? { sliceThicknessMm: tz } : {}),
                      }),
                    });
                    const d = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string; text?: string; aif?: { label: string } };
                    if (!r.ok || !d.ok || !d.text) { setCtpMsg(d.error ?? `Sunucu hatası (${r.status})`); return; }
                    const text = `${d.text}\nAIF: ${d.aif?.label ?? "-"} · sunucu hesabı, denetim zincirine yazıldı (stroke.perfusion).`;
                    setCtpMsg(text);
                    onApply(text);
                  } catch { setCtpMsg("Ağ hatası — sunucu hesabı yapılamadı."); }
                }}
              >🗂 Sunucuda hesapla + denetime yaz</button>
              <span className="text-[10px] text-[var(--sl500)]">Rölatif CBF/CBV/MTT/Tmax; dekonvolüsyon. Klinik karar aracı değildir.</span>
            </div>
            {ctpMsg && <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap rounded bg-[var(--t10)] p-2 text-[10px] text-[var(--sl300)]">{ctpMsg}</pre>}
          </div>
        )}

        {system === "acrDensity" && (
          <label className={lbl}>Meme yoğunluğu (ACR)
            <select className={sel} value={dens} onChange={(e) => setDens(e.target.value as "a" | "b" | "c" | "d")}>
              <option value="a">a — neredeyse tamamen yağlı</option>
              <option value="b">b — dağınık fibroglandüler</option>
              <option value="c">c — heterojen yoğun</option>
              <option value="d">d — son derece yoğun</option>
            </select>
          </label>
        )}

        {system === "agatston" && (
          <>
            <div className="col-span-2 flex items-center justify-between sm:col-span-3 md:col-span-4">
              <span className={lbl}>Damarlardaki kalsifikasyonlar (en yüksek HU / alan mm²)</span>
              <span className="text-[10px] text-[var(--sl500)]">Skor eşiği: ≥130 HU ve alan ≥1 mm²</span>
            </div>
            {CALCIUM_VESSELS.map((v) => (
              <div key={v} className="col-span-2 flex items-end gap-2 sm:col-span-1">
                <span className="pb-1 font-mono text-[11px] font-bold text-[var(--ac-cyan300)]">{v}</span>
                <label className="flex-1 text-[10px] text-[var(--sl500)]">peck HU
                  <input className={num} inputMode="decimal" placeholder="HU" value={ca[v].hu} onChange={(e) => setCa({ ...ca, [v]: { ...ca[v], hu: e.target.value } })} />
                </label>
                <label className="flex-1 text-[10px] text-[var(--sl500)]">alan mm²
                  <input className={num} inputMode="decimal" placeholder="mm²" value={ca[v].area} onChange={(e) => setCa({ ...ca, [v]: { ...ca[v], area: e.target.value } })} />
                </label>
              </div>
            ))}
          </>
        )}

        {system === "boneDensity" && (
          <label className={lbl}>L1–L4 trabeküler ortalama HU
            <input className={num} inputMode="decimal" placeholder="örn. 145" value={boneHu} onChange={(e) => setBoneHu(e.target.value)} />
          </label>
        )}

        {system === "cxr" && (
          <>
            <label className={lbl}>Projeksiyon (otomatik/manuel)
              <select className={sel} value={cxrProj} onChange={(e) => setCxrProj(e.target.value as CxrProjection)}>
                {(["belirsiz", "PA", "AP", "yandan"] as const).map((v) => <option key={v} value={v}>{v}</option>)}
              </select>
            </label>
            <label className={lbl}>Görünen ön kosta sayısı
              <input className={num} inputMode="numeric" placeholder="örn. 7" value={cxrRibs} onChange={(e) => setCxrRibs(e.target.value)} />
            </label>
            <label className={lbl}>Medial klavya rotasyon farkı (mm)
              <input className={num} inputMode="decimal" placeholder="örn. 10" value={cxrRot} onChange={(e) => setCxrRot(e.target.value)} />
            </label>
            <label className={`${lbl} self-end`}>Penetrasyon yeterli
              <select className={sel} value={cxrPen === null ? "" : String(cxrPen)} onChange={(e) => setCxrPen(e.target.value === "" ? null : e.target.value === "true")}>
                <option value="">bilinmiyor</option>
                <option value="true">evet</option>
                <option value="false">hayır</option>
              </select>
            </label>
            <div className="col-span-2 flex flex-wrap items-center gap-2 sm:col-span-3 md:col-span-4">
              <span className="text-[10px] text-[var(--sl500)]">{qc.note.slice(0, 150)}{qc.note.length > 150 ? "…" : ""}</span>
              <button onClick={() => onApply(cxrQualityLine(qc))} className="cursor-pointer rounded border border-cyan-400/40 bg-cyan-400/10 px-2 py-1 text-[11px] font-bold text-[var(--ac-cyan200)] hover:bg-cyan-400/20">Teknik kalite satırını rapora ekle</button>
            </div>
            <span className="col-span-2 text-[10px] text-[var(--sl500)] sm:col-span-3 md:col-span-4">CTR ölçümleri için: en geniş kardiyal çap ve ria kostal ark çapı girin.</span>
          </>
        )}
      </div>

      <div className="mt-3 rounded border border-[var(--t34)] bg-[var(--t10)] p-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded bg-cyan-400/15 px-2 py-0.5 font-mono text-[11px] font-bold text-[var(--ac-cyan200)]">{result.label}</span>
          <span className="text-[10px] text-[var(--sl500)]">{result.basis}</span>
        </div>
        {system === "agatston" && "total" in result && (
          <p className="mt-1 font-mono text-[10px] text-[var(--sl400)]">
            Toplam {(result as AgatstonResult).total} · {Object.entries((result as AgatstonResult).perVessel).map(([v, n]) => `${v} ${n}`).join(" / ") || "damarsal skor yok"} · atlanan lezyon {(result as AgatstonResult).ignored}
          </p>
        )}
        <p className="mt-1 text-[11px] leading-relaxed text-[var(--sl300)]">{result.advice}</p>
        <p className="mt-1 text-[9.5px] italic text-[var(--sl500)]">{meta.disclaimer}</p>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button type="button" onClick={() => onApply(scoreToText(result))} className="cursor-pointer rounded border border-cyan-400/40 px-2 py-1 font-bold text-[var(--ac-cyan200)] hover:bg-cyan-400/10">
          Rapor metnine ekle
        </button>
        {canTask && onCreateTask && (
          <button
            type="button"
            onClick={() => void onCreateTask({ message: `${meta.title}: ${result.label} — ${result.advice}`, intervalDays: result.followUpDays, severity: result.tissueSampling ? "yuksek" : "orta" })}
            className="cursor-pointer rounded border border-emerald-400/40 px-2 py-1 font-bold text-[var(--ac-emerald200)] hover:bg-emerald-400/10"
          >
            {result.tissueSampling ? "🔬 Biyopsi/takip görevi oluştur" : "🗓 Takip görevi oluştur"}
          </button>
        )}
      </div>
    </div>
  );
}
