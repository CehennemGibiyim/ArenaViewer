/**
 * f-batch — toplu içe aktarma **manifest üretimi** (saf çekirdek).
 *
 * Neden ayrı modül: worker pod'u (K8s Job/CronJob) kuyruğa dosya listesi vermek
 * için `scripts/batch-worker.ts` biçimindeki manifesti okur. Manifesti elle
 * yazmak, gizli/geçici dosyaların, DICOM olmayan görsellerin ve DICOMDIR
 * indeksinin kuyruğa girmesine (ve dolayısıyla kalıcı `failed` ögelere) yol
 * açıyordu. Bu modül **dosya sistemi okumaz**: girdi bir tarama listesidir,
 * çıktı deterministik bir manifesttir — böylece kurallar tarayıcısız test edilir.
 *
 * Sınırlar (dürüstçe):
 *  - Buradaki "DICOM" kararı yalnız **dosya adına** bakar; gerçek doğrulama
 *    worker'da `dicom-parser` ile yapılır (yanlış adlandırılmış dosya `failed`
 *    olur, yeniden denenmez — hata raporunda görünür).
 *  - SHA-256 hesaplaması çağırana aittir; verilmezse dedupe yalnız ad üzerinden.
 */
import { createHash } from "node:crypto";
import { createReadStream, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative as relPath, sep } from "node:path";

/** Kuyruğa alınabilir DICOM dosya uzantıları (küçük harf, "" = uzantısız). */
export const DICOM_EXTENSIONS = ["", ".dcm", ".dicom", ".ima", ".img"] as const;

/** Sessizce atlanan dizin indeksleri: DICOMDIR bir çalışma değil, disk kataloğudur. */
export const SKIPPED_INDEX_FILES = ["dicomdir"] as const;

/** Varsayılan üst sınır: tek manifestte 20 bin dosya (K8s Job argüman/JSON sınırı için). */
export const DEFAULT_MAX_ITEMS = 20_000;

export type ManifestSkipReason =
  | "gizli"
  | "geçici"
  | "dizin-indeksi"
  | "desteklenmeyen"
  | "boş"
  | "mükerrer"
  | "sınır"
  | "güvensiz-yol";

/** Tarayıcıdan gelen tek dosya kaydı (fs okuması çağıranın işi). */
export interface ScanEntry {
  /** Mutlak ya da tarama köküne göre yol; `relative` verilmezse taban adı kullanılır. */
  path: string;
  /** Bayt cinsinden boyut. */
  size: number;
  /** Tarama köküne göre göreli yol (POSIX ya da Windows ayırıcı). */
  relative?: string;
  /** Önceden hesaplanmış sha256 (hex). */
  sha256?: string;
}

/** Worker'ın `loadManifest` biçimiyle uyumlu öge. */
export interface ManifestItem {
  name: string;
  path: string;
  size: number;
  sha256?: string;
}

export interface ManifestSkip {
  path: string;
  reason: ManifestSkipReason;
}

export interface BuildManifestOptions {
  /** En çok kaç dosya alınır (varsayılan `DEFAULT_MAX_ITEMS`, 0 = sınırsız). */
  maxItems?: number;
  /** Toplam bayt bütçesi (0 = sınırsız). Bütçeyi tek başına aşan dosya alınmaz. */
  maxBytes?: number;
  /** Uzantı süzgecini kapat (ör. kurum DICOM olmayan dosyaları da denemek istiyor). */
  allowUnknownExtension?: boolean;
}

export interface BuildManifestResult {
  items: ManifestItem[];
  skipped: ManifestSkip[];
  totalBytes: number;
  /** Sınır nedeniyle alınmayan dosya var mı? */
  truncated: boolean;
}

