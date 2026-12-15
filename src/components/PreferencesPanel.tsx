"use client";

/**
 * Kullanıcı tercihleri paneli (F3).
 *
 * **İki katman:** (1) hesap — `/api/profile/preferences` (girişli kurulumda
 * cihazlar arası taşınır), (2) cihaz — `localStorage` (`src/lib/prefsStore.ts`).
 * Cihaz katmanı olmadan panel statik demoda/çevrimdışıyken hiç açılmıyordu;
 * artık her ortamda açılır ve yalnız beyaz-listeli alanlar gönderilir.
 * Kaydetme sonucu **dürüstçe** yazılır: hangi katmana yazıldığı söylenir.
 */
import Link from "next/link";
import HelpDock from "@/components/HelpDock";
import { useCallback, useEffect, useRef, useState } from "react";
import { DEFAULT_PREFS, LAYOUTS, THEMES, WINDOW_PRESETS, type LayoutPref, type ThemeName, type UserPrefs } from "@/lib/prefs";
import {
  applyDisplayScale, applyTheme, clearStoredPrefs, loadStoredPrefs, mergeSources, saveStoredPrefs, type PrefSource,
} from "@/lib/prefsStore";
import {
  CONTRAST_SCALES, CONTRAST_SCALE_LABELS, CONTRAST_SCALE_NOTE, FONT_SCALES, FONT_SCALE_NOTE,
  contrastOverrides, fontScaleLabel, type ContrastScale, type FontScale,
} from "@/lib/displayScale";
import LayoutPicker from "@/components/LayoutPicker";
import {
  DISPLAY_FIELD_LABELS, prefsPatchForSave, type DisplayField, type OrgDisplayPolicy,
} from "@/lib/displayPolicy";
import {
  DEFAULT_SHORTCUTS, SHORTCUT_ACTIONS, SHORTCUT_LABELS, formatKeyList, loadShortcuts, parseKeyList,
  resetShortcuts, saveShortcuts, shortcutConflicts, type ShortcutAction,
} from "@/lib/shortcuts";
import { sanitizeShortcuts } from "@/lib/shortcuts";
import { apiFetch } from "@/lib/csrfClient";

