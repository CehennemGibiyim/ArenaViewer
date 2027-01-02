"use client";

/**
 * Rapor gövdesinin çok dilli önizlemesi (i18n-report-body).
 *
 * **Makine çevirisi yok**: gövde metni yalnız kurumun hekim onaylı cümle tablosuyla
 * (`kaynak = karşılık`) değişir. Tabloda olmayan cümle kaynak dilde kalır ve
 * ekranda işaretlenir; kapsam %100 değilse belge "KISMİ çeviri" olarak sunulur.
 *
 * Bölüm başlıkları, tarih ve "ek bilgi yok" gibi şablon metinleri seçilen dilde
 * üretilir — bunlar tıbbi içerik değildir.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import {
  BODY_LANGS, BODY_LANG_LABELS, bodyStrings, localizedReportToText, localizeReport, parsePhraseTable,
  type BodyLang,
} from "@/lib/reportBodyI18n";
import {
  approvalStatus, phraseTableFingerprint, translationSourceHash,
  type TranslationApprovalRecord,
} from "@/lib/translationApproval";
import { apiFetch } from "@/lib/csrfClient";
import { useEscapeKey } from "@/lib/useEscapeKey";
import { useFocusTrap } from "@/lib/useFocusTrap";

export interface TranslationSource {
  /** Onay kaydı bu rapor için tutulur; yoksa onay UI'sı gizlenir. */
  reportId?: number;
  clinicalInfo?: string;
  technique?: string;
  findingsText: string;
  impression: string;
  recommendation: string;
  patientName: string;
  studyDate: string;
  modality: string;
  approved: boolean;
}

interface Props {
  source: TranslationSource;
  onClose: () => void;
}

const btn = "cursor-pointer rounded border border-[var(--t39)] px-2 py-0.5 hover:bg-[var(--t26)] disabled:cursor-not-allowed disabled:opacity-40";

