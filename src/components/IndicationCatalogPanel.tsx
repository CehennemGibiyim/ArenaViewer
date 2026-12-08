"use client";

/**
 * Kuruma özel endikasyon kataloğu yönetim ekranı (r-template).
 *
 * Yönetim → «Şablon endikasyonları». Rapor ekranındaki öneri listesi bu
 * katalogla genişler; ekleme/silme satır bazında yapılır ve her yazma denetime
 * `template.indications_save` olarak düşer (metin değil, sayı).
 *
 * Dürüst sınır: buradaki etiketler **kurumun kendi metinleridir**, RSNA
 * RadReport/ACR seçim listesi değildir; klinik sınıflama üretmez.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { apiFetch } from "@/lib/csrfClient";
import {
  CATALOG_MODALITIES, MAX_BODY_PART, MAX_CATALOG_ENTRIES,
  catalogSummary, groupCatalog, isCatalogModality,
  type InstitutionIndication,
} from "@/lib/indicationCatalog";
import { INDICATION_MAX, indicationPicks } from "@/lib/templateIndications";

interface Props {
  onFlash: (message: string) => void;
}

const card = "rounded-xl border border-[var(--t30)] bg-[var(--t06)] p-4";
const input = "rounded-lg border border-[var(--t30)] bg-[var(--t10)] px-2.5 py-1.5 text-xs text-[var(--sl100)] focus:border-cyan-400/50 focus:outline-none";
const btn = "cursor-pointer rounded-lg px-3 py-1.5 text-xs font-bold";

export default function IndicationCatalogPanel({ onFlash }: Props) {
  const [entries, setEntries] = useState<InstitutionIndication[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [dropped, setDropped] = useState(0);
  const [modality, setModality] = useState<string>("CT");
  const [bodyPart, setBodyPart] = useState("");
  const [label, setLabel] = useState("");

  const load = useCallback(async () => {
    setErr("");
    const r = await apiFetch("/api/templates/indications");
    const data = (await r.json().catch(() => ({}))) as { entries?: InstitutionIndication[]; dropped?: number; error?: string };
    if (!r.ok) { setErr(data.error ?? "Katalog okunamadı."); return; }
    setEntries(Array.isArray(data.entries) ? data.entries : []);
    setDropped(Number(data.dropped ?? 0));
  }, []);

  // Yükleme mikro-görevde başlar: efekt içinde senkron setState yok.
  useEffect(() => { void Promise.resolve().then(load); }, [load]);

  const groups = useMemo(() => groupCatalog(entries), [entries]);
  const summary = useMemo(() => catalogSummary(entries), [entries]);
  // Önizleme: katalog girişleri öneri sırasına nasıl giriyor?
  const previewMod = isCatalogModality(modality) ? modality : "CT";
  const preview = useMemo(
    () => indicationPicks([], previewMod, bodyPart.trim().toUpperCase(), entries),
    [entries, previewMod, bodyPart],
  );

  const add = async () => {
    setBusy(true);
    setErr("");
    const r = await apiFetch("/api/templates/indications", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ modality, bodyPart, label }),
    });
    const data = (await r.json().catch(() => ({}))) as { entries?: InstitutionIndication[]; error?: string };
    setBusy(false);
    if (!r.ok) { setErr(data.error ?? "Endikasyon eklenemedi."); return; }
    setEntries(Array.isArray(data.entries) ? data.entries : entries);
    setLabel("");
    onFlash("Endikasyon kataloğa eklendi.");
  };

  const remove = async (e: InstitutionIndication) => {
    setBusy(true);
    setErr("");
    const r = await apiFetch("/api/templates/indications", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(e),
    });
    const data = (await r.json().catch(() => ({}))) as { entries?: InstitutionIndication[]; error?: string };
    setBusy(false);
    if (!r.ok) { setErr(data.error ?? "Endikasyon silinemedi."); return; }
    setEntries(Array.isArray(data.entries) ? data.entries : entries);
    onFlash("Endikasyon katalogdan çıkarıldı.");
  };

  return (
    <div className="space-y-3" data-testid="indication-catalog">
      <div className={`${card} flex flex-wrap items-center gap-2`}>
        <b className="text-sm text-[var(--sl100)]">Şablon endikasyonları · kurum kataloğu</b>
        <span className="text-[11px] text-[var(--sl500)]">
          rapor ekranındaki öneri listesini genişletir; yerleşik öneriler korunur (silinmez)
        </span>
        <button className={`${btn} ml-auto border border-[var(--sl500)]/40 text-[var(--sl300)]`} onClick={() => void load()}>↻ Yenile</button>
      </div>

      <div className={card}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <b className="text-xs text-[var(--sl200)]">Katalog durumu</b>
          <span className="text-[10.5px] text-[var(--sl500)]">en fazla {MAX_CATALOG_ENTRIES} giriş · endikasyon ≤ {INDICATION_MAX} karakter</span>
        </div>
        <div className="mt-1 text-[11px] text-[var(--sl300)]" data-testid="indication-catalog-summary">{summary}</div>
        {dropped > 0 && (
          <div className="mt-1 rounded border border-amber-400/40 bg-amber-400/10 px-2 py-1 text-[10.5px] text-[var(--ac-amber200)]">
            {dropped} bozuk satır okunurken atlandı (modalite/uzunluk). Kaydetmeden önce düzeltin.
          </div>
        )}
        <div className="mt-2 flex flex-wrap items-end gap-2 text-[10.5px] text-[var(--sl500)]">
          <label>Modalite
            <select className={`${input} mt-0.5 block`} value={modality} onChange={(e) => setModality(e.target.value)}>
              {CATALOG_MODALITIES.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          </label>
          <label>Gövde bölgesi (boş = genel)
            <input className={`${input} mt-0.5 block`} value={bodyPart} maxLength={MAX_BODY_PART} placeholder="TORAKS" onChange={(e) => setBodyPart(e.target.value)} />
          </label>
          <label className="min-w-[220px] flex-1">Endikasyon
            <input className={`${input} mt-0.5 block w-full`} value={label} maxLength={INDICATION_MAX} placeholder="Örn. Preoperatif değerlendirme" onChange={(e) => setLabel(e.target.value)} />
          </label>
          <button className={`${btn} border border-cyan-400/50 text-[var(--ac-cyan200)] hover:bg-cyan-400/10 disabled:opacity-50`} disabled={busy || !label.trim()} onClick={() => void add()}>+ Ekle</button>
        </div>
        {err && <div className="mt-2 rounded border border-rose-400/40 bg-rose-400/10 px-2 py-1 text-[10.5px] text-[var(--ac-rose300)]">{err}</div>}
      </div>

      <div className={card}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <b className="text-xs text-[var(--sl200)]">Önizleme · {previewMod}{bodyPart.trim() ? ` · ${bodyPart.trim().toUpperCase()}` : ""}</b>
          <span className="text-[10.5px] text-[var(--sl500)]">kurum girişleri bölgeye özel → modalite geneli → alfabetik sırada eklenir</span>
        </div>
        <div className="mt-1 flex flex-wrap gap-1" data-testid="indication-catalog-preview">
          {preview.length === 0
            ? <span className="text-[10.5px] text-[var(--sl500)]">Bu kapsam için öneri yok.</span>
            : preview.map((p) => <span key={p} className="rounded border border-[var(--t34)] px-1.5 py-0.5 text-[10.5px] text-[var(--sl300)]">{p}</span>)}
        </div>
      </div>

      <div className={`${card} space-y-2`}>
        <b className="text-xs text-[var(--sl200)]">Katalog girişleri</b>
        {groups.length === 0 && <div className="text-[10.5px] text-[var(--sl500)]">Henüz kurum endikasyonu yok; yalnız yerleşik öneriler kullanılıyor.</div>}
        {groups.map((g) => (
          <div key={g.modality} className="rounded border border-[var(--t25)] p-2">
            <div className="text-[10.5px] font-bold text-[var(--ac-cyan200)]">{g.modality}</div>
            <ul className="mt-1 space-y-0.5">
              {g.items.map((e) => (
                <li key={`${e.modality}|${e.bodyPart}|${e.label}`} className="flex items-center gap-2 text-[10.5px] text-[var(--sl300)]">
                  <span className="rounded border border-[var(--t30)] px-1 text-[9.5px] text-[var(--sl400)]">{e.bodyPart || "genel"}</span>
                  <span className="flex-1">{e.label}</span>
                  <button
                    className="cursor-pointer rounded border border-rose-400/40 px-1.5 text-[9.5px] text-[var(--ac-rose300)] hover:bg-rose-400/10 disabled:opacity-50"
                    disabled={busy}
                    aria-label={`${e.label} endikasyonunu sil`}
                    onClick={() => void remove(e)}
                  >✕</button>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>

      <div className="rounded-xl border border-amber-400/30 bg-amber-400/5 p-3 text-[10.5px] leading-relaxed text-[var(--ac-amber200)]">
        Bu katalog <b>kurumun kendi etiketleridir</b>; RSNA RadReport/ACR seçim listesi veya standart endikasyon sözlüğü değildir
        (lisans/kurum onayı gerekir). Klinik sınıflama üretmez; yalnız şablon seçiminde kısayol sağlar. Girişler kurum kapsamında
        saklanır, yazmalar denetime sayı olarak yazılır.
      </div>
    </div>
  );
}
