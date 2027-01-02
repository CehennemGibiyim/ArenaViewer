/**
 * Dikte kurum sözlüğü — **içe/dışa aktarma** dosya katmanı (r-dictate).
 *
 * Neden: sözlük kurulduktan sonra kurumun onu yedeklemesi, başka bir kuruma/
 * ortama taşıması ya da bir meslektaşından hazır liste alması gerekiyordu;
 * bugüne kadar tek yol API'ye JSON PUT etmekti. Bu modül dosya biçimini
 * **saf** olarak okur/yazar; doğrulamanın tamamı
 * `dictateDictionary.normalizeDictionary` içindedir (tek kaynak, ayrı kural
 * yazılmaz — iki yerde doğrulama sessiz ayrışma üretirdi).
 *
 * Biçimler:
 *  - **JSON** — `[{from,to}]` ya da `{entries:[…]}` (API gövdesiyle aynı).
 *  - **CSV/TSV** — başlık satırı `yanlis,dogru` (TR) ya da `from,to` (EN);
 *    ayırıcı ilk satırdan sezilir (`,`, `;`, `\t`), çift tırnak desteklenir.
 *  - Dışa aktarım her zaman UTF-8 CSV (`from,to` başlığı) + `\r\n` satır
 *    sonu: Excel'in Türkçe yerel ayarında ayırıcı olarak `;` beklendiği için
 *    BOM **eklenir** ama `;` yerine `,` kullanılır → hücre içinde `;` geçen
 *    metin bozulmaz.
 *
 * Dürüst sınırlar (UI'da da yazılı):
 *  - İçe aktarma varsayılanı **değiştirir**: dosya sözlüğün tamamı sayılır.
 *    Kurumun mevcut girişleri dosyada yoksa düşer — bu yüzden arayüz önce
 *    mevcut listeyi dışa aktarmayı önerir. İsteğe bağlı **birleştirme**
 *    (`mergeDictionary`) çakışmayı stratejiyle çözer; sürüm geçmişi tutmaz
 *    (değiştirme öncesi yedek yine dışa aktarmadır).
 *  - Dosya **serbest metindir**: içine hasta adı/numarası yazılırsa yazılım
 *    bunu tespit etmez (yalnız uzunluk ve karakter kümesi denetlenir). Dosya
 *    tarayıcıda işlenir; sunucuya yalnız doğrulanmış çiftler gider.
 *  - En çok `DICT_LIMITS.entries` giriş; satır numarası kullanıcıya
 *    raporlanır, sessiz kırpma yoktur.
 */
import {
  DICT_LIMITS, dictKey, normalizeDictionary, normalizeEntry, type DictEntry,
} from "./dictateDictionary";

export type ImportFormat = "json" | "csv";

export interface ImportResult {
  ok: boolean;
  /** Geçerli girişler (`ok` iken sözlüğün tamamı). */
  entries: DictEntry[];
  /** Biçim sezimi (kullanıcıya "CSV okundu" demek için). */
  format: ImportFormat | null;
  /** İnsan okur hata listesi; satır numarası dosyadaki 1-tabanlı satırdır. */
  errors: string[];
  /** Yinelenecek uyarılar (ör. yinelenen satır — sözlük reddeder). */
  skipped: number;
}

const fail = (format: ImportFormat | null, errors: string[], skipped = 0): ImportResult => ({
  ok: false,
  entries: [],
  format,
  errors,
  skipped,
});

const stripBom = (t: string) => (t.charCodeAt(0) === 0xfeff ? t.slice(1) : t);

/** CSV metnini satırlara ayırır (tırnak içi ayırıcı korunur, `""` kaçışı). */
export function splitCsvRows(text: string, delim: string): string[][] {
  const rows: string[][] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const cells: string[] = [];
    let cur = "";
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quoted) {
        if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
        else if (ch === '"') quoted = false;
        else cur += ch;
      } else if (ch === '"') quoted = true;
      else if (ch === delim) { cells.push(cur); cur = ""; }
      else cur += ch;
    }
    cells.push(cur);
    rows.push(cells.map((c) => c.trim()));
  }
  return rows;
}

