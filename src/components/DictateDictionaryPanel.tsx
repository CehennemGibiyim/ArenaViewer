"use client";

/**
 * Dikte kurum sözlüğü yönetim ekranı (r-dictate).
 *
 * Yönetim → «Dikte sözlüğü». Bugüne kadar sözlük yalnız API ile
 * (`PUT /api/dictate/dictionary`) kurulabiliyordu; bu ekran kuruma
 * satır satır düzenleme, dosyadan içe aktarma ve yedek amaçlı dışa aktarma
 * verir.
 *
 * Doğrulama **istemcide yeniden yazılmaz**: içe aktarma dosyası
 * `dictateDictionaryFile.importDictionaryFile` ile çözülür (satır numaralı
 * hata listesi), kaydetme gövdesi de aynı sınırlardan geçer. Nihai karar
 * sunucudadır (400 + kod); istemci yalnız kullanıcıyı erken uyarır.
 *
 * Dürüst sınırlar (ekranda da yazılı):
 *  - Sözlük **konuşma tanıma değildir**: yalnız yazı düzeltmesidir, tanıma
 *    hâlâ tarayıcı motoruna bağlıdır (sunucu ASR motoru yok).
 *  - İçe aktarma **birleştirmez**, sözlüğün tamamını değiştirir.
 *  - Dosya serbest metindir: hasta adı/numarası yazılırsa yazılım bunu
 *    tespit etmez; girdi metinleri denetim kaydına kopyalanmaz (yalnız sayı).
 *  - Yalnız radyolog/yönetici yazabilir; okuma her oturuma açıktır.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { apiFetch } from "@/lib/csrfClient";
import {
  DICT_LIMITS, DICT_MIN_FROM, dictionarySummary, normalizeEntry, type DictEntry,
} from "@/lib/dictateDictionary";
import {
  exportDictionaryCsv, exportDictionaryFilename, importDictionaryFile, mergeDictionary,
  type MergeStrategy,
} from "@/lib/dictateDictionaryFile";

interface Props {
  onFlash: (message: string) => void;
}

interface Payload {
  entries?: DictEntry[];
  summary?: string;
  skipped?: number;
  error?: string;
  code?: string;
}

const card = "rounded-xl border border-[var(--t30)] bg-[var(--t06)] p-4";
const input = "rounded-lg border border-[var(--t30)] bg-[var(--t10)] px-2.5 py-1.5 text-xs text-[var(--sl100)] focus:border-cyan-400/50 focus:outline-none";
const btn = "cursor-pointer rounded-lg px-3 py-1.5 text-xs font-bold";

export default function DictateDictionaryPanel({ onFlash }: Props) {
  const [entries, setEntries] = useState<DictEntry[]>([]);
  const [summary, setSummary] = useState("Kurum sözlüğü boş.");
  const [skipped, setSkipped] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [flashMsg, setFlashMsg] = useState("");
  const [importErrors, setImportErrors] = useState<string[]>([]);
  const [importFormat, setImportFormat] = useState<string>("");
  // İçe aktarma kipi: değiştir (varsayılan) ya da mevcut sözlükle birleştir.
  const [importMode, setImportMode] = useState<"degistir" | "birlestir">("degistir");
  const [mergeStrategy, setMergeStrategy] = useState<MergeStrategy>("gelen-kazanir");
  const [query, setQuery] = useState("");
  // Tek satır formu
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [rowErr, setRowErr] = useState("");
  const fileRef = useRef<HTMLInputElement | null>(null);

  const load = useCallback(async () => {
    setErr("");
    const r = await apiFetch("/api/dictate/dictionary");
    const data = (await r.json().catch(() => ({}))) as Payload;
    if (!r.ok) { setErr(data.error ?? "Sözlük okunamadı."); return; }
    const list = Array.isArray(data.entries) ? data.entries : [];
    setEntries(list);
    setSummary(data.summary ?? dictionarySummary(list));
    setSkipped(typeof data.skipped === "number" ? data.skipped : 0);
  }, []);

  useEffect(() => { void Promise.resolve().then(load); }, [load]);

  const save = async (next: DictEntry[], note: string) => {
    setBusy(true); setErr("");
    const r = await apiFetch("/api/dictate/dictionary", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ entries: next }),
    });
    const data = (await r.json().catch(() => ({}))) as Payload;
    setBusy(false);
    if (!r.ok) {
      setErr(data.code ? `${data.error ?? "Sözlük yazılamadı."} (${data.code})` : (data.error ?? "Sözlük yazılamadı."));
      return false;
    }
    const list = Array.isArray(data.entries) ? data.entries : next;
    setEntries(list);
    setSummary(data.summary ?? dictionarySummary(list));
    setSkipped(0);
    setFlashMsg(note);
    onFlash(note);
    return true;
  };

  const addRow = async () => {
    setRowErr("");
    const e = normalizeEntry({ from, to });
    if (!e.ok) { setRowErr(e.error); return; }
    if (entries.length >= DICT_LIMITS.entries) {
      setRowErr(`Sözlük en fazla ${DICT_LIMITS.entries} giriş taşıyabilir.`);
      return;
    }
    const dup = entries.some((x) => x.from.toLocaleLowerCase("tr-TR") === e.value.from.toLocaleLowerCase("tr-TR"));
    if (dup) { setRowErr("Bu yanlış metin sözlükte zaten var; satırı düzenleyin."); return; }
    const ok = await save([...entries, e.value], `«${e.value.from}» sözlüğe eklendi.`);
    if (ok) { setFrom(""); setTo(""); }
  };

  const removeRow = async (row: DictEntry) => {
    await save(entries.filter((x) => !(x.from === row.from && x.to === row.to)), `«${row.from}» sözlükten çıkarıldı.`);
  };

  const onFile = async (file: File) => {
    setImportErrors([]);
    setImportFormat("");
    setFlashMsg("");
    const text = await file.text();
    const res = importDictionaryFile(text);
    setImportFormat(res.format ?? "");
    if (!res.ok) {
      setImportErrors(res.errors.slice(0, 20));
      if (res.errors.length > 20) setImportErrors([...res.errors.slice(0, 20), `… ve ${res.errors.length - 20} hata daha.`]);
      return;
    }
    if (res.entries.length === 0) {
      setImportErrors(["Dosyada giriş yok; sözlük değiştirilmedi."]);
      return;
    }
    if (importMode === "birlestir") {
      const m = mergeDictionary(entries, res.entries, mergeStrategy);
      if (!m.ok) {
        setImportErrors([m.error ?? "Birleştirme reddedildi; sözlük değişmedi."]);
        return;
      }
      const conflictNote = m.conflicts.length > 0
        ? (mergeStrategy === "mevcut-kazanir" ? ` ${m.conflicts.length} çakışmada mevcut değer korundu.` : ` ${m.conflicts.length} çakışma dosyayla güncellendi.`)
        : "";
      await save(m.entries, `Birleştirildi: ${m.added} eklendi, ${m.updated} güncellendi, ${m.kept} korundu.${conflictNote}`);
      return;
    }
    await save(res.entries, `${res.entries.length} giriş ${res.format === "json" ? "JSON" : "CSV"} dosyasından yüklendi.`);
  };

  const download = () => {
    const blob = new Blob([exportDictionaryCsv(entries)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = exportDictionaryFilename(new Date());
    a.click();
    URL.revokeObjectURL(url);
    setFlashMsg(`${entries.length} giriş CSV olarak indirildi.`);
  };

  const template = () => {
    const blob = new Blob([exportDictionaryCsv([
      { from: "kranial bt", to: "Kraniyal BT" },
      { from: "pa grafisi", to: "PA akciğer grafisi" },
    ])], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "dikte-sozlugu-ornek.csv";
    a.click();
    URL.revokeObjectURL(url);
  };

  const shown = useMemo(() => {
    const q = query.trim().toLocaleLowerCase("tr-TR");
    if (!q) return entries;
    return entries.filter((e) => e.from.toLocaleLowerCase("tr-TR").includes(q) || e.to.toLocaleLowerCase("tr-TR").includes(q));
  }, [entries, query]);

  return (
    <div className="space-y-3" data-testid="dictate-dictionary">
      <div className={`${card} flex flex-wrap items-center gap-2`}>
        <b className="text-sm text-[var(--sl100)]">Dikte · kurum sözlüğü</b>
        <span className="text-[11px] text-[var(--sl500)]">
          «yanlış → doğru» çiftleri dikte çıktısına ve sunucu normalizasyonuna uygulanır
        </span>
        <button className={`${btn} ml-auto border border-[var(--sl500)]/40 text-[var(--sl300)]`} onClick={() => void load()}>↻ Yenile</button>
      </div>

      <div className={card}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <b className="text-xs text-[var(--sl200)]">Sözlük durumu</b>
          <span className="text-[10.5px] text-[var(--sl500)]">
            anahtar {DICT_MIN_FROM}–{DICT_LIMITS.from} · karşılık ≤ {DICT_LIMITS.to} · en çok {DICT_LIMITS.entries} giriş
          </span>
        </div>
        <div className="mt-1 text-[11px] text-[var(--sl300)]" data-testid="dict-summary">{summary}</div>
        {skipped > 0 && (
          <div className="mt-1 rounded border border-amber-400/40 bg-amber-400/10 px-2 py-1 text-[10.5px] text-[var(--ac-amber200)]">
            {skipped} bozuk satır okunurken atlandı. Dikteye uygulanmaz; düzeltmek için satırı yeniden ekleyin ya da dosyadan yükleyin.
          </div>
        )}
        {err && <div className="mt-2 rounded border border-rose-400/40 bg-rose-400/10 px-2 py-1 text-[10.5px] text-[var(--ac-rose300)]" data-testid="dict-error">{err}</div>}
        {flashMsg && !err && <div className="mt-2 rounded border border-emerald-400/40 bg-emerald-400/10 px-2 py-1 text-[10.5px] text-[var(--ac-emerald300)]">{flashMsg}</div>}
      </div>

      <div className={`${card} space-y-2`}>
        <b className="text-xs text-[var(--sl200)]">Yeni giriş</b>
        <div className="flex flex-wrap items-end gap-2 text-[10.5px] text-[var(--sl500)]">
          <label className="min-w-[200px] flex-1">Yanlış yazılan (tanınan) metin
            <input className={`${input} mt-0.5 block w-full`} value={from} maxLength={DICT_LIMITS.from} placeholder="kranial bt" onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label className="min-w-[200px] flex-1">Doğru karşılığı
            <input className={`${input} mt-0.5 block w-full`} value={to} maxLength={DICT_LIMITS.to} placeholder="Kraniyal BT" onChange={(e) => setTo(e.target.value)} />
          </label>
          <button
            className={`${btn} border border-cyan-400/50 text-[var(--ac-cyan200)] hover:bg-cyan-400/10 disabled:opacity-50`}
            disabled={busy || !from.trim() || !to.trim()}
            onClick={() => void addRow()}
          >+ Ekle</button>
        </div>
        {rowErr && <p className="text-[10.5px] text-[var(--ac-rose300)]" data-testid="dict-row-error">{rowErr}</p>}
        <p className="text-[10px] leading-relaxed text-[var(--sl500)]">
          Eşleşme Türkçe harf sınırlarına saygı duyar («BT» → «BTX» içinde yakalanmaz), İ/I/ı katlanır ve uzun anahtar önce uygulanır.
          Anahtar küçük/büyük harf farkıyla aynıysa yinelenen sayılır.
        </p>
      </div>

      <div className={`${card} space-y-2`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <b className="text-xs text-[var(--sl200)]">Dosyadan içe / dışa aktarma</b>
          <span className="text-[10.5px] text-[var(--sl500)]">CSV (yanlis,dogru) · TSV · JSON · en çok {DICT_LIMITS.entries} satır</span>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[10.5px] text-[var(--sl500)]">
          <label>İçe aktarma
            <select aria-label="İçe aktarma biçimi" data-testid="dict-import-mode" value={importMode} onChange={(e) => setImportMode(e.target.value as "degistir" | "birlestir")} className={`${input} ml-1`}>
              <option value="degistir">Değiştir (dosya sözlüğün tamamı)</option>
              <option value="birlestir">Birleştir (dosyayla kaynaştır)</option>
            </select>
          </label>
          {importMode === "birlestir" && (
            <label>Çakışmada
              <select aria-label="Birleştirme çakışma stratejisi" data-testid="dict-merge-strategy" value={mergeStrategy} onChange={(e) => setMergeStrategy(e.target.value as MergeStrategy)} className={`${input} ml-1`}>
                <option value="gelen-kazanir">dosya kazansın</option>
                <option value="mevcut-kazanir">mevcut korunsun</option>
                <option value="catisma-reddet">reddedilsin (hiçbir şey değişmez)</option>
              </select>
            </label>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={fileRef}
            type="file"
            accept=".csv,.tsv,.txt,.json,text/csv,text/plain,application/json"
            className="hidden"
            aria-label="Sözlük dosyası seç (CSV, TSV veya JSON)"
            data-testid="dict-file"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void onFile(f);
              e.target.value = "";
            }}
          />
          <button className={`${btn} border border-[var(--t40)] text-[var(--sl200)] hover:bg-[var(--t10)] disabled:opacity-50`} disabled={busy} onClick={() => fileRef.current?.click()}>⬆ Dosya seç…</button>
          <button className={`${btn} border border-[var(--t40)] text-[var(--sl200)] hover:bg-[var(--t10)] disabled:opacity-50`} disabled={busy || entries.length === 0} onClick={download}>⬇ CSV indir ({entries.length})</button>
          <button className={`${btn} border border-[var(--t40)] text-[var(--sl200)] hover:bg-[var(--t10)]`} onClick={template}>Örnek şablon</button>
          {importFormat && <span className="text-[10.5px] text-[var(--sl500)]">sezilen biçim: <b className="font-mono">{importFormat}</b></span>}
        </div>
        {importErrors.length > 0 && (
          <div className="rounded border border-rose-400/40 bg-rose-400/10 p-2 text-[10.5px] text-[var(--ac-rose300)]" data-testid="dict-import-errors">
            <b>Dosya yüklenmedi</b> — sözlük değişmedi. Düzeltilecek satırlar:
            <ul className="mt-1 list-inside list-disc space-y-0.5 font-mono text-[10px]">
              {importErrors.map((m, i) => <li key={i}>{m}</li>)}
            </ul>
          </div>
        )}
        <p className="text-[10px] leading-relaxed text-[var(--sl500)]">
          «Değiştir» kipinde dosya sözlüğün tamamı sayılır — dosyada olmayan mevcut girişler düşer; önce «CSV indir» ile yedek alın.
          «Birleştir» kipi mevcut girişleri korur, çakışmada seçilen kural uygulanır («reddedilsin» seçilirse çakışmada sözlük değişmez). Sürüm geçmişi tutulmaz.
          Dosya tarayıcıda okunur; sunucuya yalnız doğrulanmış çiftler gider.
          Dosya serbest metindir — içine hasta adı/numarası yazılmamalıdır (yazılım bunu tespit edemez).
        </p>
      </div>

      <div className={`${card} space-y-2`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <b className="text-xs text-[var(--sl200)]">Girişler ({entries.length}/{DICT_LIMITS.entries})</b>
          <input className={`${input} w-48`} value={query} placeholder="Süz… (yanlış ya da karşılık)" aria-label="Sözlükte süz" onChange={(e) => setQuery(e.target.value)} />
        </div>
        {entries.length === 0 && (
          <div className="text-[10.5px] text-[var(--sl500)]">Sözlük boş; dikte yalnız yerleşik tıbbi sözlükle düzeltiliyor.</div>
        )}
        {entries.length > 0 && shown.length === 0 && (
          <div className="text-[10.5px] text-[var(--sl500)]">Süzgeçle eşleşen giriş yok.</div>
        )}
        {shown.length > 0 && (
          <table className="w-full text-[11px]">
            <thead className="bg-[var(--t06)] text-left text-[var(--sl500)]">
              <tr>{["Yanlış (tanınan)", "Doğru", ""].map((h) => <th key={h} className="border-b border-[var(--t25)] px-2 py-1.5 font-semibold">{h}</th>)}</tr>
            </thead>
            <tbody>
              {shown.map((row) => (
                <tr key={`${row.from}|${row.to}`} className="hover:bg-[var(--t14)]">
                  <td className="border-b border-[var(--t18)] px-2 py-1 font-mono text-[10.5px] text-[var(--sl300)]">{row.from}</td>
                  <td className="border-b border-[var(--t18)] px-2 py-1 text-[10.5px] text-[var(--sl200)]">{row.to}</td>
                  <td className="border-b border-[var(--t18)] px-2 py-1 text-right">
                    <button
                      className="cursor-pointer rounded border border-rose-400/40 px-1.5 text-[9.5px] text-[var(--ac-rose300)] hover:bg-rose-400/10 disabled:opacity-50"
                      disabled={busy}
                      aria-label={`«${row.from}» girişini sil`}
                      onClick={() => void removeRow(row)}
                    >✕</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="rounded-xl border border-amber-400/30 bg-amber-400/5 p-3 text-[10.5px] leading-relaxed text-[var(--ac-amber200)]">
        <b>Dürüst sınır:</b> bu sözlük bir <b>konuşma tanıma motoru değildir</b> — yalnız yazı düzeltmesidir; tanıma hâlâ tarayıcı
        motoruna bağlıdır (Türkçe tıbbi akustik model ve sunucu ASR yok). Girdiler kurum kapsamında saklanır; yazmalar denetime
        yalnız <b>giriş sayısı</b> olarak yazılır (metinler denetim kaydına kopyalanmaz). Okuma her oturuma açık, yazma yalnız
        radyolog/yönetici yetkisindedir.
      </div>
    </div>
  );
}
