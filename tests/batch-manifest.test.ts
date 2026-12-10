/**
 * f-batch — worker manifesti üretimi (saf çekirdek + CLI).
 * Çalıştırma: npm run test:batch-manifest
 *
 * Kapsam: uzantı/gizli/geçici/DICOMDIR süzgeci, güvenli yol normalleştirme,
 * mükerrer ayıklama (ad + sha256), deterministik sıralama, adet/bayt bütçesi,
 * klasör taraması (gizli dizin ve sembolik bağ yok) ve CLI'nin gerçek çıktısı.
 * Sınır: DICOM **içeriği** burada doğrulanmaz (worker'da `dicom-parser`).
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_MAX_ITEMS,
  buildBatchManifest,
  formatManifestSkipSummary,
  isDicomFileName,
  normalizeManifestPath,
  scanDirectory,
  sha256File,
  toWorkerManifest,
  type ScanEntry,
} from "../src/lib/batchManifest";

let ok = 0;
function assert(name: string, cond: boolean) {
  if (!cond) throw new Error(`FAIL: ${name}`);
  ok += 1;
}

const entry = (relative: string, size = 1024, extra: Partial<ScanEntry> = {}): ScanEntry => ({
  path: `/veri/${relative}`,
  relative,
  size,
  ...extra,
});

// ── Yol normalleştirme ────────────────────────────────────────────────
assert("Windows ayırıcısı POSIX'e çevrilir", normalizeManifestPath("a\\b\\c.dcm") === "a/b/c.dcm");
assert("baştaki ./ temizlenir", normalizeManifestPath("./a.dcm") === "a.dcm");
assert("mutlak yol reddedilir", normalizeManifestPath("/etc/passwd") === null);
assert("sürücü harfli yol reddedilir", normalizeManifestPath("C:/veri/a.dcm") === null);
assert(".. içeren yol reddedilir", normalizeManifestPath("a/../../b.dcm") === null);
assert("boş yol reddedilir", normalizeManifestPath("   ") === null);
assert("iç içe yol korunur", normalizeManifestPath("calisma/seri/1.dcm") === "calisma/seri/1.dcm");

// ── Uzantı süzgeci ────────────────────────────────────────────────────
assert(".dcm kabul", isDicomFileName("a.dcm"));
assert(".DICOM büyük harf kabul", isDicomFileName("a.DICOM"));
assert("uzantısız DICOM (IMA/implicit) kabul", isDicomFileName("IM_0001"));
assert(".jpg reddedilir", !isDicomFileName("a.jpg"));
assert("ayarlanırsa bilinmeyen uzantı kabul", isDicomFileName("a.jpg", true));

// ── Atlama nedenleri ─────────────────────────────────────────────────
const skipped = buildBatchManifest([
  entry(".gizli.dcm"),
  entry("Thumbs.db"),
  entry("seri/1.dcm~"),
  entry("DICOMDIR"),
  entry("kapak.jpg"),
  entry("bos.dcm", 0),
  entry("../kacak.dcm"),
  entry("iyi.dcm", 2048),
]).skipped;
const reasonOf = (p: string) => skipped.find((s) => s.path.endsWith(p))?.reason;
assert("gizli dosya atlanır", reasonOf(".gizli.dcm") === "gizli");
assert("Thumbs.db geçici sayılır", reasonOf("Thumbs.db") === "geçici");
assert("yedek dosyası (~) geçici sayılır", reasonOf("1.dcm~") === "geçici");
assert("DICOMDIR dizin indeksi sayılır", reasonOf("DICOMDIR") === "dizin-indeksi");
assert("DICOM olmayan uzantı atlanır", reasonOf("kapak.jpg") === "desteklenmeyen");
assert("sıfır bayt boş sayılır", reasonOf("bos.dcm") === "boş");
assert("güvensiz yol reddedilir", reasonOf("kacak.dcm") === "güvensiz-yol");

// ── Dedupe + deterministik sıralama ──────────────────────────────────
const dup = buildBatchManifest([
  entry("b.dcm", 10),
  entry("a.dcm", 10),
  entry("b.dcm", 10),
  entry("kopya.dcm", 10, { sha256: "ABC" }),
  entry("asil.dcm", 10, { sha256: "abc" }),
]);
assert("ad mükerreri ayıklanır", dup.items.filter((i) => i.name === "b.dcm").length === 1);
assert("sha mükerreri ayıklanır (büyük/küçük harf duyarsız)", dup.items.length === 3 && !dup.items.some((i) => i.name === "asil.dcm"));
assert("mükerrer atlamaları raporlanır", dup.skipped.filter((s) => s.reason === "mükerrer").length === 2);
assert("sıralama ada göre deterministik", dup.items.map((i) => i.name).join(",") === "a.dcm,b.dcm,kopya.dcm");
assert("sha küçük harfe çevrilir", dup.items.every((i) => !i.sha256 || i.sha256 === i.sha256.toLowerCase()));

// ── Adet / bayt bütçesi ─────────────────────────────────────────────
const many = buildBatchManifest([entry("c.dcm", 100), entry("a.dcm", 100), entry("b.dcm", 100)], { maxItems: 2 });
assert("adet sınırı uygulanır", many.items.length === 2);
assert("sınır kesmesi bildirilir", many.truncated === true);
assert("kesilen dosya 'sınır' nedeniyle atlanır", many.skipped.filter((s) => s.reason === "sınır").length === 1);
assert("bayt toplamı yalnız alınanları sayar", many.totalBytes === 200);
const bytes = buildBatchManifest([entry("a.dcm", 100), entry("b.dcm", 100)], { maxBytes: 150 });
assert("bayt bütçesi uygulanır", bytes.items.length === 1 && bytes.totalBytes === 100);
const huge = buildBatchManifest([entry("dev.dcm", 4096), entry("kucuk.dcm", 10)], { maxBytes: 100 });
assert("bütçeyi tek başına aşan dosya alınmaz (sıra bozulmadan)", huge.items.map((i) => i.name).join(",") === "kucuk.dcm");
assert("bütçe kesmesi bayrakla bildirilir", huge.truncated === true);
assert("varsayılan adet sınırı tanımlı", DEFAULT_MAX_ITEMS === 20000);
const unlimited = buildBatchManifest([entry("a.dcm", 10)], { maxItems: 0 });
assert("0 = adet sınırsız", unlimited.items.length === 1 && !unlimited.truncated);

// ── Worker biçimi / rapor ────────────────────────────────────────────
const built = buildBatchManifest([entry("seri/1.dcm", 5, { sha256: "ff" })]);
const wm = toWorkerManifest(built.items, " inbox ");
assert("batchId worker biçiminde taşınır", wm.batchId === "inbox");
assert("boş batchId alanı yazılmaz", !("batchId" in toWorkerManifest(built.items, "")));
assert("öge adı göreli yol, yolu mutlaktır", wm.items[0]?.name === "seri/1.dcm" && wm.items[0]?.path === "/veri/seri/1.dcm");
assert("rapor nedene göre sayar", formatManifestSkipSummary([
  { path: "a", reason: "gizli" },
  { path: "b", reason: "gizli" },
  { path: "c", reason: "boş" },
]) === "boş=1, gizli=2");
assert("boş atlama raporu okunur", formatManifestSkipSummary([]) === "atlanan yok");

// ── Gerçek klasör taraması ───────────────────────────────────────────
const root = mkdtempSync(join(tmpdir(), "batch-manifest-"));
mkdirSync(join(root, "seri", "alt"), { recursive: true });
mkdirSync(join(root, ".gizli-dizin"), { recursive: true });
writeFileSync(join(root, "seri", "1.dcm"), "DICM1");
writeFileSync(join(root, "seri", "alt", "2.dcm"), "DICM22");
writeFileSync(join(root, "seri", "not.txt"), "metin");
writeFileSync(join(root, ".gizli-dizin", "3.dcm"), "DICM333");
writeFileSync(join(root, ".gizli-dosya.dcm"), "DICM9");
try {
  symlinkSync(join(root, "seri", "1.dcm"), join(root, "bag.dcm"));
} catch {
  // kısıtlı ortamda sembolik bağ kurulamazsa bu alt kontrol atlanır
}
const scanned = scanDirectory(root);
assert("özyinelemeli tarama alt klasörü görür", scanned.some((e) => e.relative === "seri/alt/2.dcm"));
assert("gizli dizin taranmaz", !scanned.some((e) => e.relative?.includes(".gizli-dizin")));
assert("sembolik bağ izlenmez", !scanned.some((e) => e.relative === "bag.dcm"));
assert("tarama sırası deterministik", JSON.stringify(scanned.map((e) => e.relative)) === JSON.stringify([...scanned.map((e) => e.relative)].sort((a, b) => (a! < b! ? -1 : 1))));

const fromDisk = buildBatchManifest(scanned);
assert("klasörden manifest: yalnız DICOM adayları", fromDisk.items.map((i) => i.name).join(",") === "seri/1.dcm,seri/alt/2.dcm");
assert("metin dosyası uzantı nedeniyle atlanır", fromDisk.skipped.some((s) => s.path === "seri/not.txt" && s.reason === "desteklenmeyen"));
assert("bayt toplamı gerçek boyutlarla", fromDisk.totalBytes === 5 + 6);

// ── sha256 + CLI (asenkron; CJS çıktısında top-level await yok) ─────
void (async () => {
  const hashPath = join(root, "seri", "1.dcm");
  assert("sha256 dosyadan doğru hesaplanır", (await sha256File(hashPath)) === "c0a45fdafe60009539b3a9814ab2ce7343156d2e337566990462fb4bf616b56a");

  // ── CLI (gerçek süreç, gerçek dosya) ─────────────────────────────────
  const outPath = join(root, "manifest.json");
  const repoRoot = join(__dirname, "..");
  execFileSync(process.execPath, [join(repoRoot, "node_modules", "tsx", "dist", "cli.mjs"), "scripts/batch-manifest.ts", `--dir=${root}`, `--out=${outPath}`, "--batch-id=test-inbox"], {
    cwd: repoRoot,
    stdio: "pipe",
  });
  const cliManifest = JSON.parse(readFileSync(outPath, "utf8")) as { batchId?: string; items: { name: string; size: number; sha256?: string }[] };
  assert("CLI manifesti yazar", cliManifest.items.length === 2);
  assert("CLI batchId taşır", cliManifest.batchId === "test-inbox");
  assert("CLI sha256 hesaplar", cliManifest.items.every((i) => typeof i.sha256 === "string" && i.sha256.length === 64));
  assert("CLI boyutları raporlar", cliManifest.items.reduce((s, i) => s + i.size, 0) === 11);

  let badExit = 0;
  try {
    execFileSync(process.execPath, [join(repoRoot, "node_modules", "tsx", "dist", "cli.mjs"), "scripts/batch-manifest.ts", "--dir=/olmayan/klasor"], { cwd: repoRoot, stdio: "pipe" });
  } catch (e) {
    badExit = (e as { status?: number }).status ?? -1;
  }
  assert("olmayan klasörde çıkış kodu 2 (yapılandırma)", badExit === 2);

  console.log(`batch-manifest: ${ok} assert OK`);

})().catch((e) => {
  console.error(`FAIL ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
