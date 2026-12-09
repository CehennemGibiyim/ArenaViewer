"use client";

/**
 * Yönetim → Kurum politikası: kurumun **varsayılan görünümü** (f-prefs).
 *
 * Üç alan: tema, yazı tipi ölçeği, bölgesel kontrast. Politika varsayılan
 * olarak uygulanır; işaretlenen alan **kilitlenir** ve kullanıcının kişisel
 * kaydı o alanı ezemez. Kullanıcı panelinde kilit açıkça gösterilir; burada
 * hangi alanın kilitli olduğu ve son düzenleyen yazılır.
 *
 * Kilitli alanın kurum değeri olmak zorundadır: varsayılan seçilmemiş alan
 * kilitlenemez (onay kutusu kapalı, nedeni yazılı). Bu, sunucunun 400
 * kuralının arayüzdeki karşılığıdır (aynı çelişki iki yerde de reddedilir).
 */
import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/lib/csrfClient";
import {
  CONTRAST_SCALES, CONTRAST_SCALE_LABELS, FONT_SCALES, fontScaleLabel,
  type ContrastScale, type FontScale,
} from "@/lib/displayScale";
import {
  DISPLAY_FIELDS, DISPLAY_FIELD_LABELS, THEME_LABELS, type DisplayField, type DisplayValues,
  type OrgDisplayPolicy,
} from "@/lib/displayPolicy";
import { THEMES, type ThemeName } from "@/lib/prefs";

interface PolicyResponse {
  ok?: boolean;
  org?: string;
  orgLabel?: string;
  policy?: OrgDisplayPolicy | null;
  error?: string;
  problems?: Array<{ field: string; reason: string }>;
}

const card = "rounded-xl border border-[var(--t30)] bg-[var(--t08)] p-4";
const sel = "mt-1 w-full rounded border border-[var(--t34)] bg-[var(--t17)] px-2 py-1 text-xs text-[var(--sl200)]";
const btn = "cursor-pointer rounded px-3 py-1.5 text-xs font-bold disabled:opacity-50";

