"use client";

/**
 * Yönetim → Uyum: IEC 62304 izlenebilirlik kartı (t-mdr).
 *
 * Uyum dosyası indirmesi matrisi **dosyada** taşıyordu; sekmede yalnız indirme
 * düğmesi vardı, yani kullanıcı matrisi görmeden indiriyordu. Bu kart sunucudan
 * aynı uçtan (`format=json`) gelen **gerçek** denetim sonucunu gösterir:
 * gereksinim sayısı, test atfı/kısmi/kurumsal dağılımı, risk bağı olmayan
 * riskler ve denetim sorunları.
 *
 * Dürüst sınır: kart bir SRS onayı ya da sertifika göstergesi değildir; kapsam
 * sayıları **yazılım davranışı** düzeyindeki gereksinim kaydından gelir ve
 * ürün/kullanıcı gereksinimleri ile mimari dosyasını (SDS) kapsamaz. Yüzde
 * iddiası üretilmez — yalnız sayı ve durum yazılır.
 */
import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/lib/csrfClient";

interface TracePayload {
  traceability?: {
    ok: boolean;
    coverage: {
      total: number; testReferenced: number; partial: number; institutional: number;
      withCommand: number; withRisk: number; withSource: number;
    };
    problems: { requirement: string; issue: string; detail: string }[];
    unmitigatedRisks: string[];
  };
  error?: string;
}

export default function ComplianceTraceCard() {
  const [data, setData] = useState<TracePayload["traceability"] | null>(null);
  const [err, setErr] = useState("");

  const load = useCallback(async () => {
    setErr("");
    const r = await apiFetch("/api/admin/compliance/dossier?format=json");
    if (!r.ok) {
      setErr(r.status === 401 || r.status === 403 ? "Bu kart için yönetici oturumu gerekir." : "İzlenebilirlik okunamadı.");
      return;
    }
    const body = (await r.json().catch(() => ({}))) as TracePayload;
    if (!body.traceability) { setErr("İzlenebilirlik bölümü dosyada yok."); return; }
    setData(body.traceability);
  }, []);

  useEffect(() => { void Promise.resolve().then(load); }, [load]);

  const c = data?.coverage;

  return (
    <div className="rounded-lg border border-[var(--t30)] bg-[var(--t06)] p-3 text-xs" data-testid="compliance-trace">
      <div className="flex flex-wrap items-center gap-2">
        <b className="text-[var(--sl100)]">Yazılım gereksinimleri · izlenebilirlik (IEC 62304)</b>
        <span className="text-[10.5px] text-[var(--sl500)]">SRS satırı → risk → test betiği → kaynak dosya</span>
        <button
          type="button"
          onClick={() => void load()}
          className="ml-auto cursor-pointer rounded border border-[var(--t39)] px-2 py-0.5 text-[10.5px] text-[var(--sl300)] hover:bg-[var(--t26)]"
        >↻ Yenile</button>
      </div>

      {err && <p className="mt-1 text-[10.5px] text-[var(--ac-rose200)]">{err}</p>}
      {!err && !c && <p className="mt-1 text-[10.5px] text-[var(--sl500)]">Yükleniyor…</p>}

      {c && (
        <>
          <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {[
              ["Gereksinim", c.total],
              ["Test atfı kayıtlı", c.testReferenced],
              ["Kısmi", c.partial],
              ["Kurumsal", c.institutional],
            ].map(([label, value]) => (
              <div key={String(label)} className="rounded border border-[var(--t25)] px-2 py-1">
                <div className="text-[9.5px] uppercase tracking-wide text-[var(--sl500)]">{label}</div>
                <div className="font-mono text-base font-black text-[var(--ac-cyan300)]">{String(value)}</div>
              </div>
            ))}
          </div>
          <p className="mt-2 text-[10.5px] leading-relaxed text-[var(--sl400)]">
            {c.withCommand}/{c.total} satır test betiği adına, {c.withRisk}/{c.total} satır risk kimliği atfına,{" "}
            {c.withSource}/{c.total} satır var olan kaynak dosyaya bağlı.
          </p>
          {data.unmitigatedRisks.length > 0 && (
            <p className="mt-1 rounded border border-amber-400/40 bg-amber-400/10 p-1.5 text-[10.5px] text-[var(--ac-amber200)]">
              Gereksinim bağı olmayan riskler: <b className="font-mono">{data.unmitigatedRisks.join(", ")}</b> — ISO 14971 §7.1
              gereği her risk en az bir kontrole bağlanmalı; bunlar açık kalemdir, kabul edilmiş sayılmaz.
            </p>
          )}
          {data.problems.length > 0 && (
            <div className="mt-1 rounded border border-rose-400/40 bg-rose-400/10 p-1.5 text-[10.5px] text-[var(--ac-rose200)]">
              <b>İzlenebilirlik denetimi başarısız ({data.problems.length}):</b>
              <ul className="mt-0.5 list-inside list-disc font-mono text-[10px]">
                {data.problems.slice(0, 6).map((p) => <li key={`${p.requirement}-${p.issue}`}>{p.requirement}: {p.detail}</li>)}
              </ul>
            </div>
          )}
          {data.ok && data.problems.length === 0 && (
            <p className="mt-1 text-[10.5px] text-[var(--ac-emerald300)]">
              Denetim geçti: atıfsız gereksinim, olmayan betik/dosya ve tanımsız risk bağı yok.
            </p>
          )}
        </>
      )}

      <p className="mt-2 text-[10px] leading-relaxed text-[var(--sl500)]">
        Sayılar <b>yazılım davranışı</b> düzeyindeki gereksinim kaydından gelir; ürün/kullanıcı gereksinimleri, mimari dosya (SDS)
        ve bağımsız doğrulama kurumun kalite sürecindedir. Bu kart testleri çalıştırmaz veya sonuçlarını doğrulamaz; test atfı başarı ya da gereksinimin doğrulandığı anlamına gelmez. Bu kart sertifika/beyan göstergesi değildir; yüzde iddiası üretmez.
      </p>
    </div>
  );
}