export default function ReportTranslationModal({ source, onClose }: Props) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef);
  useEscapeKey(onClose);

  const [lang, setLang] = useState<BodyLang>("en");
  const langRef = useRef<BodyLang>("en");
  const [tableText, setTableText] = useState("");
  const [tableOpen, setTableOpen] = useState(false);
  const [copied, setCopied] = useState("");
  const fileRef = useRef<HTMLInputElement | null>(null);

  const table = useMemo(
    () => (tableText.trim() ? parsePhraseTable(tableText, { lang }) : null),
    [tableText, lang],
  );
  const localized = useMemo(
    () => localizeReport(
      { clinicalInfo: source.clinicalInfo, technique: source.technique, findingsText: source.findingsText, impression: source.impression, recommendation: source.recommendation },
      { lang, table },
    ),
    [source, lang, table],
  );
  const text = useMemo(
    () => localizedReportToText(localized, { patientName: source.patientName, studyDate: source.studyDate, modality: source.modality, approved: source.approved }),
    [localized, source],
  );

  // Hekim onayı (i18n-report-body): kayıt kaynak özeti + tablo parmak izine
  // bağlanır; biri değişirse onay geçersizleşir ve kopyalama kapanır.
  const tableHash = useMemo(() => phraseTableFingerprint(table), [table]);
  const sourceHash = useMemo(() => translationSourceHash(source), [source]);
  const [approval, setApproval] = useState<TranslationApprovalRecord | null>(null);
  const [approvalBusy, setApprovalBusy] = useState(false);
  const [approvalMsg, setApprovalMsg] = useState("");
  const status = approvalStatus(approval && approval.lang === lang ? approval : null, { sourceHash, tableHash });
  const copyBlocked = source.reportId != null && lang !== "tr" && status !== "gecerli";

  useEffect(() => {
    if (source.reportId == null || lang === "tr") return;
    let off = false;
    void apiFetch(`/api/reports/${source.reportId}/translation-approval?lang=${lang}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { approval?: TranslationApprovalRecord | null } | null) => { if (!off) setApproval(d?.approval ?? null); })
      .catch(() => { if (!off) setApproval(null); });
    return () => { off = true; };
  }, [source.reportId, lang]);

  const approve = async () => {
    if (source.reportId == null || lang === "tr") return;
    setApprovalBusy(true); setApprovalMsg("");
    try {
      const r = await apiFetch(`/api/reports/${source.reportId}/translation-approval`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lang, tableHash, state: localized.state, coverage: Math.round(localized.coverage) }),
      });
      const d = (await r.json().catch(() => ({}))) as { ok?: boolean; approval?: TranslationApprovalRecord; error?: string };
      if (!r.ok || !d.ok || !d.approval) throw new Error(d.error ?? "Onay kaydedilemedi");
      setApproval(d.approval);
    } catch (e) { setApprovalMsg(e instanceof Error ? e.message : "Onay kaydedilemedi"); }
    finally { setApprovalBusy(false); }
  };

  const revokeApproval = async () => {
    if (source.reportId == null || lang === "tr") return;
    setApprovalBusy(true); setApprovalMsg("");
    try {
      const r = await apiFetch(`/api/reports/${source.reportId}/translation-approval?lang=${lang}`, { method: "DELETE" });
      const d = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!r.ok || !d.ok) throw new Error(d.error ?? "Onay geri alınamadı");
      setApproval(null);
    } catch (e) { setApprovalMsg(e instanceof Error ? e.message : "Onay geri alınamadı"); }
    finally { setApprovalBusy(false); }
  };

  const copy = async () => {
    if (copyBlocked) { setCopied("Kopyalamadan önce çeviriyi onaylayın."); return; }
    try { await navigator.clipboard.writeText(text); setCopied("Panoya kopyalandı."); }
    catch { setCopied("Panoya kopyalanamadı; metni seçip elle kopyalayın."); }
    setTimeout(() => setCopied(""), 3000);
  };

  const stateStyle = localized.state === "tam"
    ? "border-emerald-400/40 bg-emerald-400/10 text-[var(--ac-emerald200)]"
    : localized.state === "kismi"
      ? "border-amber-400/40 bg-amber-400/10 text-[var(--ac-amber200)]"
      : "border-rose-400/40 bg-rose-400/10 text-[var(--ac-rose200)]";

  return (
    <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Rapor çevirisi (kurum tablosuyla)" className="fixed inset-0 z-[70] flex items-center justify-center bg-black/80 p-3" data-testid="report-translation-modal">
      <div className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-[var(--t39)] bg-[var(--t05)] text-xs text-[var(--sl200)] shadow-2xl">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--t25)] px-4 py-2">
          <b className="text-sm text-[var(--sl100)]">Rapor çevirisi (kurum tablosuyla)</b>
          <div className="flex flex-wrap items-center gap-1.5">
            <select value={lang} onChange={(e) => { const next = e.target.value as BodyLang; langRef.current = next; setLang(next); setTableText(""); }} aria-label="Hedef dil" className="rounded border border-[var(--t34)] bg-[var(--t17)] px-1.5 py-0.5">
              {BODY_LANGS.map((l) => <option key={l} value={l}>{BODY_LANG_LABELS[l]}</option>)}
            </select>
            <input
              ref={fileRef} type="file" accept=".txt,.csv,text/plain" className="hidden" data-translation-table-input="1"
              aria-label="Cümle tablosu dosyası"
              onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (!f) return; const selectedLang = langRef.current; void f.text().then((content) => { if (langRef.current === selectedLang) { setTableText(content); setTableOpen(true); } }); }}
            />
            <button className={btn} data-help-id="ceviri-dosya-sec" onClick={() => fileRef.current?.click()} title="Cümle tablosu (onayı doğrulanmaz): satır başına 'kaynak cümle = karşılık'">📂 Tablo yükle…</button>
            <button className={btn} data-help-id="ceviri-tablo" onClick={() => setTableOpen((v) => !v)} title="Cümle tablosunu elle yaz/yapıştır">Tablo{localized.tableErrors.length ? ` (${localized.tableErrors.length} hata)` : ""}</button>
            <button className={btn} data-help-id="ceviri-kopyala" disabled={copyBlocked} title={copyBlocked ? "Önce çeviriyi onaylayın (onay; kaynak metne ve tabloya bağlı)" : undefined} onClick={() => void copy()}>Kopyala</button>
            <button onClick={onClose} aria-label="Kapat" className={btn}>✕</button>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-auto px-4 py-3">
          <div className={`mb-2 rounded border px-2 py-1 text-[10.5px] ${stateStyle}`} data-testid="translation-state" role="status">
            {lang === "tr" ? "KAYNAK DİL (ÇEVİRİ YOK)" : localized.sections.every((s) => s.pieces === 0) ? "EŞLEŞECEK METİN YOK" : localized.state === "tam" ? "TAM EŞLEŞME (ONAY DEĞİL)" : localized.state === "kismi" ? `KISMİ ÇEVİRİ — %${localized.coverage}` : "ÇEVİRİ YOK"}
            {localized.notice && <div className="mt-0.5">{localized.notice}</div>}
          </div>

          {source.reportId != null && lang !== "tr" && (
            <div className={`mb-2 rounded border px-2 py-1 text-[10.5px] ${status === "gecerli" ? "border-emerald-400/40 bg-emerald-400/10 text-[var(--ac-emerald200)]" : "border-[var(--t30)] bg-[var(--t08)] text-[var(--sl300)]"}`} data-testid="translation-approval" role="status">
              {status === "gecerli" && approval ? (
                <span>✓ Bu {BODY_LANG_LABELS[lang]} çevirisini <b>{approval.byName}</b> onayladı ({new Date(approval.at).toLocaleString("tr-TR")}; kapsam: {approval.state === "tam" ? "tam eşleşme" : approval.state === "kismi" ? `kısmi %${approval.coverage}` : "çevrilmedi"}).{" "}
                  <button className={btn} data-testid="translation-approve-clear" onClick={() => void revokeApproval()} disabled={approvalBusy}>Onayı geri al</button>
                </span>
              ) : status === "kaynak-degisti" ? (
                <span>Onay geçersiz: kaynak metin onaydan sonra değişti.{" "}
                  <button className={btn} data-testid="translation-approve" onClick={() => void approve()} disabled={approvalBusy}>{approvalBusy ? "Onaylanıyor…" : "Güncel metni onayla"}</button>
                </span>
              ) : status === "tablo-degisti" ? (
                <span>Onay geçersiz: cümle tablosu onaydan sonra değişti.{" "}
                  <button className={btn} data-testid="translation-approve" onClick={() => void approve()} disabled={approvalBusy}>{approvalBusy ? "Onaylanıyor…" : "Bu tabloyla yeniden onayla"}</button>
                </span>
              ) : (
                <span>Bu çeviri henüz onaylanmadı — kopyalama kapalı.{" "}
                  <button className={btn} data-testid="translation-approve" onClick={() => void approve()} disabled={approvalBusy}>{approvalBusy ? "Onaylanıyor…" : "Bu çeviriyi onaylıyorum"}</button>
                </span>
              )}
              {approvalMsg && <div className="mt-0.5 text-[var(--ac-rose300)]">{approvalMsg}</div>}
            </div>
          )}

          {localized.tableErrors.length > 0 && (
            <div className="mb-2 rounded border border-rose-400/40 bg-rose-400/10 px-2 py-1 text-[10.5px] text-[var(--ac-rose200)]">
              {localized.tableErrors.length} satır reddedildi: {localized.tableErrors.slice(0, 4).join("; ")}
            </div>
          )}
          {localized.tableWarnings.length > 0 && (
            <div className="mb-2 rounded border border-amber-400/30 bg-amber-400/5 px-2 py-1 text-[10.5px] text-[var(--ac-amber200)]">
              {localized.tableWarnings.length} uyarı: {localized.tableWarnings.slice(0, 3).join("; ")}
            </div>
          )}

          {tableOpen && (
            <div className="mb-2 rounded border border-[var(--t35)] bg-[var(--t11)] p-2">
              <div className="mb-1 text-[10.5px] text-[var(--sl400)]">
                Cümle tablosu (onayı doğrulanmaz) — satır başına <code>kaynak cümle = karşılık</code>. <code>#</code> yorumdur.
                <b> Tabloda olmayan cümle çevrilmez</b>, kaynak dilde kalır.
              </div>
              <textarea
                value={tableText}
                onChange={(e) => setTableText(e.target.value)}
                rows={5}
                aria-label="Cümle tablosu"
                placeholder={"Sağ akciğer üst lobda 8 mm nodül saptandı. = An 8 mm nodule was found in the upper lobe of the right lung."}
                className="w-full rounded border border-[var(--t34)] bg-[var(--t05)] p-1.5 font-mono text-[10.5px] text-[var(--sl200)]"
              />
              <div className="mt-1 text-[10px] text-[var(--sl500)]">
                {table ? `${table.accepted} satır kabul · ${table.errors.length} red · ${table.warnings.length} uyarı` : "tablo yok — gövde metni olduğu gibi görünür"}
              </div>
            </div>
          )}

          <article
            id="translated-report-paper"
            dir={localized.dir}
            data-testid="translation-paper"
            className="rounded-lg border border-[var(--t30)] bg-[var(--t11)] p-4 leading-relaxed text-[var(--sl200)]"
          >
            <h2 className="text-sm font-bold text-[var(--sl100)]">{localized.strings.reportTitle}</h2>
            <div className="mt-1 text-[11px] text-[var(--sl500)]">
              {localized.strings.patientName}: {source.patientName} · {localized.strings.studyDate}: {source.studyDate} · {localized.strings.modality}: {source.modality}
            </div>
            <p className={`mt-1 text-[11px] font-semibold ${source.approved ? "text-[var(--ac-emerald300)]" : "text-[var(--ac-rose300)]"}`}>
              Kaynak rapor durumu: {source.approved ? localized.strings.approved : localized.strings.notApproved}
            </p>
            <p className="mt-1 text-[11px] text-[var(--ac-amber300)]">{status === "gecerli" ? "Çeviri onaylandı; kaynak metin ve tablo onay anındakiyle aynı." : "Çeviri önizlemesi; çeviri ve tablo onayı doğrulanmadı. Uzman incelemesi gereklidir."}</p>
            {localized.notice && <p className="mt-1 text-[11px] text-[var(--ac-amber300)]">{localized.notice}</p>}
            {localized.sections.map((s) => (
              <div key={s.id} className="mt-3">
                <div className="text-[11px] font-bold uppercase tracking-wide text-[var(--ac-cyan300)]">{s.heading}</div>
                <p className={`mt-0.5 whitespace-pre-wrap text-[12px] ${s.state === "bos" ? "italic text-[var(--sl500)]" : ""}`}>{s.text}</p>
                {s.untranslated.length > 0 && (
                  <p className="mt-0.5 text-[10px] text-[var(--ac-amber300)]">
                    {s.untranslated.length} cümle çevrilmedi (kaynak dilde): {s.untranslated.slice(0, 2).join(" … ")}
                  </p>
                )}
              </div>
            ))}
            <p className="mt-3 text-[10px] text-[var(--sl500)]">{localized.strings.researchNote}</p>
          </article>

          <div className="mt-2 text-[10px] leading-relaxed text-[var(--sl500)]">
            Bu ekran <b>makine çevirisi yapmaz</b>: girilen cümle tablosunu uygular; tablonun hekim onayını doğrulamaz ve, şablon başlıklarını seçilen dilde yazar.
            Kopyalama, hedef dil çevirisinin hekim onayını gerektirir (onay; kaynak metne ve tabloya bağlanır, biri değişirse geçersizleşir); <b>kısmi çeviri tam çeviri sayılmaz</b>.
          </div>
        </div>
      </div>
    </div>
  );
}
