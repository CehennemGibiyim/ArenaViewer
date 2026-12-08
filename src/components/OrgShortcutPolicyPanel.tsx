"use client";

/**
 * Yönetim → Kurum politikası: kurumun **varsayılan kısayol** haritası (f-prefs).
 *
 * Neden ayrı bileşen: AdminPanel zaten büyük; politika kendi yükleme/kayıt
 * yaşam döngüsünü taşır ve `/tercihler` kısayol düzenleyicisiyle aynı tuş
 * sözlüğünü kullanır. Politika **kilit değildir**: kullanıcı kendi kaydını
 * yazarsa o geçerlidir; panel bunu açıkça söyler.
 */
import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/lib/csrfClient";
import {
  DEFAULT_SHORTCUTS, SHORTCUT_ACTIONS, SHORTCUT_LABELS, formatKeyList, parseKeyList, sanitizeShortcuts,
  shortcutConflicts, type ShortcutAction,
} from "@/lib/shortcuts";
import type { ShortcutMap } from "@/lib/prefsShortcuts";

interface Policy {
  org: string;
  shortcuts: ShortcutMap;
  /** Kişisel kaydın ezemeyeceği eylemler (kurum kilidi). */
  locked?: ShortcutAction[];
  updatedByName: string;
  updatedAt: string;
}

interface PolicyResponse {
  ok?: boolean;
  org?: string;
  orgLabel?: string;
  policy?: Policy | null;
  error?: string;
  conflicts?: { key: string; actions: string[] }[];
}

const card = "rounded-xl border border-[var(--t30)] bg-[var(--t08)] p-4";
const input = "mt-1 w-full rounded border border-[var(--t34)] bg-[var(--t17)] px-2 py-1 font-mono text-xs text-[var(--sl200)]";
const btn = "cursor-pointer rounded px-3 py-1.5 text-xs font-bold disabled:opacity-50";

