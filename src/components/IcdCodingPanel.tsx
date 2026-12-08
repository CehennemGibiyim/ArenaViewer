"use client";

/**
 * Kurum kodlama veritabanı yönetim ekranı (d-icd).
 *
 * Yönetim → «Kodlama (ICD-10)». İki bölüm: (1) kurumun kendi ICD-10 kısa
 * listesi, (2) kurumun kendi uygunluk kuralları (ACR benzeri 1–9 puan).
 * Rapor ekranı bu veriyi öneri listesine ve istem uygunluğuna katar.
 *
 * Dürüst sınır: öneriler **kesin kodlama değildir** (hekim onayı zorunlu) ve
 * ACR/ICD tam tabloları lisanslı olduğu için kopyalanmaz — kurum kendi
 * girdilerini yönetir. Yazmalar denetime sayı olarak düşer.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { apiFetch } from "@/lib/csrfClient";
import {
  ICD_APPROX_LABEL, ICD_LICENCE_NOTE, MAX_ICD_LABEL, MAX_ICD_TERM, MAX_ICD_TERMS,
  MAX_RULE_NOTE, MAX_SCORE, MIN_SCORE,
  groupIcdEntries, groupRules, icdCatalogSummary, suggestIcdWithInstitution,
  type InstitutionAppropriatenessRule, type InstitutionIcdCatalog, type InstitutionIcdEntry,
} from "@/lib/icdCatalog";
import { CATALOG_MODALITIES } from "@/lib/indicationCatalog";
import { appropriatenessFor } from "@/lib/icd10";
import { rulesForScoring } from "@/lib/icdCatalog";

interface Props {
  onFlash: (message: string) => void;
}

const card = "rounded-xl border border-[var(--t30)] bg-[var(--t06)] p-4";
const input = "rounded-lg border border-[var(--t30)] bg-[var(--t10)] px-2.5 py-1.5 text-xs text-[var(--sl100)] focus:border-cyan-400/50 focus:outline-none";
const btn = "cursor-pointer rounded-lg px-3 py-1.5 text-xs font-bold";

type Payload = Partial<InstitutionIcdCatalog> & { summary?: string; dropped?: number; error?: string };

export default function IcdCodingPanel({ onFlash }: Props) {
  const [catalog, setCatalog] = useState<InstitutionIcdCatalog>({ entries: [], rules: [] });
  const [summary, setSummary] = useState(icdCatalogSummary({ entries: [], rules: [] }));
  const [dropped, setDropped] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  // Kod formu
  const [code, setCode] = useState("");
  const [label, setLabel] = useState("");
  const [terms, setTerms] = useState("");
  // Kural formu
  const [ruleModality, setRuleModality] = useState<string>("CT");
  const [ruleBodyPart, setRuleBodyPart] = useState("");
  const [ruleTerms, setRuleTerms] = useState("");
  const [ruleScore, setRuleScore] = useState(7);
  const [ruleNote, setRuleNote] = useState("");
  // Önizleme metni
  const [sample, setSample] = useState("Distal radius kırığı; düşme sonrası ağrı");

  const apply = (data: Payload) => {
    const next: InstitutionIcdCatalog = {
      entries: Array.isArray(data.entries) ? data.entries : catalog.entries,
      rules: Array.isArray(data.rules) ? data.rules : catalog.rules,
    };
    setCatalog(next);
    setSummary(data.summary ?? icdCatalogSummary(next));
    if (typeof data.dropped === "number") setDropped(data.dropped);
  };

  const load = useCallback(async () => {
    setErr("");
    const r = await apiFetch("/api/templates/icd");
    const data = (await r.json().catch(() => ({}))) as Payload;
    if (!r.ok) { setErr(data.error ?? "Kodlama veritabanı okunamadı."); return; }
    apply(data);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { void Promise.resolve().then(load); }, [load]);

  const addEntry = async () => {
    setBusy(true); setErr("");
    const r = await apiFetch("/api/templates/icd", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "entry", code, label, terms }),
    });
    const data = (await r.json().catch(() => ({}))) as Payload;
    setBusy(false);
    if (!r.ok) { setErr(data.error ?? "Kod eklenemedi."); return; }
    apply(data);
    setCode(""); setLabel(""); setTerms("");
    onFlash("Kurum kodu eklendi (öneri listesinde önce görünür).");
  };

  const addRule = async () => {
    setBusy(true); setErr("");
    const r = await apiFetch("/api/templates/icd", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kind: "rule", modality: ruleModality, bodyPart: ruleBodyPart,
        terms: ruleTerms, score: Number(ruleScore), note: ruleNote,
      }),
    });
    const data = (await r.json().catch(() => ({}))) as Payload;
    setBusy(false);
    if (!r.ok) { setErr(data.error ?? "Kural eklenemedi."); return; }
    apply(data);
    setRuleTerms(""); setRuleNote("");
    onFlash("Uygunluk kuralı eklendi (puan yalnız eşleşmede gösterilir).");
  };

  const remove = async (kind: "entry" | "rule", body: Record<string, unknown>) => {
    setBusy(true); setErr("");
    const r = await apiFetch("/api/templates/icd", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind, ...body }),
    });
    const data = (await r.json().catch(() => ({}))) as Payload;
    setBusy(false);
    if (!r.ok) { setErr(data.error ?? "Kayıt silinemedi."); return; }
    apply(data);
    onFlash(kind === "rule" ? "Uygunluk kuralı silindi." : "Kurum kodu silindi.");
  };

  const codeGroups = useMemo(() => groupIcdEntries(catalog.entries), [catalog.entries]);
  const ruleGroups = useMemo(() => groupRules(catalog.rules), [catalog.rules]);
  const preview = useMemo(
    () => suggestIcdWithInstitution(sample, catalog.entries, 5),
    [sample, catalog.entries],
  );
  const previewRule = useMemo(
    () => appropriatenessFor(ruleModality, ruleBodyPart, ruleTerms || sample, { institutionRules: rulesForScoring(catalog.rules) }),
    [ruleModality, ruleBodyPart, ruleTerms, sample, catalog.rules],
  );

  return (
    <div className="space-y-3" data-testid="icd-coding">
      <div className={`${card} flex flex-wrap items-center gap-2`}>
        <b className="text-sm text-[var(--sl100)]">Kodlama · kurum ICD-10 listesi ve uygunluk kuralları</b>
        <span className="text-[11px] text-[var(--sl500)]">rapor ekranındaki yaklaşık eşlemeyi ve istem uygunluk puanını genişletir</span>
        <button className={`${btn} ml-auto border border-[var(--sl500)]/40 text-[var(--sl300)]`} onClick={() => void load()}>↻ Yenile</button>
      </div>

      <div className={card}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <b className="text-xs text-[var(--sl200)]">Veritabanı durumu</b>
          <span className="text-[10.5px] text-[var(--sl500)]">
            kod etiketi ≤ {MAX_ICD_LABEL} · terim ≤ {MAX_ICD_TERM} · kod başına ≤ {MAX_ICD_TERMS} terim · puan {MIN_SCORE}–{MAX_SCORE}
          </span>
        </div>
        <div className="mt-1 text-[11px] text-[var(--sl300)]" data-testid="icd-summary">{summary}</div>
        {dropped > 0 && (
          <div className="mt-1 rounded border border-amber-400/40 bg-amber-400/10 px-2 py-1 text-[10.5px] text-[var(--ac-amber200)]">
            {dropped} bozuk satır okunurken atlandı (kod/etiket/terim/puan). Öneriye ve puana girmez.
          </div>
        )}
        {err && <div className="mt-2 rounded border border-rose-400/40 bg-rose-400/10 px-2 py-1 text-[10.5px] text-[var(--ac-rose300)]">{err}</div>}
      </div>

      <div className={`${card} space-y-2`}>
        <b className="text-xs text-[var(--sl200)]">Yeni kod</b>
        <div className="flex flex-wrap items-end gap-2 text-[10.5px] text-[var(--sl500)]">
          <label>Kod
            <input className={`${input} mt-0.5 block w-28 font-mono`} value={code} maxLength={10} placeholder="S52.5" onChange={(e) => setCode(e.target.value)} />
          </label>
          <label className="min-w-[200px] flex-1">Tanı etiketi
            <input className={`${input} mt-0.5 block w-full`} value={label} maxLength={MAX_ICD_LABEL} placeholder="Radius distali kırığı" onChange={(e) => setLabel(e.target.value)} />
          </label>
          <label className="min-w-[240px] flex-1">Eşleme terimleri (virgülle)
            <input className={`${input} mt-0.5 block w-full`} value={terms} placeholder="distal radius, radius kırığı" onChange={(e) => setTerms(e.target.value)} />
          </label>
          <button className={`${btn} border border-cyan-400/50 text-[var(--ac-cyan200)] hover:bg-cyan-400/10 disabled:opacity-50`} disabled={busy || !code.trim() || !label.trim() || !terms.trim()} onClick={() => void addEntry()}>+ Kod ekle</button>
        </div>
        <p className="text-[10px] text-[var(--sl500)]">Terimler <b>düz metindir</b> (regex değil); Türkçe harf sınırıyla aranır, rapor metniyle eşleşince önerilir.</p>
      </div>

      <div className={`${card} space-y-2`}>
        <b className="text-xs text-[var(--sl200)]">Yeni uygunluk kuralı</b>
        <div className="flex flex-wrap items-end gap-2 text-[10.5px] text-[var(--sl500)]">
          <label>Modalite
            <select className={`${input} mt-0.5 block`} value={ruleModality} onChange={(e) => setRuleModality(e.target.value)}>
              {CATALOG_MODALITIES.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          </label>
          <label>Bölge (DICOM, boş = genel)
            <input className={`${input} mt-0.5 block w-32`} value={ruleBodyPart} maxLength={40} placeholder="TORAKS" onChange={(e) => setRuleBodyPart(e.target.value)} />
          </label>
          <label>Puan ({MIN_SCORE}–{MAX_SCORE})
            <input type="number" min={MIN_SCORE} max={MAX_SCORE} className={`${input} mt-0.5 block w-20`} value={ruleScore} onChange={(e) => setRuleScore(Number(e.target.value))} />
          </label>
          <label className="min-w-[220px] flex-1">Endikasyon terimleri (virgülle)
            <input className={`${input} mt-0.5 block w-full`} value={ruleTerms} placeholder="pnömotoraks, travma" onChange={(e) => setRuleTerms(e.target.value)} />
          </label>
          <label className="min-w-[220px] flex-1">Gerekçe (isteğe bağlı)
            <input className={`${input} mt-0.5 block w-full`} value={ruleNote} maxLength={MAX_RULE_NOTE} placeholder="Travma sonrası toraks BT" onChange={(e) => setRuleNote(e.target.value)} />
          </label>
          <button className={`${btn} border border-cyan-400/50 text-[var(--ac-cyan200)] hover:bg-cyan-400/10 disabled:opacity-50`} disabled={busy || !ruleTerms.trim()} onClick={() => void addRule()}>+ Kural ekle</button>
        </div>
        <p className="text-[10px] text-[var(--sl500)]">
          Yerleşik kural önizlemesi: {previewRule.score == null ? "eşleşme yok" : `${previewRule.score}/9 · ${previewRule.source === "kurum" ? "kurum kuralı" : "yerleşik kural"}`}
          {" "}— {previewRule.note}
        </p>
      </div>

      <div className={card}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <b className="text-xs text-[var(--sl200)]">Öneri önizlemesi</b>
          <span className="text-[10.5px] text-[var(--sl500)]">kurum kodları (*) önce, yerleşik yaklaşık eşleme sonra</span>
        </div>
        <textarea className={`${input} mt-1 w-full`} rows={2} value={sample} onChange={(e) => setSample(e.target.value)} aria-label="Örnek rapor metni" />
        <div className="mt-1 flex flex-wrap gap-1" data-testid="icd-preview">
          {preview.length === 0
            ? <span className="text-[10.5px] text-[var(--sl500)]">Metinde eşleşme yok (uydurma öneri üretilmez).</span>
            : preview.map((p) => (
              <span key={`${p.source}:${p.code}:${p.label}`} className="rounded border border-[var(--t34)] px-1.5 py-0.5 text-[10.5px] text-[var(--sl300)]">
                {p.source === "kurum" ? "◆ " : ""}{p.code} · {p.label}
              </span>
            ))}
        </div>
      </div>

      <div className={`${card} space-y-2`}>
        <b className="text-xs text-[var(--sl200)]">Kurum kodları</b>
        {codeGroups.length === 0 && <div className="text-[10.5px] text-[var(--sl500)]">Henüz kurum kodu yok; yalnız yerleşik yaklaşık eşleme kullanılıyor.</div>}
        {codeGroups.map((g) => (
          <div key={g.chapter} className="rounded border border-[var(--t25)] p-2">
            <div className="text-[10.5px] font-bold text-[var(--ac-cyan200)]">{g.chapter}</div>
            <ul className="mt-1 space-y-0.5">
              {g.items.map((e: InstitutionIcdEntry) => (
                <li key={`${e.code}|${e.label}`} className="flex items-center gap-2 text-[10.5px] text-[var(--sl300)]">
                  <span className="rounded border border-[var(--t30)] px-1 font-mono text-[9.5px] text-[var(--sl400)]">{e.code}</span>
                  <span className="flex-1">{e.label}</span>
                  <span className="max-w-[40%] truncate text-[9.5px] text-[var(--sl500)]" title={e.terms.join(", ")}>{e.terms.join(", ")}</span>
                  <button
                    className="cursor-pointer rounded border border-rose-400/40 px-1.5 text-[9.5px] text-[var(--ac-rose300)] hover:bg-rose-400/10 disabled:opacity-50"
                    disabled={busy}
                    aria-label={`${e.code} kodunu sil`}
                    onClick={() => void remove("entry", { code: e.code, label: e.label })}
                  >✕</button>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>

      <div className={`${card} space-y-2`}>
        <b className="text-xs text-[var(--sl200)]">Kurum uygunluk kuralları</b>
        {ruleGroups.length === 0 && <div className="text-[10.5px] text-[var(--sl500)]">Henüz kurum kuralı yok; yalnız yerleşik kurallar puanlar.</div>}
        {ruleGroups.map((g) => (
          <div key={g.modality} className="rounded border border-[var(--t25)] p-2">
            <div className="text-[10.5px] font-bold text-[var(--ac-cyan200)]">{g.modality}</div>
            <ul className="mt-1 space-y-0.5">
              {g.items.map((r: InstitutionAppropriatenessRule) => (
                <li key={`${r.bodyPart}|${r.score}|${r.note}|${r.terms.join("+")}`} className="flex items-center gap-2 text-[10.5px] text-[var(--sl300)]">
                  <span className="rounded border border-[var(--t30)] px-1 text-[9.5px] text-[var(--sl400)]">{r.bodyPart || "genel"}</span>
                  <span className="font-mono text-[10px] font-bold text-[var(--ac-cyan300)]">{r.score}/9</span>
                  <span className="flex-1 truncate" title={r.terms.join(", ")}>{r.note}</span>
                  <button
                    className="cursor-pointer rounded border border-rose-400/40 px-1.5 text-[9.5px] text-[var(--ac-rose300)] hover:bg-rose-400/10 disabled:opacity-50"
                    disabled={busy}
                    aria-label={`${r.modality} ${r.bodyPart || "genel"} kuralını sil`}
                    onClick={() => void remove("rule", { modality: r.modality, bodyPart: r.bodyPart, terms: r.terms, score: r.score, note: r.note })}
                  >✕</button>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>

      <div className="rounded-xl border border-amber-400/30 bg-amber-400/5 p-3 text-[10.5px] leading-relaxed text-[var(--ac-amber200)]">
        <b>{ICD_APPROX_LABEL}</b> {ICD_LICENCE_NOTE} Girişler kurum kapsamında saklanır; yazmalar denetime
        yalnız sayı ve modalite olarak yazılır (kod/etiket metni denetim kaydına kopyalanmaz).
      </div>
    </div>
  );
}