export default function PreferencesPanel() {
  // İlk boyama **cihaz katmanından** yapılır (senkron, effect gerekmez): sayfa
  // açılır açılmaz kullanıcı kendi seçimini görür; sunucu kopyası gelince
  // birleştirilir. Aksi hâlde her açılışta "kayıtlı tercih yok" görünüyordu.
  const [prefs, setPrefs] = useState<UserPrefs | null>(() => (typeof window === "undefined" ? null : loadStoredPrefs()));
  const [defaults, setDefaults] = useState<UserPrefs | null>(null);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [source, setSource] = useState<PrefSource>("varsayılan");
  /** f-prefs: kurumun görünüm politikası (varsa) ve alan bazında kaynak. */
  const [displayPolicy, setDisplayPolicy] = useState<OrgDisplayPolicy | null>(null);
  const [displaySources, setDisplaySources] = useState<Record<DisplayField, "hesap" | "kurum"> | null>(null);
  const changedDisplay = useRef<Set<DisplayField>>(new Set());
  const [shortcuts, setShortcuts] = useState<Record<ShortcutAction, string[]>>(DEFAULT_SHORTCUTS);
  const [scMsg, setScMsg] = useState("");
  const [scBusy, setScBusy] = useState(false);
  const [scSource, setScSource] = useState<"hesap" | "kurum" | "cihaz">("cihaz");
  /** Kurum politikası bilgisi (varsa); yalnız bilgilendirme amaçlı gösterilir. */
  const [scPolicyName, setScPolicyName] = useState("");
  const [scPolicyActive, setScPolicyActive] = useState(false);
  /** Kurumun kilitlediği eylemler: tuşu kurumdan gelir, kişisel kayıt ezemez. */
  const [scLocked, setScLocked] = useState<ShortcutAction[]>([]);
  // Kendi parolasını değiştirme (w-auth). Dizin hesabında sunucu 409 döner.
  const [pw, setPw] = useState({ cur: "", next: "", again: "" });
  const [pwMsg, setPwMsg] = useState("");
  const [pwBusy, setPwBusy] = useState(false);

  const setKeys = (action: ShortcutAction, text: string) =>
    setShortcuts((s) => ({ ...s, [action]: parseKeyList(text) }));
  // Kısayol kaydı iki katmanlı: cihaz (her zaman) + hesap (girişliyse, cihazlar
  // arası). Çakışan atama hesap katmanında 409 ile reddedilir; sessizce
  // «ilk eylem kazanır» uygulanmaz.
  const saveSc = async () => {
    setScMsg(""); setScBusy(true);
    const ok = saveShortcuts(shortcuts);
    let serverMsg = "";
    let lockedNote = "";
    let serverSaved = false;
    try {
      const r = await apiFetch("/api/profile/preferences", {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ shortcuts }),
      });
      const d = (await r.json().catch(() => ({}))) as {
        ok?: boolean; error?: string; lockedIgnored?: ShortcutAction[]; shortcutsLocked?: ShortcutAction[];
        shortcuts?: Record<ShortcutAction, string[]>; note?: string;
      };
      if (r.ok && d.ok) {
        serverSaved = true;
        setScSource("hesap");
        setScLocked(d.shortcutsLocked ?? []);
        // Kilitli eylemler kurum değerine döner; panel sunucunun verdiğini gösterir.
        if (d.shortcuts) {
          const map = sanitizeShortcuts(d.shortcuts);
          setShortcuts(map);
          saveShortcuts(map);
        }
        if (d.lockedIgnored?.length) {
          lockedNote = `Kilitli eylemler kurum politikasından geldi: ${d.lockedIgnored.map((a) => SHORTCUT_LABELS[a]).join(", ")}.`;
        }
      } else serverMsg = d.error ?? `HTTP ${r.status}`;
    } catch (e) {
      serverMsg = e instanceof Error ? e.message : "sunucuya ulaşılamadı";
    }
    setScBusy(false);
    if (!ok && !serverSaved) { setScMsg("Kısayollar kaydedilemedi: tarayıcı depolaması kapalı ve hesaba yazılamadı."); return; }
    setScMsg(
      lockedNote ? `${lockedNote} ${ok ? "Bu tarayıcıya kurum değerleri yazıldı." : ""}`.trim()
      : ok && serverSaved
        ? "Kısayollar kaydedildi: bu tarayıcı + hesabınız (diğer cihazlarda açılışta yüklenir)."
        : ok
          ? `Bu tarayıcıya kaydedildi. Hesap katmanı yazılamadı${serverMsg ? ` (${serverMsg})` : ""}.`
          : "Yalnız hesaba kaydedildi (bu tarayıcıda depolama kapalı).",
    );
  };
  const resetSc = () => {
    const reset = { ...DEFAULT_SHORTCUTS };
    for (const action of scLocked) reset[action] = [...shortcuts[action]];
    setShortcuts(reset);
    saveShortcuts(reset);
    setScSource("cihaz");
    setScMsg("Varsayılan kısayollara dönüldü (bu tarayıcı). «Kısayolları kaydet» ile hesaba da yazılır.");
  };
  // Hesap kopyasını (varsa) çeker; yoksa cihaz kopyası gösterilir.
  const pullSc = async () => {
    setScMsg(""); setScBusy(true);
    try {
      const r = await apiFetch("/api/profile/preferences");
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const d = (await r.json()) as {
        shortcuts?: Record<ShortcutAction, string[]>; shortcutsSource?: string;
        shortcutsPolicy?: { updatedByName?: string } | null;
        shortcutsLocked?: ShortcutAction[];
      };
      setScPolicyActive(Boolean(d.shortcutsPolicy));
      setScPolicyName(d.shortcutsPolicy?.updatedByName ?? "");
      setScLocked(d.shortcutsLocked ?? []);
      if (d.shortcuts && (d.shortcutsSource === "hesap" || d.shortcutsSource === "kurum")) {
        const map = sanitizeShortcuts(d.shortcuts);
        setShortcuts(map);
        saveShortcuts(map);
        setScSource(d.shortcutsSource);
        setScMsg(d.shortcutsSource === "hesap"
          ? "Kısayollar hesabınızdan alındı ve bu tarayıcıya yazıldı."
          : "Hesabınızda kısayol kaydı yok; kurum politikasındaki varsayılanlar alındı.");
      } else {
        setShortcuts(loadShortcuts());
        setScSource("cihaz");
        setScMsg("Hesapta ve kurum politikasında kayıtlı kısayol yok; bu tarayıcıdaki atamalar gösteriliyor.");
      }
    } catch (e) {
      setShortcuts(loadShortcuts());
      setScSource("cihaz");
      setScMsg(`Hesaba ulaşılamadı (${e instanceof Error ? e.message : "hata"}); bu tarayıcıdaki atamalar gösteriliyor.`);
    } finally {
      setScBusy(false);
    }
  };
  const conflicts = shortcutConflicts(shortcuts);

  const changePassword = async () => {
    setPwMsg("");
    if (pw.next !== pw.again) { setPwMsg("Yeni parolalar eşleşmiyor."); return; }
    setPwBusy(true);
    try {
      const r = await apiFetch("/api/profile/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword: pw.cur, newPassword: pw.next }),
      });
      const d = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string; revokedSessions?: number };
      if (!r.ok || !d.ok) throw new Error(d.error ?? `Sunucu hatası (${r.status})`);
      setPw({ cur: "", next: "", again: "" });
      setPwMsg(`Parola değiştirildi. Bu oturum dışındaki ${d.revokedSessions ?? 0} oturum kapatıldı.`);
    } catch (e) {
      setPwMsg(e instanceof Error ? e.message : "Parola değiştirilemedi");
    } finally {
      setPwBusy(false);
    }
  };

  // Sunucu + cihaz katmanını birlikte okur. Sunucu yoksa (statik demo, oturum
  // düşmüş, çevrimdışı) cihaz kopyası kullanılır; ikisi de yoksa varsayılan —
  // ve bunun **varsayılan** olduğu kullanıcıya söylenir.
  const load = useCallback(async () => {
    setBusy(true); setMsg("");
    let server: Partial<UserPrefs> | null = null;
    let serverShortcuts: Record<ShortcutAction, string[]> | null = null;
    let serverShortcutSource: "hesap" | "kurum" | "" = "";
    let serverDisplay: Pick<UserPrefs, "theme" | "fontScale" | "contrast"> | null = null;
    let serverErr = "";
    let displayPolicyUnavailable = false;
    try {
      const r = await apiFetch("/api/profile/preferences");
      if (r.ok) {
        const d = (await r.json()) as {
          prefs?: Partial<UserPrefs>; defaults?: UserPrefs;
          shortcuts?: Record<ShortcutAction, string[]>; shortcutsSource?: string;
          shortcutsPolicy?: { updatedByName?: string } | null;
          shortcutsLocked?: ShortcutAction[];
          shortcutsPolicyAvailable?: boolean;
          display?: {
            values?: Partial<Pick<UserPrefs, "theme" | "fontScale" | "contrast">>;
            sources?: Record<DisplayField, "hesap" | "kurum">;
          } | null;
          displayPolicy?: OrgDisplayPolicy | null;
          displayPolicyAvailable?: boolean;
        };
        displayPolicyUnavailable = d.displayPolicyAvailable === false;
        server = d.prefs ?? null;
        if (d.defaults) setDefaults(d.defaults);
        if (d.displayPolicy !== undefined) setDisplayPolicy(d.displayPolicy ?? null);
        if (d.display) {
          // Kurum politikası uygulanmış etkin değerler; panel bunları gösterir.
          setDisplaySources(d.display.sources ?? null);
          const v = d.display.values;
          if (v?.theme && v.fontScale !== undefined && v.contrast) {
            serverDisplay = { theme: v.theme, fontScale: v.fontScale, contrast: v.contrast };
          }
        }
        setScPolicyActive(Boolean(d.shortcutsPolicy));
        setScPolicyName(d.shortcutsPolicy?.updatedByName ?? "");
        if (d.shortcutsPolicyAvailable !== false) setScLocked(d.shortcutsLocked ?? []);
        if (d.shortcuts && (d.shortcutsSource === "hesap" || d.shortcutsSource === "kurum")) {
          const map = sanitizeShortcuts(d.shortcuts);
          serverShortcuts = map;
          serverShortcutSource = d.shortcutsSource === "kurum" ? "kurum" : "hesap";
        }
      } else {
        serverErr = ((await r.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${r.status}`;
      }
    } catch (e) {
      serverErr = e instanceof Error ? e.message : "sunucuya ulaşılamadı";
    }
    const merged = mergeSources(server);
    // f-prefs: kurum politikası varsa etkin görünüm ondan gelir (kilit her zaman kazanır).
    const effectivePrefs: UserPrefs = serverDisplay
      ? { ...merged.prefs, ...serverDisplay }
      : merged.prefs;
    setPrefs(effectivePrefs);
    changedDisplay.current.clear();
    setSource(merged.source);
    // Hesapta kayıtlı kısayol varsa o kazanır ve cihaza yazılır; yoksa cihaz kopyası.
    if (serverShortcuts) {
      setShortcuts(serverShortcuts);
      saveShortcuts(serverShortcuts);
      setScSource(serverShortcutSource === "kurum" ? "kurum" : "hesap");
    } else {
      setShortcuts(loadShortcuts());
      setScSource("cihaz");
    }
    applyTheme(effectivePrefs.theme);
    // i-mobile: ölçek tercihi panelde seçildiği anda uygulanıyor; yüklenen kopya
    // (hesap ya da cihaz) açılışta aynı şekilde uygulanır.
    applyDisplayScale(effectivePrefs.fontScale, effectivePrefs.contrast);
    setBusy(false);
    const notes: string[] = [];
    if (merged.source === "cihaz") notes.push("Hesap tercihleri okunamadı; bu tarayıcıdaki kayıt yüklendi.");
    if (merged.source === "varsayılan") notes.push("Kayıtlı tercih bulunamadı; varsayılanlar gösteriliyor.");
    if (serverErr && merged.source !== "sunucu") notes.push(`Sunucu: ${serverErr}`);
    if (merged.warning) notes.push(merged.warning);
    if (displayPolicyUnavailable) notes.push("Kurum görünüm politikası okunamadı; gösterilen görünüm kurum politikası olarak doğrulanmadı.");
    setMsg(notes.join(" "));
  }, []);

  const save = async (next: UserPrefs) => {
    setBusy(true); setMsg("");
    // 1) Cihaz katmanı her zaman yazılır (çevrimdışı da çalışsın).
    const deviceSaved = saveStoredPrefs(next);
    applyTheme(next.theme);
    applyDisplayScale(next.fontScale, next.contrast);
    // 2) Hesap katmanı varsa güncellenir.
    let serverSaved = false;
    let serverErr = "";
    let displayIgnored: DisplayField[] = [];
    try {
      const r = await apiFetch("/api/profile/preferences", {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(prefsPatchForSave(next, [...changedDisplay.current])),
      });
      const d = (await r.json().catch(() => ({}))) as {
        ok?: boolean; prefs?: UserPrefs; error?: string;
        displayLockedIgnored?: DisplayField[]; displayNote?: string;
        displayLocked?: DisplayField[];
        displayPolicy?: OrgDisplayPolicy | null;
        display?: { values: Pick<UserPrefs, "theme" | "fontScale" | "contrast">; sources: Record<DisplayField, "hesap" | "kurum"> };
      };
      if (r.ok && d.prefs) {
        const effective = d.display ? { ...d.prefs, ...d.display.values } : { ...d.prefs, theme: next.theme, fontScale: next.fontScale, contrast: next.contrast };
        setPrefs(effective);
        if (d.display) setDisplaySources(d.display.sources);
        if (d.displayPolicy !== undefined) setDisplayPolicy(d.displayPolicy);
        saveStoredPrefs(effective);
        applyTheme(effective.theme);
        applyDisplayScale(effective.fontScale, effective.contrast);
        changedDisplay.current.clear();
        serverSaved = true;
        displayIgnored = d.displayLockedIgnored ?? [];
        if (d.displayLocked) setDisplayPolicy((p) => (p ? { ...p, locked: d.displayLocked! } : p));
      } else serverErr = d.error ?? `HTTP ${r.status}`;
    } catch (e) {
      serverErr = e instanceof Error ? e.message : "sunucuya ulaşılamadı";
    }
    setBusy(false);
    if (!deviceSaved && !serverSaved) { setMsg("Kaydedilemedi: tarayıcı depolaması kapalı ve sunucuya ulaşılamadı."); return; }
    if (deviceSaved && serverSaved) setSource("sunucu");
    else if (deviceSaved) setSource("cihaz");
    const base = deviceSaved && serverSaved
      ? "Kaydedildi: bu tarayıcı + hesabınız (cihazlar arası taşınır)."
      : deviceSaved
        ? `Bu tarayıcıya kaydedildi.${serverErr ? ` Hesap katmanı yazılamadı (${serverErr}) — giriş yapınca tekrar deneyin.` : ""}`
        : "Yalnız hesaba kaydedildi (bu tarayıcıda depolama kapalı).";
    // f-prefs: kilitli alanlara yazma denendiyse **açıkça** söylenir (sessiz yutma yok).
    setMsg(
      displayIgnored.length > 0
        ? `${base} Kurum politikası kilitledi: ${displayIgnored.map((f) => DISPLAY_FIELD_LABELS[f]).join(", ")} kurum değerinde kaldı.`
        : base,
    );
  };

  const reset = async () => {
    setBusy(true); setMsg("");
    clearStoredPrefs();
    changedDisplay.current.clear();
    applyTheme(DEFAULT_PREFS.theme);
    applyDisplayScale(DEFAULT_PREFS.fontScale, DEFAULT_PREFS.contrast);
    setPrefs({ ...DEFAULT_PREFS });
    setSource("varsayılan");
    let serverReset = false;
    try {
      const r = await apiFetch("/api/profile/preferences", { method: "DELETE" });
      const d = (await r.json().catch(() => ({}))) as { prefs?: UserPrefs; shortcuts?: Record<ShortcutAction, string[]>; display?: { values: Pick<UserPrefs, "theme" | "fontScale" | "contrast">; sources: Record<DisplayField, "hesap" | "kurum"> }; displayPolicy?: OrgDisplayPolicy | null };
      if (r.ok && d.prefs) {
        const effective = d.display ? { ...d.prefs, ...d.display.values } : d.prefs;
        setPrefs(effective);
        if (d.display) setDisplaySources(d.display.sources);
        if (d.displayPolicy !== undefined) setDisplayPolicy(d.displayPolicy);
        applyTheme(effective.theme);
        applyDisplayScale(effective.fontScale, effective.contrast);
        changedDisplay.current.clear();
        serverReset = true;
      }
      if (d.shortcuts) {
        const map = sanitizeShortcuts(d.shortcuts);
        setShortcuts(map);
        saveShortcuts(map);
      } else {
        setShortcuts(resetShortcuts());
      }
      setScSource("cihaz");
    } catch { /* çevrimdışı: cihaz kopyası silindi, bu yeterli */ }
    setBusy(false);
    setMsg(serverReset ? "Varsayılanlara dönüldü (cihaz + hesap)." : "Varsayılanlara dönüldü (bu tarayıcı).");
  };

  // Panel açılınca kendiliğinden yüklenir: statik demoda "önce düğmeye bas"
  // şartı, hiç yüklenmemiş boş ekran demekti.
  // Otomatik yükleme: yalnız bir kez. `setState` effect gövdesinde değil,
  // `load()` içindeki async akışta (veya kaynağı atamak için ref üzerinden) olur;
  // React kuralları senkron setState'i effect gövdesinde istemiyor.
  const autoRef = useRef(false);
  useEffect(() => {
    if (autoRef.current) return;
    autoRef.current = true;
    void load();
  }, [load]);

  const sel = "rounded border border-[var(--t34)] bg-[var(--t17)] px-2 py-1 text-xs text-[var(--sl200)]";
  /** f-prefs: kurumun kilitlediği görünüm alanları (kişisel kayıt ezemez). */
  const lockedFields: DisplayField[] = displayPolicy?.locked ?? [];
  const isLocked = (f: DisplayField) => lockedFields.includes(f);
  const sourceChip = (f: DisplayField) =>
    displaySources?.[f] === "kurum" ? (
      <span className="ml-1 rounded border border-[var(--ac-cyan300)]/40 px-1 py-0.5 text-[9px] font-bold text-[var(--ac-cyan300)]">
        kaynak: kurum
      </span>
    ) : null;

  return (
    <div className="mx-auto max-w-3xl p-6">
      <div className="flex items-center gap-2">
        <button onClick={() => void load()} disabled={busy} className="cursor-pointer rounded border border-[var(--sl500)]/40 px-2 py-1 text-[11px] font-bold text-[var(--ac-cyan200)] hover:bg-[var(--sl500)]/10 disabled:opacity-50">↻ Yenile</button>
        <span className="ml-auto"><HelpDock /></span>
      </div>
      <h1 className="text-lg font-black text-[var(--ac-cyan300)]">Kullanıcı tercihleri</h1>
      <p className="mt-1 text-xs text-[var(--sl400)]">
        Tercihleriniz <b>hesabınızda</b> (girişli kurulumda, cihazlar arası taşınır) ve <b>bu tarayıcıda</b> saklanır.
        Statik demoda yalnız tarayıcı katmanı vardır — seçimler yine kalıcıdır.
      </p>
      <p className="mt-1 text-[11px] text-[var(--sl500)]">
        Kaynak: <b>{source === "sunucu" ? "hesap" : source === "cihaz" ? "bu tarayıcı" : "varsayılan"}</b>
        {source === "varsayılan" && " — henüz kayıtlı bir seçiminiz yok."}
      </p>

      {displayPolicy && (
        <div role="note" className="mt-3 rounded-xl border border-[var(--ac-cyan300)]/35 bg-[var(--ac-cyan300)]/5 p-3">
          <p className="text-xs font-bold text-[var(--ac-cyan300)]">
            Kurumunuzun görünüm politikası uygulanıyor
            {displayPolicy.updatedByName ? <span className="font-normal text-[var(--sl400)]"> · son düzenleyen: {displayPolicy.updatedByName}</span> : null}
          </p>
          <p className="mt-1 text-[11px] leading-relaxed text-[var(--sl300)]">
            Ön tanımlı alanlar sizin seçmediğiniz sürece kurumdan gelir.
            {lockedFields.length > 0
              ? <> <b>Kilitli:</b> {lockedFields.map((f) => DISPLAY_FIELD_LABELS[f]).join(", ")} — bu alanlar kişisel kayıtla değiştirilemez.</>
              : " Kilitli alan yok; seçimleriniz geçerlidir."}
          </p>
        </div>
      )}
      {!prefs && <p className="mt-4 text-sm text-[var(--sl400)]">{msg || (busy ? "Yükleniyor…" : "Tercihler okunuyor…")}</p>}
      {prefs && (
        <div className="mt-4 space-y-4 rounded-xl border border-[var(--t34)] bg-[var(--t07)] p-4">
          <label className="block text-xs">
            <span className="font-bold text-[var(--sl200)]">Açılış düzeni</span>
            <LayoutPicker
              value={prefs.layout}
              onChange={(l) => setPrefs({ ...prefs, layout: l })}
              className="mt-1"
            />
            <span className="mt-0.5 block text-[10px] text-[var(--sl500)]">Seri seçildiğinde pencere ön ayarı bu değerle başlar (sonra elle değiştirilebilir). Dokunmatik cihazda şerit yatay kayar.</span>
          </label>

          <label className="block text-xs">
            <span className="font-bold text-[var(--sl200)]">Varsayılan pencere ön ayarı</span>
            <select className={`mt-1 w-full ${sel}`} value={prefs.defaultWindow} onChange={(e) => setPrefs({ ...prefs, defaultWindow: e.target.value })}>
              {WINDOW_PRESETS.map((w) => <option key={w || "yok"} value={w}>{w || "(varsayılan yok)"}</option>)}
            </select>
          </label>

          <label className="flex items-center gap-2 text-xs">
            <input type="checkbox" checked={prefs.autoHangingProtocol} onChange={(e) => setPrefs({ ...prefs, autoHangingProtocol: e.target.checked })} />
            Seri yüklendiğinde otomatik hanging protocol uygula
          </label>

          <label className="flex items-center gap-2 text-xs">
            <input type="checkbox" checked={prefs.autoSelectLatest} onChange={(e) => setPrefs({ ...prefs, autoSelectLatest: e.target.checked })} />
            Çalışma listesinde en yeni çalışmayı otomatik seç
          </label>

          <label className="block text-xs">
            <span className="font-bold text-[var(--sl200)]">{" "}Görünüm teması{sourceChip("theme")}</span>
            <select
              data-help-id="tercihler-tema"
              className={`mt-1 w-full ${sel} ${isLocked("theme") ? "opacity-60" : ""}`}
              aria-label="Görünüm teması"
              disabled={isLocked("theme")}
              title={isLocked("theme") ? "Bu alan kurum politikasıyla kilitli" : undefined}
              value={prefs.theme}
              onChange={(e) => {
                const theme = e.target.value as ThemeName;
                changedDisplay.current.add("theme");
                setPrefs({ ...prefs, theme });
                applyTheme(theme); // seçim anında görünür; kaydet ile kalıcılaşır
              }}
            >
              {THEMES.map((tm) => (
                <option key={tm} value={tm}>
                  {tm === "koyu" ? "Koyu (varsayılan)" : tm === "clinic-blue" ? "Klinik mavi" : tm === "slate-light" ? "Açık tema" : "Yüksek kontrast"}
                </option>
              ))}
            </select>
            <span className="mt-0.5 block text-[10px] text-[var(--sl500)]">
              Tema, görüntüleyicinin üst çubuğundaki seçiciyle aynı anahtarı (`atik-theme`) kullanır.
              {isLocked("theme") ? " Kurum politikası kilitledi; değişiklik uygulanmaz." : ""}
            </span>
          </label>

          {/* i-mobile: bölgesel yazı tipi ve kontrast ölçeği — seçim anında uygulanır. */}
          <div className="rounded-lg border border-[var(--t30)] bg-[var(--t05)] p-2">
            <p className="text-xs font-bold text-[var(--sl200)]">Yazı tipi ölçeği <span className="font-normal text-[var(--sl500)]">(bölgesel)</span>{sourceChip("fontScale")}</p>
            <div role="radiogroup" aria-label="Yazı tipi ölçeği" className="mt-1 flex flex-wrap gap-1">
              {FONT_SCALES.map((f) => {
                const on = prefs.fontScale === f;
                return (
                  <button
                    key={f}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    disabled={isLocked("fontScale")}
                    title={isLocked("fontScale") ? "Bu alan kurum politikasıyla kilitli" : undefined}
                    onClick={() => { changedDisplay.current.add("fontScale"); setPrefs({ ...prefs, fontScale: f }); applyDisplayScale(f, prefs.contrast); }}
                    className={`min-h-9 cursor-pointer rounded border px-2 py-1 text-[11px] font-bold disabled:cursor-not-allowed disabled:opacity-50 ${on ? "border-[var(--ac-cyan300)] bg-[var(--ac-cyan300)]/15 text-[var(--ac-cyan300)]" : "border-[var(--t34)] bg-[var(--t10)] text-[var(--sl400)] hover:text-[var(--sl200)]"}`}
                  >
                    {fontScaleLabel(f)}
                  </button>
                );
              })}
            </div>
            <p className="mt-1 text-[10px] text-[var(--sl500)]">{FONT_SCALE_NOTE}</p>
          </div>

          <div className="rounded-lg border border-[var(--t30)] bg-[var(--t05)] p-2">
            <p className="text-xs font-bold text-[var(--sl200)]">Kontrast ölçeği <span className="font-normal text-[var(--sl500)]">(bölgesel)</span>{sourceChip("contrast")}</p>
            <div role="radiogroup" aria-label="Kontrast ölçeği" className="mt-1 flex flex-wrap gap-1">
              {CONTRAST_SCALES.map((c) => {
                const on = prefs.contrast === c;
                const vars = contrastOverrides(c);
                return (
                  <button
                    key={c}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    disabled={isLocked("contrast")}
                    title={isLocked("contrast")
                      ? "Bu alan kurum politikasıyla kilitli"
                      : `${CONTRAST_SCALE_LABELS[c]}${Object.keys(vars).length ? ` — ${Object.keys(vars).join(", ")}` : ""}`}
                    onClick={() => { changedDisplay.current.add("contrast"); setPrefs({ ...prefs, contrast: c }); applyDisplayScale(prefs.fontScale, c); }}
                    className={`min-h-9 cursor-pointer rounded border px-2 py-1 text-[11px] font-bold disabled:cursor-not-allowed disabled:opacity-50 ${on ? "border-[var(--ac-cyan300)] bg-[var(--ac-cyan300)]/15 text-[var(--ac-cyan300)]" : "border-[var(--t34)] bg-[var(--t10)] text-[var(--sl400)] hover:text-[var(--sl200)]"}`}
                  >
                    {CONTRAST_SCALE_LABELS[c]}
                  </button>
                );
              })}
            </div>
            <p className="mt-1 text-[10px] text-[var(--sl500)]">{CONTRAST_SCALE_NOTE}</p>
            <p className="mt-0.5 text-[10px] text-[var(--sl600)]">
              Etkin ölçek: %{Math.round(prefs.fontScale * 100)} · {CONTRAST_SCALE_LABELS[prefs.contrast]}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-2">
            <button disabled={busy} onClick={() => void save(prefs)} className="cursor-pointer rounded bg-cyan-500 px-3 py-1.5 text-xs font-bold text-[var(--sl950)] hover:bg-cyan-400 disabled:opacity-50">Kaydet</button>
            <button disabled={busy} onClick={() => void reset()} className="cursor-pointer rounded border border-rose-400/40 px-3 py-1.5 text-xs font-bold text-[var(--ac-rose200)] hover:bg-rose-400/10 disabled:opacity-50">Varsayılana döndür</button>
            {msg && <span className="text-xs text-[var(--sl400)]">{msg}</span>}
          </div>

          {defaults && defaults.layout !== prefs.layout && <p className="text-[10px] text-[var(--sl500)]">Varsayılan düzen: {defaults.layout}</p>}
        </div>
      )}

      <div className="mt-4 space-y-2 rounded-xl border border-[var(--t34)] bg-[var(--t07)] p-4">
        <h2 className="text-sm font-black text-[var(--ac-cyan300)]" data-help-id="tercihler-kisayol">Klavye kısayolları</h2>
        <p className="text-[11px] text-[var(--sl400)]">
          Görüntüleyici kısayollarını kendiniz atayabilirsiniz. Birden çok tuş için virgülle ayırın (ör. <code>r, R2</code>).
          Boş bırakılan eylemde kısayol çalışmaz. Ayar <b>bu tarayıcıda</b> ve <b>hesabınızda</b> saklanır;
          girişli kurulumda başka cihazda açtığınızda hesap kopyası yüklenir.
          {scPolicyActive && (
            <> Kurumunuzun bir <b>varsayılan kısayol politikası</b> var{scPolicyName ? ` (son düzenleyen: ${scPolicyName})` : ""};
              kendi kaydınız yoksa bu varsayılanlar yüklenir.{" "}
              {scLocked.length > 0
                ? <><b>Kilitli eylemler</b> ({scLocked.map((a) => SHORTCUT_LABELS[a]).join(", ")}) kurum politikasından gelir; kişisel kayıt bunları ezmez.</>
                : <><b>Kaydettiğinizde kişisel atamalarınız kurum politikasını ezer.</b></>}</>
          )}
        </p>
        <div className="grid gap-2 sm:grid-cols-2">
          {SHORTCUT_ACTIONS.map((action) => (
            <label key={action} className="block text-xs">
              <span className="font-bold text-[var(--sl200)]">{SHORTCUT_LABELS[action]}</span>
              <input
                value={formatKeyList(shortcuts[action])}
                onChange={(e) => setKeys(action, e.target.value)}
                placeholder="(atanmadı)"
                disabled={scLocked.includes(action)}
                title={scLocked.includes(action) ? "Bu eylem kurum politikasında kilitli; tuşu kurum belirler." : undefined}
                aria-label={`${SHORTCUT_LABELS[action]} kısayolu`}
                className="mt-1 w-full rounded border border-[var(--t34)] bg-[var(--t17)] px-2 py-1 font-mono text-xs text-[var(--sl200)] disabled:opacity-50"
              />
              {scLocked.includes(action) && (
                <span className="mt-0.5 block text-[10px] text-[var(--ac-amber200)]">🔒 kurum politikası kilitledi</span>
              )}
            </label>
          ))}
        </div>
        {conflicts.length > 0 && (
          <p className="rounded border border-amber-400/40 bg-amber-400/10 px-2 py-1 text-[11px] text-[var(--ac-amber200)]">
            Çakışma: {conflicts.map((c) => `${c.key} → ${c.actions.map((a) => SHORTCUT_LABELS[a]).join(" / ")}`).join(" · ")}.
            Bu tarayıcıda listedeki ilk eylem çalışır; <b>hesaba kayıt reddedilir</b> — çakışmayı düzeltin.
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button onClick={() => void pullSc()} disabled={scBusy} className="cursor-pointer rounded border border-[var(--sl500)]/40 px-3 py-1.5 text-xs font-bold text-[var(--ac-cyan200)] hover:bg-[var(--sl500)]/10 disabled:opacity-50">Kısayolları getir (hesap + kurum + cihaz)</button>
          <button onClick={() => void saveSc()} disabled={scBusy} className="cursor-pointer rounded bg-cyan-500 px-3 py-1.5 text-xs font-bold text-[var(--sl950)] hover:bg-cyan-400 disabled:opacity-50">Kısayolları kaydet</button>
          <button onClick={resetSc} className="cursor-pointer rounded border border-rose-400/40 px-3 py-1.5 text-xs font-bold text-[var(--ac-rose200)] hover:bg-rose-400/10">Varsayılana döndür</button>
          <span className="text-[11px] text-[var(--sl500)]">Kaynak: <b>{scSource === "hesap" ? "hesabınız" : scSource === "kurum" ? "kurum politikası" : "bu tarayıcı"}</b></span>
          {scMsg && <span className="text-[var(--sl400)] text-xs">{scMsg}</span>}
        </div>
      </div>

      <div className="mt-4 rounded-xl border border-[var(--t30)] bg-[var(--t08)] p-4">
        <h2 className="text-sm font-black text-[var(--sl100)]">Parola değiştir</h2>
        <p className="text-[11px] text-[var(--sl400)]">
          Mevcut parolanızı doğrulayarak kendi parolanızı değiştirebilirsiniz. En az 12 karakter ve üç karakter sınıfı;
          kullanıcı adınızı içeremez. Değişiklikten sonra <b>diğer açık oturumlar kapatılır</b>.
          Parolanızı unuttuysanız yöneticinizden tek kullanımlık sıfırlama bağlantısı isteyin.
        </p>
        <div className="mt-2 grid gap-2 sm:grid-cols-3">
          <label className="block text-[11px] font-semibold text-[var(--sl400)]">Mevcut parola
            <input type="password" autoComplete="current-password" value={pw.cur} onChange={(e) => setPw({ ...pw, cur: e.target.value })}
              className="mt-1 w-full rounded border border-[var(--t34)] bg-[var(--t17)] px-2 py-1 text-xs text-[var(--sl200)]" />
          </label>
          <label className="block text-[11px] font-semibold text-[var(--sl400)]">Yeni parola
            <input type="password" autoComplete="new-password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })}
              className="mt-1 w-full rounded border border-[var(--t34)] bg-[var(--t17)] px-2 py-1 text-xs text-[var(--sl200)]" />
          </label>
          <label className="block text-[11px] font-semibold text-[var(--sl400)]">Yeni parola (tekrar)
            <input type="password" autoComplete="new-password" value={pw.again} onChange={(e) => setPw({ ...pw, again: e.target.value })}
              className="mt-1 w-full rounded border border-[var(--t34)] bg-[var(--t17)] px-2 py-1 text-xs text-[var(--sl200)]" />
          </label>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <button onClick={() => void changePassword()} disabled={pwBusy || !pw.cur || !pw.next || !pw.again}
            className="cursor-pointer rounded bg-cyan-500 px-3 py-1.5 text-xs font-bold text-[var(--sl950)] hover:bg-cyan-400 disabled:opacity-40">
            {pwBusy ? "Kaydediliyor…" : "Parolayı değiştir"}
          </button>
          {pwMsg && <span role="status" className="text-xs text-[var(--sl300)]">{pwMsg}</span>}
        </div>
      </div>

      <div className="mt-4 rounded-xl border border-cyan-400/40 bg-cyan-400/5 p-4">
        <h2 className="text-sm font-black text-[var(--ac-cyan200)]">Yardım ve resimli anlatım</h2>
        <p className="mt-1 text-[11.5px] leading-relaxed text-[var(--sl300)]">
          Ayarların arayüzde nerede olduğunu, bir çalışmanın nasıl açıldığını ve raporun nasıl onaylandığını
          <b> gerçek ekran görüntüleriyle</b> adım adım gösteren sayfa.
        </p>
        <div className="mt-2 flex flex-wrap gap-2">
          <Link href="/resimlianlatim" className="rounded border border-cyan-400/50 bg-cyan-500/10 px-2.5 py-1 text-[11px] font-bold text-[var(--ac-cyan200)] hover:bg-cyan-500/20">
            🖼 Resimli anlatım →
          </Link>
          <Link href="/yardim" className="rounded border border-[var(--sl500)]/40 px-2.5 py-1 text-[11px] font-bold text-[var(--sl200)] hover:bg-[var(--sl500)]/10">
            Yardım / S.S.S.
          </Link>
        </div>
      </div>
    </div>
  );
}