export default function OrgDisplayPolicyPanel() {
  const [defaults, setDefaults] = useState<Partial<DisplayValues>>({});
  const [locked, setLocked] = useState<DisplayField[]>([]);
  const [policy, setPolicy] = useState<OrgDisplayPolicy | null>(null);
  const [orgLabel, setOrgLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  const load = useCallback(async () => {
    setBusy(true); setErr(""); setMsg("");
    try {
      const r = await apiFetch("/api/admin/preferences/display");
      const d = (await r.json().catch(() => ({}))) as PolicyResponse;
      if (!r.ok) { setErr(d.error ?? `HTTP ${r.status}`); return; }
      setPolicy(d.policy ?? null);
      setOrgLabel(d.orgLabel ?? "");
      setDefaults(d.policy?.defaults ?? {});
      setLocked(d.policy?.locked ?? []);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Sunucuya ulaşılamadı");
    } finally {
      setBusy(false);
    }
  }, []);

  // setState doğrudan effect gövdesinde çağrılmaz (kısayol politikası paneliyle aynı desen).
  useEffect(() => { void Promise.resolve().then(load); }, [load]);

  const save = async () => {
    setBusy(true); setErr(""); setMsg("");
    try {
      const r = await apiFetch("/api/admin/preferences/display", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ defaults, locked }),
      });
      const d = (await r.json().catch(() => ({}))) as PolicyResponse;
      if (!r.ok) {
        setErr(d.problems?.length ? d.problems.map((p) => p.reason).join("; ") : d.error ?? `HTTP ${r.status}`);
        return;
      }
      setPolicy(d.policy ?? null);
      setDefaults(d.policy?.defaults ?? {});
      setLocked(d.policy?.locked ?? []);
      setMsg("Kurum görünüm politikası kaydedildi. Yeni değerler kullanıcılara bir sonraki açılışta uygulanır.");
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Sunucuya ulaşılamadı");
    } finally {
      setBusy(false);
    }
  };

  const reset = async () => {
    setBusy(true); setErr(""); setMsg("");
    try {
      const r = await apiFetch("/api/admin/preferences/display", { method: "DELETE" });
      const d = (await r.json().catch(() => ({}))) as PolicyResponse;
      if (!r.ok) { setErr(d.error ?? `HTTP ${r.status}`); return; }
      setPolicy(null);
      setDefaults({});
      setLocked([]);
      setMsg("Politika silindi: kullanıcılar kendi kayıtlarına / yerleşik varsayılana döndü.");
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Sunucuya ulaşılamadı");
    } finally {
      setBusy(false);
    }
  };

  const toggleLock = (field: DisplayField) => {
    setLocked((prev) => (prev.includes(field) ? prev.filter((f) => f !== field) : [...prev, field]));
  };

  return (
    <section className={card} aria-label="Kurum görünüm politikası">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <b className="text-sm text-[var(--ac-cyan300)]">Kurum görünüm politikası (tema, yazı tipi, kontrast)</b>
        <span className="text-[10.5px] text-[var(--sl500)]">{orgLabel || "Kurum bilgisi yükleniyor…"}</span>
      </div>
      <p className="mt-1 text-[11px] leading-relaxed text-[var(--sl400)]">
        Politika <b>varsayılandır</b>; kullanıcı kendi seçimini kaydettiyse o geçerlidir. <b>Kilit</b> işaretlenen alan
        her zaman kurumdan gelir ve kullanıcının kişisel kaydı o alanı ezemez — kullanıcı panelinde kilit açıkça yazılır.
        Görünüm politikası yalnız <b>arayüz metnini</b> ilgilendirir; görüntü tuvali/ölçüm ölçeği değişmez.
      </p>

      <div className="mt-3 grid gap-3 sm:grid-cols-3">
        <label className="block text-xs">
          <span className="font-bold text-[var(--sl200)]">Görünüm teması</span>
          <select
            className={sel}
            aria-label="Kurum varsayılan teması"
            value={defaults.theme ?? ""}
            onChange={(e) => {
              const v = e.target.value as ThemeName | "";
              setDefaults((d) => {
                const next = { ...d };
                if (!v) delete next.theme; else next.theme = v;
                return next;
              });
              if (!v) setLocked((l) => l.filter((f) => f !== "theme"));
            }}
          >
            <option value="">(tanımlı değil)</option>
            {THEMES.map((t) => <option key={t} value={t}>{THEME_LABELS[t]}</option>)}
          </select>
        </label>

        <label className="block text-xs">
          <span className="font-bold text-[var(--sl200)]">Yazı tipi ölçeği</span>
          <select
            className={sel}
            aria-label="Kurum varsayılan yazı tipi ölçeği"
            value={defaults.fontScale ?? ""}
            onChange={(e) => {
              const v = e.target.value === "" ? "" : (Number(e.target.value) as FontScale);
              setDefaults((d) => {
                const next = { ...d };
                if (v === "") delete next.fontScale; else next.fontScale = v;
                return next;
              });
              if (v === "") setLocked((l) => l.filter((f) => f !== "fontScale"));
            }}
          >
            <option value="">(tanımlı değil)</option>
            {FONT_SCALES.map((f) => <option key={f} value={f}>{fontScaleLabel(f)}</option>)}
          </select>
        </label>

        <label className="block text-xs">
          <span className="font-bold text-[var(--sl200)]">Kontrast ölçeği</span>
          <select
            className={sel}
            aria-label="Kurum varsayılan kontrast ölçeği"
            value={defaults.contrast ?? ""}
            onChange={(e) => {
              const v = e.target.value as ContrastScale | "";
              setDefaults((d) => {
                const next = { ...d };
                if (!v) delete next.contrast; else next.contrast = v;
                return next;
              });
              if (!v) setLocked((l) => l.filter((f) => f !== "contrast"));
            }}
          >
            <option value="">(tanımlı değil)</option>
            {CONTRAST_SCALES.map((c) => <option key={c} value={c}>{CONTRAST_SCALE_LABELS[c]}</option>)}
          </select>
        </label>
      </div>

      <fieldset className="mt-3">
        <legend className="text-xs font-bold text-[var(--sl200)]">Kilitli alanlar (kişisel kayıt ezemez)</legend>
        <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
          {DISPLAY_FIELDS.map((field) => {
            const has = defaults[field] !== undefined;
            const on = locked.includes(field);
            return (
              <label key={field} className={`flex items-center gap-2 text-xs ${has ? "" : "opacity-60"}`} title={has ? "" : "Kilit için önce bu alana kurum varsayılanı seçin"}>
                <input
                  type="checkbox"
                  checked={on}
                  disabled={!has}
                  onChange={() => toggleLock(field)}
                  aria-label={`${DISPLAY_FIELD_LABELS[field]} alanını kilitle`}
                />
                {DISPLAY_FIELD_LABELS[field]}
              </label>
            );
          })}
        </div>
        <p className="mt-1 text-[10.5px] text-[var(--sl500)]">
          Varsayılanı tanımlanmamış alan kilitlenemez (sunucu da bu çelişkiyi 400 ile reddeder).
          Bir alanı politika dışına çıkarmak için politikayı silip yeniden kurun.
        </p>
      </fieldset>

      {policy && (
        <p className="mt-2 text-[10.5px] text-[var(--sl500)]">
          Son düzenleyen: <b>{policy.updatedByName || "(bilinmiyor)"}</b>
          {policy.updatedAt ? ` · ${new Date(policy.updatedAt).toLocaleString("tr-TR")}` : ""}
          {policy.locked.length > 0 ? ` · kilitli: ${policy.locked.map((f) => DISPLAY_FIELD_LABELS[f]).join(", ")}` : ""}
        </p>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button disabled={busy} onClick={() => void save()} className={`${btn} bg-cyan-500 text-[var(--sl950)] hover:bg-cyan-400`}>
          Politikayı kaydet
        </button>
        <button disabled={busy} onClick={() => void reset()} className={`${btn} border border-rose-400/40 text-[var(--ac-rose200)] hover:bg-rose-400/10`}>
          Politikayı sil
        </button>
        <button disabled={busy} onClick={() => void load()} className={`${btn} border border-[var(--t34)] text-[var(--sl300)] hover:bg-[var(--t12)]`}>
          ↻ Yenile
        </button>
        {msg && <span role="status" className="text-[11px] text-[var(--ac-emerald200)]">{msg}</span>}
        {err && <span role="alert" className="text-[11px] text-[var(--ac-rose200)]">{err}</span>}
      </div>
    </section>
  );
}