/** Yolu POSIX biçimine çevirir; güvensiz (mutlak, `..`, sürücü) ise `null`. */
export function normalizeManifestPath(input: string): string | null {
  let p = input.trim().replace(/\\/g, "/");
  if (!p) return null;
  if (p.startsWith("/") || /^[A-Za-z]:\//.test(p)) return null;
  while (p.startsWith("./")) p = p.slice(2);
  const parts = p.split("/").filter((s) => s.length > 0 && s !== ".");
  if (parts.length === 0) return null;
  if (parts.some((s) => s === "..")) return null;
  return parts.join("/");
}

/** Uzantıya göre DICOM adayı mı? (Gerçek doğrulama worker'da.) */
export function isDicomFileName(name: string, allowUnknown = false): boolean {
  const base = name.split("/").pop() ?? name;
  if (allowUnknown) return true;
  const dot = base.lastIndexOf(".");
  const ext = dot <= 0 ? "" : base.slice(dot).toLowerCase();
  return (DICOM_EXTENSIONS as readonly string[]).includes(ext);
}

function skipReasonFor(base: string, size: number, allowUnknown: boolean): ManifestSkipReason | null {
  if (base.startsWith(".") || base === "desktop.ini") return "gizli";
  if (base.endsWith("~") || base.toLowerCase() === "thumbs.db") return "geçici";
  if ((SKIPPED_INDEX_FILES as readonly string[]).includes(base.toLowerCase())) return "dizin-indeksi";
  if (!isDicomFileName(base, allowUnknown)) return "desteklenmeyen";
  if (!Number.isFinite(size) || size <= 0) return "boş";
  return null;
}

/**
 * Tarama kayıtlarından deterministik manifest üretir.
 *
 * Kural sırası: yol güvenliği → gizli/geçici/dizin indeksi → uzantı → boş dosya
 * → mükerrer (ad ve sha256) → **sıralı** ad/bayt bütçesi. Sıralama addan
 * bağımsız değildir; aynı girdi her zaman aynı manifesti verir (tur tekrarları
 * ve didik didik testler bunu gerektirir).
 */
export function buildBatchManifest(
  entries: readonly ScanEntry[],
  opts: BuildManifestOptions = {},
): BuildManifestResult {
  const maxItems = Math.max(0, Math.floor(opts.maxItems ?? DEFAULT_MAX_ITEMS));
  const maxBytes = Math.max(0, Math.floor(opts.maxBytes ?? 0));
  const allowUnknown = opts.allowUnknownExtension === true;

  const skipped: ManifestSkip[] = [];
  const seenNames = new Set<string>();
  const seenSha = new Set<string>();
  const candidates: ManifestItem[] = [];

  for (const e of entries) {
    const name = normalizeManifestPath(e.relative ?? e.path.split(/[\\/]/).pop() ?? "");
    if (!name) {
      skipped.push({ path: e.path, reason: "güvensiz-yol" });
      continue;
    }
    const base = name.split("/").pop() ?? name;
    const reason = skipReasonFor(base, e.size, allowUnknown);
    if (reason) {
      skipped.push({ path: name, reason });
      continue;
    }
    if (seenNames.has(name)) {
      skipped.push({ path: name, reason: "mükerrer" });
      continue;
    }
    const sha = (e.sha256 ?? "").trim().toLowerCase();
    if (sha && seenSha.has(sha)) {
      skipped.push({ path: name, reason: "mükerrer" });
      continue;
    }
    seenNames.add(name);
    if (sha) seenSha.add(sha);
    candidates.push({ name, path: e.path, size: Math.floor(e.size), ...(sha ? { sha256: sha } : {}) });
  }

  candidates.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  const items: ManifestItem[] = [];
  let totalBytes = 0;
  let truncated = false;
  for (const c of candidates) {
    const overCount = maxItems > 0 && items.length >= maxItems;
    const overBytes = maxBytes > 0 && totalBytes + c.size > maxBytes;
    if (overCount || overBytes) {
      truncated = true;
      skipped.push({ path: c.name, reason: "sınır" });
      continue;
    }
    items.push(c);
    totalBytes += c.size;
  }

  return { items, skipped, totalBytes, truncated };
}

/** Worker'ın beklediği JSON nesnesi (batchId verilmezse worker kendisi üretir). */
export function toWorkerManifest(
  items: readonly ManifestItem[],
  batchId?: string,
): { batchId?: string; items: ManifestItem[] } {
  const id = (batchId ?? "").trim();
  return { ...(id ? { batchId: id } : {}), items: [...items] };
}

/** Atlama nedenlerini okunur tek satıra çevirir (CLI ve test raporu). */
export function formatManifestSkipSummary(skipped: readonly ManifestSkip[]): string {
  if (skipped.length === 0) return "atlanan yok";
  const byReason = new Map<ManifestSkipReason, number>();
  for (const s of skipped) byReason.set(s.reason, (byReason.get(s.reason) ?? 0) + 1);
  return [...byReason.entries()]
    .sort((a, b) => a[0].localeCompare(b[0], "tr"))
    .map(([reason, n]) => `${reason}=${n}`)
    .join(", ");
}

/** Bir dosyanın sha256'sı (akışlı; büyük DICOM'lar belleğe alınmaz). */
export function sha256File(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash("sha256");
    const s = createReadStream(path);
    s.on("error", reject);
    s.on("data", (chunk) => h.update(chunk));
    s.on("end", () => resolve(h.digest("hex")));
  });
}

/**
 * Dizini **özyinelemeli** tarar: sembolik bağlantılar izlenmez (döngü ve kök
 * dışına kaçış yok), gizli dizinler atlanır, dosyalar yol sırasıyla deterministik
 * döner. Girdi mutlak yol (CLI), göreli yol POSIX'e çevrilir.
 */
export function scanDirectory(dir: string, opts: { includeHiddenDirs?: boolean } = {}): ScanEntry[] {
  const out: ScanEntry[] = [];
  const walk = (abs: string) => {
    const entries = readdirSync(abs, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const ent of entries) {
      if (ent.isSymbolicLink()) continue;
      const full = join(abs, ent.name);
      if (ent.isDirectory()) {
        if (!opts.includeHiddenDirs && ent.name.startsWith(".")) continue;
        walk(full);
        continue;
      }
      if (!ent.isFile()) continue;
      let size = 0;
      try {
        size = statSync(full).size;
      } catch {
        continue; // yarış: dosya bu arada silindi
      }
      const rel = relPath(dir, full).split(sep).join("/");
      out.push({ path: full, relative: rel, size });
    }
  };
  walk(dir);
  return out;
}

/** Manifesti diske yazar (atomik değil; CLI çıktısı tek seferlik). */
export function writeManifestFile(outPath: string, manifest: ReturnType<typeof toWorkerManifest>): void {
  writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
}
