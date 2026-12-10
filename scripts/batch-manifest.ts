/**
 * f-batch — klasörden worker manifesti üretir (K8s Job/CronJob initContainer'ı).
 *
 * Kullanım:
 *   npm run batch:manifest -- --dir=/data/inbox --out=/work/manifest.json
 *   BATCH_MANIFEST_DIR=/data/inbox BATCH_MANIFEST_OUT=/work/manifest.json npm run batch:manifest
 *
 * Seçenekler:
 *   --dir=<yol>          taranacak klasör (zorunlu; env BATCH_MANIFEST_DIR)
 *   --out=<yol>          manifest dosyası (verilmezse stdout; env BATCH_MANIFEST_OUT)
 *   --batch-id=<id>      sabit batch kimliği (tekrar koşularda dedupe için; env BATCH_ID)
 *   --max-items=<n>      üst sınır (varsayılan 20000)
 *   --max-bytes=<n>      toplam bayt bütçesi (0 = sınırsız)
 *   --no-hash            sha256 hesaplama (hızlı, yalnız ad dedupe)
 *   --allow-unknown      uzantı süzgecini kapat (gerçek DICOM doğrulaması worker'da)
 *
 * Çıkış kodu: 0 = manifest üretildi, 1 = hata, 2 = yapılandırma hatası.
 * Sınır: bu araç DICOM içeriğini doğrulamaz; ad/uzantı süzgeci uygular. Gerçek
 * doğrulama `npm run batch:worker` içinde `dicom-parser` ile yapılır.
 */
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  DEFAULT_MAX_ITEMS,
  buildBatchManifest,
  formatManifestSkipSummary,
  scanDirectory,
  sha256File,
  toWorkerManifest,
  type BuildManifestOptions,
  type BuildManifestResult,
  type ScanEntry,
} from "../src/lib/batchManifest";

export interface ManifestCliOptions {
  dir: string;
  out: string;
  batchId: string;
  maxItems: number;
  maxBytes: number;
  hash: boolean;
  allowUnknown: boolean;
}

/** Klasörü tarar, (isteğe bağlı) sha256 ekler ve manifesti üretir. */
export async function buildManifestForDirectory(
  dir: string,
  opts: BuildManifestOptions & { hash?: boolean } = {},
): Promise<{ result: BuildManifestResult; entries: ScanEntry[] }> {
  const scanned = scanDirectory(dir);
  const hash = opts.hash !== false;
  const entries: ScanEntry[] = [];
  for (const e of scanned) {
    entries.push(hash ? { ...e, sha256: await sha256File(e.path) } : e);
  }
  return { result: buildBatchManifest(entries, opts), entries };
}

function numArg(argv: readonly string[], name: string): number | null {
  const hit = argv.find((a) => a.startsWith(`--${name}=`));
  if (!hit) return null;
  const v = Number(hit.split("=")[1]);
  return Number.isFinite(v) && v >= 0 ? Math.floor(v) : null;
}

/** CLI argümanlarını ayrıştırır; zorunlu alan yoksa `null`. */
export function parseManifestArgs(argv: readonly string[], env: NodeJS.ProcessEnv = process.env): ManifestCliOptions | null {
  const strArg = (name: string, envKey: string, fallback = ""): string => {
    const hit = argv.find((a) => a.startsWith(`--${name}=`));
    return (hit ? (hit.split("=")[1] ?? "") : env[envKey] ?? fallback).trim();
  };
  const dir = strArg("dir", "BATCH_MANIFEST_DIR");
  if (!dir) return null;
  return {
    dir: resolve(dir),
    out: strArg("out", "BATCH_MANIFEST_OUT") ? resolve(strArg("out", "BATCH_MANIFEST_OUT")) : "",
    batchId: strArg("batch-id", "BATCH_ID"),
    maxItems: numArg(argv, "max-items") ?? DEFAULT_MAX_ITEMS,
    maxBytes: numArg(argv, "max-bytes") ?? 0,
    hash: !argv.includes("--no-hash"),
    allowUnknown: argv.includes("--allow-unknown"),
  };
}

async function main(): Promise<number> {
  const opts = parseManifestArgs(process.argv.slice(2));
  if (!opts) {
    console.error("[manifest] --dir=<yol> veya BATCH_MANIFEST_DIR gerekli.");
    return 2;
  }
  if (!existsSync(opts.dir) || !statSync(opts.dir).isDirectory()) {
    console.error(`[manifest] klasör yok: ${opts.dir}`);
    return 2;
  }
  try {
    const { result } = await buildManifestForDirectory(opts.dir, {
      maxItems: opts.maxItems,
      maxBytes: opts.maxBytes,
      allowUnknownExtension: opts.allowUnknown,
      hash: opts.hash,
    });
    const manifest = toWorkerManifest(result.items, opts.batchId);
    const json = `${JSON.stringify(manifest, null, 2)}\n`;
    if (opts.out) {
      mkdirSync(dirname(opts.out), { recursive: true });
      writeFileSync(opts.out, json, "utf8");
    } else {
      process.stdout.write(json);
    }
    const mb = (result.totalBytes / 1024 / 1024).toFixed(1);
    console.error(
      `[manifest] ${result.items.length} dosya · ${mb} MB · ${formatManifestSkipSummary(result.skipped)}` +
        `${result.truncated ? " · SINIR: bazı dosyalar alınmadı" : ""}` +
        `${opts.out ? ` → ${opts.out}` : ""}`,
    );
    if (result.items.length === 0) {
      console.error("[manifest] uyarı: kuyruğa alınacak dosya bulunamadı (klasör/uzantı süzgecini denetleyin).");
    }
    return 0;
  } catch (e) {
    console.error(`[manifest] hata: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

if (process.argv[1] && /batch-manifest/.test(process.argv[1])) {
  void main().then((c) => process.exit(c));
}