export default function OrgShortcutPolicyPanel() {
  const [map, setMap] = useState<ShortcutMap>({ ...DEFAULT_SHORTCUTS });
  /** Kurumun kilitlediği eylemler: kişisel kayıt bunları ezemez. */
  const [locked, setLocked] = useState<ShortcutAction[]>([]);
  const [policy, setPolicy] = useState<Policy | null>(null);
  const [orgLabel, setOrgLabel] = useState("");
  const [org, setOrg] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  const load = useCallback(async () => {
    setBusy(true); setErr(""); setMsg("");
    try {
      const r = await apiFetch("/api/admin/preferences/shortcuts");
      const d = (await r.json().catch(() => ({}))) as PolicyResponse;
      if (!r.ok) { setErr(d.error ?? `HTTP ${r.status}`); return; }
      setPolicy(d.policy ?? null);
      setOrg(d.org ?? "");
      setOrgLabel(d.orgLabel ?? "");
      setMap(d.policy?.shortcuts ? { ...d.policy.shortcuts } : { ...DEFAULT_SHORTCUTS });
      setLocked(d.policy?.locked ?? []);
      setMsg(d.policy ? "Kurum politikası yüklendi." : "Kayıtlı kurum politikası yok; yerleşik varsayılanlar gösteriliyor.");
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Sunucuya ulaşılamadı");
    } finally { setBusy(false); }
  }, []);

  useEffect(() => { void Promise.resolve().then(load); }, [load]);

  const save = async () => {
    setBusy(true); setErr(""); setMsg("");
    try {
      const r = await apiFetch("/api/admin/preferences/shortcuts", {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ shortcuts: sanitizeShortcuts(map), locked }),
      });
      const d = (await r.json().catch(() => ({}))) as PolicyResponse;
      if (!r.ok) {
        const conflicts = (d.conflicts ?? []).map((c) => `${c.key} → ${c.actions.join(" / ")}`).join(" · ");
        setErr(`${d.error ?? `HTTP ${r.status}`}${conflicts ? ` (${conflicts})` : ""}`);
        return;
      }
      setPolicy(d.policy ?? null);
      setLocked(d.policy?.locked ?? []);
      setOrgLabel(d.orgLabel ?? orgLabel);
      setMsg(
        (d.policy?.locked?.length ?? 0) > 0
          ? "Kurum politikası kaydedildi. Kilitli eylemlerin tuşu kişisel kayıttan ezilemez; diğerleri yalnız varsayılandır."
          : "Kurum politikası kaydedildi. Kişisel kaydı olmayan kullanıcılar bir sonraki açılışta bu varsayılanları alır.",
      );
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Sunucuya ulaşılamadı");
    } finally { setBusy(false); }
  };

  const reset = async () => {
    if (!window.confirm("Kurum kısayol politikası silinsin mi? Kullanıcıların kişisel kayıtları korunur; kaydı olmayanlar yerleşik varsayılana döner.")) return;
    setBusy(true); setErr(""); setMsg("");
    try {
      const r = await apiFetch("/api/admin/preferences/shortcuts", { method: "DELETE" });
      const d = (await r.json().catch(() => ({}))) as PolicyResponse;
      if (!r.ok) { setErr(d.error ?? `HTTP ${r.status}`); return; }
      setPolicy(null);
      setMap({ ...DEFAULT_SHORTCUTS });
      setLocked([]);
      setMsg("Kurum politikası silindi; kullanıcılar kendi kayıtlarına veya yerleşik varsayılana döner.");
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Sunucuya ulaşılamadı");
    } finally { setBusy(false); }
  };

  const conflicts = shortcutConflicts(map);

  return (
    <div className={`mt-4 ${card}`}>
      <h2 className="text-sm font-black text-[var(--ac-cyan300)]">Kurum kısayol politikası</h2>
      <p className="mt-1 text-[11px] text-[var(--sl400)]">
        Kurumunuzdaki kullanıcılar için <b>varsayılan</b> görüntüleyici kısayollarını tanımlayın.
        Kullanıcı kendi kısayollarını kaydederse <b>kişisel atama kazanır</b>; politika kilit değildir.
        Tanımlı politika, hesabında kısayol kaydı olmayan kullanıcılara (ve yeni hesaplara) uygulanır.
        Bir eylemi <b>kilitle</b> seçerseniz o eylemin tuşu her kullanıcıda kurum değerinden gelir
        (kişisel atama ezemez) — kilitli eylem <b>tuşsuz olamaz</b>.
      </p>
      <p className="mt-1 text-[11px] text-[var(--sl500)]">
        Kapsam: <b>{orgLabel || (org ? `Kurum: ${org}` : "Kurum atanmamış hesaplar (org tanımsız)")}</b>
        {policy && (
          <> · son kayıt: <b>{policy.updatedByName || "bilinmiyor"}</b>
            {policy.updatedAt ? ` · ${new Date(policy.updatedAt).toLocaleString("tr-TR")}` : ""}</>
        )}
      </p>

      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        {SHORTCUT_ACTIONS.map((action) => (
          <div key={action} className="block text-xs">
            <label className="block">
              <span className="font-bold text-[var(--sl200)]">{SHORTCUT_LABELS[action]}</span>
              <input
                value={formatKeyList(map[action])}
                onChange={(e) => setMap((m) => ({ ...m, [action]: parseKeyList(e.target.value) }))}
                placeholder="(atanmadı)"
                aria-label={`Kurum varsayılanı: ${SHORTCUT_LABELS[action]}`}
                className={input}
              />
            </label>
            <label className="mt-1 flex items-center gap-1 text-[10.5px] text-[var(--sl400)]">
              <input
                type="checkbox"
                checked={locked.includes(action)}
                onChange={(e) => setLocked((l) => (e.target.checked ? [...l, action] : l.filter((x) => x !== action)))}
                aria-label={`${SHORTCUT_LABELS[action]} eylemini kilitle`}
              />
              kilitle (kişisel atama ezemez)
            </label>
          </div>
        ))}
      </div>

      {conflicts.length > 0 && (
        <p className="mt-2 rounded border border-amber-400/40 bg-amber-400/10 px-2 py-1 text-[11px] text-[var(--ac-amber200)]">
          Çakışma: {conflicts.map((c) => `${c.key} → ${c.actions.map((a) => SHORTCUT_LABELS[a]).join(" / ")}`).join(" · ")}.
          Çakışan politika <b>kaydedilmez</b> (sunucu 409 döner); düzeltin.
        </p>
      )}
      {err && <p className="mt-2 rounded border border-rose-400/40 bg-rose-400/10 px-2 py-1 text-[11px] text-[var(--ac-rose200)]">{err}</p>}
      {msg && <p className="mt-2 text-[11px] text-[var(--sl400)]">{msg}</p>}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button onClick={() => void load()} disabled={busy}
          className={`${btn} border border-[var(--sl500)]/40 text-[var(--ac-cyan200)] hover:bg-[var(--sl500)]/10`}>
          Yenile
        </button>
        <button onClick={() => void save()} disabled={busy}
          className={`${btn} bg-cyan-500 text-[var(--sl950)] hover:bg-cyan-400`}>
          {busy ? "Kaydediliyor…" : "Politikayı kaydet"}
        </button>
        <button onClick={() => void reset()} disabled={busy || !policy}
          className={`${btn} border border-rose-400/40 text-[var(--ac-rose200)] hover:bg-rose-400/10`}>
          Politikayı sil
        </button>
        <span className="text-[11px] text-[var(--sl500)]">
          Üst sınır: eylem başına 4 tuş; boş alan «kısayol yok» demektir.
          {locked.length > 0 ? ` Kilitli eylem: ${locked.length}.` : " Kilit yok: politika yalnız varsayılan."}
        </span>
      </div>
    </div>
  );
}