/** Başlık satırından ayırıcı sezimi: sekmeyi, `;`, `,` sırasıyla dener. */
function detectDelimiter(line: string): string {
  if (line.includes("\t")) return "\t";
  if (line.includes(";")) return ";";
  return ",";
}

/** Başlık hücresi → sütun rolü; tanınmayan başlık `null` (uydurma yok). */
function columnRole(cell: string): "from" | "to" | null {
  const h = cell.toLocaleLowerCase("tr-TR").trim();
  if (["from", "yanlis", "yanlış", "yanliş", "yanlıs", "arama", "key"].includes(h)) return "from";
  if (["to", "dogru", "doğru", "karsilik", "karşılık", "replacement"].includes(h)) return "to";
  return null;
}

/**
 * Dosya metnini sözlüğe çevirir. Biçim **içerikten** sezilir (`{`/`[` → JSON),
 * uzantıya güvenilmez: kullanıcı `.txt` içine CSV yapıştırabilir.
 */
export function importDictionaryFile(text: string): ImportResult {
  const body = stripBom(String(text ?? "")).trim();
  if (!body) return fail(null, ["Dosya boş."]);

  if (body.startsWith("[") || body.startsWith("{")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch (e) {
      return fail("json", [`JSON okunamadı: ${e instanceof Error ? e.message : "geçersiz"}`]);
    }
    const list = Array.isArray(parsed) ? parsed : (parsed as { entries?: unknown } | null)?.entries;
    if (!Array.isArray(list)) return fail("json", ["JSON içinde dizi ya da { entries: […] } bekleniyordu."]);
    // Satır düzeyi hata: normalizeDictionary ilk hatada durur, kullanıcıya satır numarası ver.
    for (let i = 0; i < list.length; i++) {
      const row = (list[i] ?? {}) as Record<string, unknown>;
      if (row.from === undefined && row.to === undefined) {
        return fail("json", [`satır ${i + 1}: { from, to } alanları gerekli.`]);
      }
    }
    const norm = normalizeDictionary(list);
    if (!norm.ok) return fail("json", [norm.error]);
    return { ok: true, entries: norm.value, format: "json", errors: [], skipped: 0 };
  }

  const firstLine = body.split(/\r?\n/)[0] ?? "";
  const delim = detectDelimiter(firstLine);
  const rows = splitCsvRows(body, delim);
  if (rows.length === 0) return fail("csv", ["Satır yok."]);
  const header = rows[0].map(columnRole);
  const kFrom = header.indexOf("from");
  const kTo = header.indexOf("to");
  if (kFrom < 0 || kTo < 0) {
    return fail("csv", ["Başlık satırı «yanlis» ve «dogru» (ya da from/to) sütunlarını içermeli."]);
  }
  const dataRows = rows.slice(1);
  if (dataRows.length > DICT_LIMITS.entries) {
    return fail("csv", [`Dosyada ${dataRows.length} satır var; sınır ${DICT_LIMITS.entries} giriş.`]);
  }
  // Satır satır doğrulama: `normalizeDictionary` ilk hatada durur ve dizin
  // numarası verir; dosyada bu **satır numarası değildir** (başlık kayması).
  // Bu yüzden her satır tek tek `normalizeEntry` ile denetlenir ve hata
  // listesi dosyadaki gerçek satır numarasıyla birikir — kullanıcı hepsini
  // tek seferde görür, sessiz kırpma olmaz.
  const errors: string[] = [];
  const entries: DictEntry[] = [];
  const seen = new Set<string>();
  for (const [i, cells] of dataRows.entries()) {
    const line = i + 2;
    if (cells.length <= Math.max(kFrom, kTo)) {
      errors.push(`satır ${line}: eksik sütun (${cells.length} hücre).`);
      continue;
    }
    const e = normalizeEntry({ from: cells[kFrom], to: cells[kTo] });
    if (!e.ok) {
      errors.push(`satır ${line}: ${e.error}`);
      continue;
    }
    const k = dictKey(e.value.from);
    if (seen.has(k)) {
      errors.push(`satır ${line}: «${e.value.from}» daha önce tanımlanmış.`);
      continue;
    }
    seen.add(k);
    entries.push(e.value);
  }
  if (errors.length > 0) return fail("csv", errors, 0);
  if (entries.length === 0) return fail("csv", ["Geçerli satır yok (başlık dışında giriş bulunamadı)."]);
  return { ok: true, entries, format: "csv", errors: [], skipped: 0 };
}

