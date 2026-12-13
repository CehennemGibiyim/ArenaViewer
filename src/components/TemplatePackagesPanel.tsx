"use client";

/**
 * r-template — lisans beyanlı **şablon paketi** yönetim ekranı.
 * Yönetim → «Şablon paketleri».
 *
 * Ne yapar: kurumun lisanslı RSNA RadReport / ACR şablon paketini (ya da kendi
 * şablon setini) JSON olarak içe aktarır. Lisanslı kaynakta lisans beyanı
 * seçilmeden yükleme **yapılmaz**; yazılım paket içeriğini dağıtmaz.
 *
 * Dürüst sınırlar (ekranda da yazılı):
 *  - Yazılım kurumun lisans sözleşmesini doğrulamaz; beyan kaydedilir, sorumluluk
 *    kurumdadır.
 *  - Depoda RSNA/ACR şablon metni yoktur; paket kurumun kendi lisanslı
 *    kopyasından gelir. RadReport şeması birebir dönüştürülmez.
 *  - Şablonlar hekimin üzerinden geçireceği başlangıç metinleridir.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { apiFetch } from "@/lib/csrfClient";
import { LICENSE_KINDS, type LicenseKind } from "@/lib/codeLicense";
import {
  MAX_PACKAGE_ROWS,
  TEMPLATE_SOURCES,
  isTemplateSource,
  normalizePackage,
  packageSummary,
  requiresTemplateLicense,
  type TemplateSource,
} from "@/lib/templatePackages";

interface Props {
  onFlash: (message: string) => void;
}

interface PackageRow {
  id: string;
  source: TemplateSource;
  version: string;
  rows: number;
  importedAt: string;
  importedBy: string;
  claimKind: LicenseKind | null;
  claimBy: string | null;
  claimAt: string | null;
  attribution: string;
  claimNote: string;
  replacedFrom: string | null;
}

const card = "rounded-xl border border-[var(--t30)] bg-[var(--t06)] p-4";
const input = "rounded-lg border border-[var(--t30)] bg-[var(--t10)] px-2.5 py-1.5 text-xs text-[var(--sl100)] focus:border-cyan-400/50 focus:outline-none";
const btn = "cursor-pointer rounded-lg px-3 py-1.5 text-xs font-bold";

export default function TemplatePackagesPanel({ onFlash }: Props) {
  const [packages, setPackages] = useState<PackageRow[]>([]);
  const [dropped, setDropped] = useState(0);
  const [summary, setSummary] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [json, setJson] = useState("");
  const [localError, setLocalError] = useState("");
  const [preview, setPreview] = useState<{ id: string; source: TemplateSource; version: string; rows: number; summary: string } | null>(null);
  const [claimKind, setClaimKind] = useState<LicenseKind | "">("");

  const load = useCallback(async () => {
    try {
      const r = await apiFetch("/api/templates/packages");
      const d = (await r.json().catch(() => ({}))) as { packages?: PackageRow[]; dropped?: number; summary?: string; error?: string };
      if (!r.ok) { setErr(d.error ?? `Sunucu hatası (${r.status})`); return; }
      setErr("");
      setPackages(d.packages ?? []);
      setDropped(d.dropped ?? 0);
      setSummary(d.summary ?? "");
    } catch {
      setErr("Ağ hatası — paket listesi okunamadı.");
    }
  }, []);

  // Kurulu desen: effect gövdesinde doğrudan setState yok (kademeli render'ı önler).
  useEffect(() => { void Promise.resolve().then(load); }, [load]);

  /** Yerel ön doğrulama: sunucuya göndermeden önce aynı kurallarla denetle. */
  const parse = useCallback(() => {
    setLocalError("");
    setPreview(null);
    let raw: unknown;
    try {
      raw = JSON.parse(json);
    } catch {
      setLocalError("JSON çözülemedi — dosya bütünüyle geçerli JSON olmalı.");
      return null;
    }
    const norm = normalizePackage(raw);
    if (!norm.ok) {
      setLocalError(`${norm.error}${norm.row ? ` (satır ${norm.row})` : ""}`);
      return null;
    }
    setPreview({
      id: norm.value.id,
      source: norm.value.source,
      version: norm.value.version,
      rows: norm.value.rows.length,
      summary: packageSummary(norm.value),
    });
    return raw;
  }, [json]);

  const needsClaim = preview ? requiresTemplateLicense(preview.source) : false;

  const send = async () => {
    const raw = parse();
    if (!raw || !preview) return;
    if (needsClaim && !claimKind) {
      setErr("Lisanslı paket: lisans beyanı seçmeden yükleme yapılmaz.");
      return;
    }
    setBusy(true);
    setErr("");
    try {
      const r = await apiFetch("/api/templates/packages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          package: raw,
          claim: claimKind ? { kind: claimKind } : null,
        }),
      });
      const d = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string; row?: number; summary?: string; replaced?: boolean };
      if (!r.ok || !d.ok) {
        setErr(`${d.error ?? `Sunucu hatası (${r.status})`}${d.row ? ` (satır ${d.row})` : ""}`);
        return;
      }
      onFlash(`${d.replaced ? "Paket güncellendi" : "Paket yüklendi"} — ${d.summary ?? ""}`);
      setJson("");
      setPreview(null);
      setClaimKind("");
      await load();
    } catch {
      setErr("Ağ hatası — paket yüklenemedi.");
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    setBusy(true);
    setErr("");
    try {
      const r = await apiFetch(`/api/templates/packages?id=${encodeURIComponent(id)}`, { method: "DELETE" });
      const d = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!r.ok || !d.ok) { setErr(d.error ?? `Silinemedi (${r.status})`); return; }
      onFlash(`Paket geri çekildi: ${id}`);
      await load();
    } catch {
      setErr("Ağ hatası — paket silinemedi.");
    } finally {
      setBusy(false);
    }
  };

  const sourceLabel = (s: TemplateSource) => TEMPLATE_SOURCES.find((x) => x.id === s)?.label ?? s;
  const claimLabel = useMemo(() => (k: LicenseKind | null) => (k ? LICENSE_KINDS.find((x) => x.id === k)?.label ?? k : "beyan yok"), []);

  return (
    <div className="space-y-4">
      <div className={card}>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <b className="text-[13px] text-[var(--sl200)]">Şablon paketleri</b>
          <span className="text-[11px] text-[var(--sl500)]">{summary || "—"}</span>
        </div>
        <p className="mt-1 text-[11px] leading-relaxed text-[var(--sl400)]">
          Lisanslı RSNA RadReport / ACR şablon paketlerini ya da kurumun kendi şablon setini içe aktarır.
          <b className="text-[var(--sl300)]"> Paket içeriği bu yazılımda gelmez</b>; kurumun lisanslı kopyasından yüklenir.
          Lisanslı kaynakta beyan seçilmeden yükleme yapılmaz. Yazılım lisans sözleşmesini <b>doğrulamaz</b> — beyan kaydedilir, sorumluluk kurumdadır.
          En çok {MAX_PACKAGE_ROWS} satır; fazlası <b>kırpılmaz, reddedilir</b>.
        </p>
        {dropped > 0 && (
          <p className="mt-2 rounded border border-amber-400/30 bg-amber-400/10 px-2 py-1 text-[11px] text-amber-200">
            {dropped} paket kaydı okunamadı ve listelenmedi (sessizce silinmedi; depo bozulmuş olabilir).
          </p>
        )}
        {err && <p className="mt-2 rounded border border-rose-400/30 bg-rose-400/10 px-2 py-1 text-[11px] text-rose-200" role="alert">{err}</p>}
      </div>

      <div className={card}>
        <label className="block text-[12px] font-bold text-[var(--sl200)]" htmlFor="pkg-json">Paket JSON’u</label>
        <textarea
          id="pkg-json"
          value={json}
          onChange={(e) => { setJson(e.target.value); setPreview(null); setLocalError(""); }}
          rows={6}
          spellCheck={false}
          placeholder={'{\n  "id": "KURUM-PAKET-1",\n  "source": "institution",\n  "version": "2026.1",\n  "rows": [{ "name": "...", "modality": "CT", "bodyPart": "BEYİN", "findings": "...", "impression": "..." }]\n}'}
          className="mt-1 w-full rounded border border-[var(--t34)] bg-[var(--t17)] px-2 py-1 font-mono text-[11px] text-[var(--sl200)]"
        />
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <button type="button" className={`${btn} border border-cyan-400/40 text-[var(--ac-cyan200)] hover:bg-cyan-400/10`} onClick={parse}>
            Önizle (yerel doğrulama)
          </button>
          <span className="text-[10px] text-[var(--sl500)]">Yerel doğrulama sunucuyla aynı kuralları uygular; yine de sunucu son sözü söyler.</span>
        </div>
        {localError && <p className="mt-2 text-[11px] text-rose-300" role="alert">{localError}</p>}
        {preview && (
          <div className="mt-2 space-y-2 rounded border border-[var(--t30)] bg-[var(--t10)] p-2 text-[11px] text-[var(--sl300)]">
            <div>
              <b className="text-[var(--sl200)]">{preview.id}</b> · {sourceLabel(preview.source)} · sürüm {preview.version}
              <div className="text-[var(--sl400)]">{preview.summary}</div>
            </div>
            {needsClaim && (
              <label className="block">
                <span className="text-[var(--sl300)]">Lisans beyanı (zorunlu)</span>
                <select
                  aria-label="Lisans beyanı"
                  value={claimKind}
                  onChange={(e) => setClaimKind(e.target.value as LicenseKind | "")}
                  className={`${input} mt-1 block w-full`}
                >
                  <option value="">— seçilmedi —</option>
                  {LICENSE_KINDS.filter((k) => k.id !== "lisans-gerekmez").map((k) => (
                    <option key={k.id} value={k.id}>{k.label}</option>
                  ))}
                </select>
                {claimKind && (
                  <span className="mt-1 block text-[10px] text-[var(--sl500)]">
                    {LICENSE_KINDS.find((k) => k.id === claimKind)?.text}
                  </span>
                )}
                {claimKind === "snomed-uyelik" && (
                  <span className="mt-1 block text-[10px] text-amber-300">SNOMED-only beyan RSNA/ACR paketini kapsamaz; sunucu reddeder.</span>
                )}
              </label>
            )}
            <button
              type="button"
              disabled={busy}
              className={`${btn} border border-emerald-400/40 text-[var(--ac-emerald300)] hover:bg-emerald-400/10 disabled:opacity-50`}
              onClick={() => void send()}
            >
              {busy ? "Yükleniyor…" : "Paketi yükle"}
            </button>
          </div>
        )}
      </div>

      <div className={card}>
        <b className="text-[12px] text-[var(--sl200)]">Kayıtlı paketler</b>
        {packages.length === 0 ? (
          <p className="mt-1 text-[11px] text-[var(--sl500)]">Henüz paket yüklenmedi.</p>
        ) : (
          <ul className="mt-2 space-y-2">
            {packages.map((p) => (
              <li key={p.id} className="rounded border border-[var(--t30)] bg-[var(--t10)] p-2 text-[11px] text-[var(--sl300)]">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span>
                    <b className="text-[var(--sl200)]">{p.id}</b> · {sourceLabel(p.source)} · sürüm {p.version} · {p.rows} şablon
                  </span>
                  <button
                    type="button"
                    disabled={busy}
                    className="cursor-pointer rounded border border-rose-400/40 px-2 py-0.5 text-[10px] font-bold text-rose-200 hover:bg-rose-400/10 disabled:opacity-50"
                    onClick={() => void remove(p.id)}
                  >
                    Geri çek
                  </button>
                </div>
                <div className="mt-1 text-[10px] text-[var(--sl500)]">{p.attribution}</div>
                <div className="text-[10px] text-[var(--sl500)]">
                  Yükleyen: {p.importedBy || "—"} · {p.importedAt ? new Date(p.importedAt).toLocaleString("tr-TR") : "—"}
                  {p.replacedFrom ? ` · önceki yükleme ${new Date(p.replacedFrom).toLocaleString("tr-TR")} yerine geçti` : ""}
                </div>
                {p.claimNote && <div className="mt-1 text-[10px] text-[var(--sl400)]">Beyan: {p.claimNote}</div>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
