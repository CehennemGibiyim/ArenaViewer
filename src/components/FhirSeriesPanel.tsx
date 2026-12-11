"use client";

/**
 * FHIR ImagingStudy → seri eşlemesi paneli (e-fhir-in).
 *
 * Bir StudyInstanceUID verildiğinde `/api/his/fhir/series` çağırır ve
 * **hangi serilerin hangi WADO-RS kökünden** çekileceğini gösterir.
 *
 * Dürüstlük: uç UID'si geçersiz serileri çekilemez olarak işaretler, sayı
 * uydurmaz ve güvenilmeyen endpoint'i reddeder. Panel bu durumları **kendi
 * sözcükleriyle** yazar; "hazır" görünen ama çekilemeyen seri olmaz.
 */
import { useState } from "react";
import { apiFetch } from "@/lib/csrfClient";
import type { ImagingStudySeriesMap } from "@/lib/fhirSeries";

const input = "w-full rounded border border-[var(--t30)] bg-[var(--t10)] px-2 py-1 text-[11px] text-[var(--sl200)]";

export default function FhirSeriesPanel({ toast }: { toast?: (m: string) => void }) {
  const [uid, setUid] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [map, setMap] = useState<(ImagingStudySeriesMap & { found?: boolean; reason?: string }) | null>(null);

  const load = async () => {
    const studyUid = uid.trim();
    if (!studyUid) { setErr("StudyInstanceUID girin."); return; }
    setBusy(true); setErr(""); setMap(null);
    try {
      const r = await apiFetch(`/api/his/fhir/series?studyUid=${encodeURIComponent(studyUid)}`);
      const d = (await r.json().catch(() => ({}))) as Record<string, unknown>;
      if (!r.ok) {
        setErr(String(d.error ?? d.reason ?? `İstek başarısız (${r.status})`));
        return;
      }
      setMap(d as unknown as ImagingStudySeriesMap);
      toast?.(String(d.summary ?? "Seri eşlemesi alındı."));
    } catch (e) {
      setErr(e instanceof Error ? e.message : "İstek başarısız");
    } finally { setBusy(false); }
  };

  return (
    <div className={card} data-help-id="fhir-seri">
      <h2 className="text-sm font-bold text-[var(--sl100)]">FHIR — ImagingStudy seri eşlemesi</h2>
      <p className="mt-1 text-[11px] leading-snug text-[var(--sl500)]">
        FHIR sunucusundaki bir çalışmanın serilerini ve görüntünün çekileceği WADO-RS kökünü çözer.
        UID&apos;si geçersiz seri «çekilemez» işaretlenir, sayı uydurulmaz; güvenilmeyen endpoint adresi reddedilir.
      </p>
      <div className="mt-2 flex items-end gap-2">
        <label className="flex-1 text-[10px] text-[var(--sl400)]">StudyInstanceUID
          <input aria-label="StudyInstanceUID" className={`${input} mt-0.5 font-mono`} placeholder="1.2.840.113619…" value={uid} onChange={(e) => setUid(e.target.value)} />
        </label>
        <button type="button" onClick={() => void load()} disabled={busy} data-testid="fhir-series-load" className="cursor-pointer rounded border border-[var(--t39)] bg-[var(--t17)] px-2 py-1 text-[11px] font-bold text-[var(--sl200)] hover:bg-[var(--t26)] disabled:opacity-50">{busy ? "Aranıyor…" : "Serileri çöz"}</button>
      </div>
      {err && <p className="mt-2 rounded border border-rose-400/40 bg-rose-400/10 p-1.5 text-[10.5px] text-[var(--ac-rose300)]" role="alert">{err}</p>}
      {map && (
        <div className="mt-2 text-[10.5px] text-[var(--sl300)]">
          <p data-testid="fhir-series-summary" className={map.fetchable === map.total ? "text-[var(--ac-emerald300)]" : "text-[var(--ac-amber300)]"}>{map.summary}</p>
          <p className="mt-0.5 break-all text-[var(--sl500)]">WADO kökü: <b className={map.wadoRoot ? "" : "text-[var(--ac-amber300)]"}>{map.wadoRoot || "yok — yapılandırılmış PACS kökü kullanılacak"}</b></p>
          {map.warnings.length > 0 && (
            <ul className="mt-1 list-disc pl-4 text-[10px] text-[var(--ac-amber300)]">{map.warnings.slice(0, 4).map((w, i) => <li key={i}>{w}</li>)}</ul>
          )}
          {map.series.length > 0 && (
            <table className="mt-1.5 w-full">
              <thead><tr className="text-[var(--sl500)]"><th className="text-left">Seri</th><th className="text-left">Modalite</th><th className="text-left">Açıklama</th><th className="text-right">Örnek</th><th className="text-left">Durum</th></tr></thead>
              <tbody>
                {map.series.map((s) => (
                  <tr key={s.id} className="border-t border-[var(--t25)]">
                    <td className="py-0.5 font-mono text-[9.5px]">{s.number ?? "—"} · {s.seriesUid ? `${s.seriesUid.slice(0, 18)}…` : "UID yok"}</td>
                    <td>{s.modality || "—"}</td>
                    <td className="max-w-[9rem] truncate" title={s.description}>{s.description || "—"}</td>
                    <td className="text-right">{s.instanceCount === null ? "?" : s.instanceCount}</td>
                    <td className={s.fetchable ? "text-[var(--ac-emerald300)]" : "text-[var(--ac-rose300)]"}>{s.fetchable ? "çekilebilir" : "çekilemez"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="mt-1 text-[9.5px] leading-snug text-[var(--sl500)]">
            Bu eşleme görüntünün <b>nereden</b> çekileceğini söyler; görüntünün doğru hasta olduğunu kanıtlamaz.
            Uç görüntüyü indirmez.
          </p>
        </div>
      )}
    </div>
  );
}

const card = "rounded-lg border border-[var(--t30)] bg-[var(--t07)] p-3";