/** Sözlüğü dışa aktarma CSV'sine çevirir (UTF-8 BOM + `\r\n`). */
export function exportDictionaryCsv(entries: readonly DictEntry[]): string {
  const esc = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const lines = ["from,to", ...entries.map((e) => `${esc(e.from)},${esc(e.to)}`)];
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

export type MergeStrategy = "gelen-kazanir" | "mevcut-kazanir" | "catisma-reddet";

export interface MergeResult {
  ok: boolean;
  /** Birleştirilmiş sözlük (`ok` iken); reddedilirse boş. */
  entries: DictEntry[];
  /** Yalnız dosyada olan yeni anahtar sayısı. */
  added: number;
  /** Çakışıp dosya değeriyle değişen anahtar sayısı (`gelen-kazanir`). */
  updated: number;
  /** Korunan giriş sayısı: yalnız mevcutta olanlar + birebir aynı çakışmalar (+ `mevcut-kazanir`'da çakışanlar). */
  kept: number;
  /** Çakışan anahtarların `from` değerleri (aynı anahtar, farklı karşılık). */
  conflicts: string[];
  error?: string;
}

/**
 * Mevcut sözlükle gelen dosyayı birleştirir (r-dictate).
 *
 * Anahtar `dictKey(from)` (TR katlamalı) — «Kranial» ile «kranial» aynı
 * anahtardır. Çakışma: aynı anahtar, farklı `to`. Stratejiler:
 *  - `gelen-kazanir`: çakışmada dosya değeri geçerli (yerinde güncellenir).
 *  - `mevcut-kazanir`: çakışmada mevcut değer korunur.
 *  - `catisma-reddet`: tek çakışma bile varsa **hiçbir şey değişmez**.
 * Sonuç `normalizeDictionary`'den geçer: üst sınır aşımı sessizce kırpılmaz,
 * birleştirme reddedilir. Sıra: mevcut düzen korunur, yeniler sonda eklenir.
 */
export function mergeDictionary(
  existing: readonly DictEntry[],
  incoming: readonly DictEntry[],
  strategy: MergeStrategy,
): MergeResult {
  const byKey = new Map<string, DictEntry>();
  for (const e of existing) byKey.set(dictKey(e.from), e);
  const conflicts: string[] = [];
  let added = 0;
  for (const e of incoming) {
    const k = dictKey(e.from);
    const cur = byKey.get(k);
    if (!cur) { added++; continue; }
    if (cur.to !== e.to) conflicts.push(cur.from);
  }
  if (strategy === "catisma-reddet" && conflicts.length > 0) {
    return {
      ok: false, entries: [], added: 0, updated: 0, kept: 0, conflicts,
      error: `${conflicts.length} çakışma var (${conflicts.slice(0, 5).join(", ")}${conflicts.length > 5 ? "…" : ""}); birleştirme yapılmadı, sözlük değişmedi.`,
    };
  }
  const incomingByKey = new Map<string, DictEntry>();
  for (const e of incoming) incomingByKey.set(dictKey(e.from), e);
  let updated = 0;
  const merged: DictEntry[] = existing.map((e) => {
    const inc = incomingByKey.get(dictKey(e.from));
    if (inc && inc.to !== e.to && strategy === "gelen-kazanir") { updated++; return inc; }
    return e;
  });
  const kept = existing.length - updated;
  for (const e of incoming) if (!byKey.has(dictKey(e.from))) merged.push(e);
  const norm = normalizeDictionary(merged);
  if (!norm.ok) {
    return { ok: false, entries: [], added: 0, updated: 0, kept: 0, conflicts, error: norm.error };
  }
  return { ok: true, entries: norm.value, added, updated, kept, conflicts };
}

/** Dışa aktarım dosya adı — tarih eklenir ki iki yedek karışmasın. */
export function exportDictionaryFilename(now: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `dikte-sozlugu-${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}.csv`;
}
