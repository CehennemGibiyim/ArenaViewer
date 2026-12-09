#!/usr/bin/env node
/**
 * Denetim kaydı **bağımsız doğrulama aracı** (w-audit).
 *
 * Üç mod:
 *   1) Canlı tablo (varsayılan): `DATABASE_URL` ile `audit_logs` üzerinde
 *      imleçli, parçalı zincir doğrulaması. Her parça, önceki parçanın son
 *      özetine çapalanır → parçalama kanıtı zayıflatmaz.
 *   2) Dışa aktarılmış dosya: `--file denetim.jsonl`
 *      (`GET /api/audit/export?format=jsonl` çıktısı) DB'ye hiç gitmeden
 *      özetler yeniden hesaplanır; değiştirilmiş/silindiği satır ortaya çıkar.
 *   3) Arşiv manifestosu: `--archive ...manifest.json` (+ gerekirse `--cipher <dosya>`)
 *      → HMAC-SHA256 imzası ve şifreli dosyanın SHA-256'sı doğrulanır.
 *      (Satır zincirinin şifre çözülerek doğrulanması uygulama anahtarı
 *      gerektirir: `GET /api/audit/archive/verify`.)
 *
 * Kullanım:
 *   DATABASE_URL=... npm run audit-verify
 *   npm run audit-verify -- --file denetim.jsonl --json
 *   npm run audit-verify -- --archive arsiv.json --cipher audit-...jsonl.enc
 *   npm run audit-verify -- --db --batch 2000 --report kanit.json
 *
 * Çıkış kodları: 0 = bütün, 1 = zincir/imza bozuk, 2 = kullanım/yapılandırma.
 *
 * Sınır (dürüst): araç yalnız zincir tutarlılığını kanıtlar; silme tespiti
 * `prevHash` kopukluğuna dayanır, dış zaman damgası/noter yoktur. Rapor imzası
 * `AUDIT_ARCHIVE_KEY` sırrına dayanır — anahtar yoksa rapor **imzasız** yazılır.
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { auditRowHash, buildVerifyReport, signVerifyReport, verifyExportJsonl } from "../src/lib/auditVerify.ts";

const GENESIS = "GENESIS";
const argv = process.argv.slice(2);

function flag(name) {
  return argv.includes(`--${name}`);
}
function value(name, fallback = null) {
  const i = argv.indexOf(`--${name}`);
  if (i === -1) return fallback;
  const v = argv[i + 1];
  return v && !v.startsWith("--") ? v : fallback;
}
function die(msg) {
  console.error(`HATA: ${msg}`);
  process.exit(2);
}

const json = flag("json");
const reportPath = value("report");
const batch = Math.min(Math.max(Number(value("batch", "5000")) || 5000, 1), 20000);
const archiveKey = (process.env.AUDIT_ARCHIVE_KEY ?? "").trim() || null;

function print(obj) {
  if (json) {
    process.stdout.write(JSON.stringify(obj, null, 2) + "\n");
    return;
  }
  if (obj.mode === "db") {
    console.log(`[db] ${obj.ok ? "ZİNCİR BÜTÜN" : "ZİNCİR BOZUK"} — ${obj.checked} satır, ${obj.chunks} parça, id ${obj.firstId ?? "-"}…${obj.lastId ?? "-"}`);
    if (!obj.ok) console.log(`  kırılma: id=${obj.brokenAtId} — ${obj.reason}`);
    if (!obj.done) console.log(`  tarama sürüyor; devam: --from-id ${obj.nextFromId}`);
  } else if (obj.mode === "file") {
    console.log(`[dosya] ${obj.ok ? "DOĞRULANDI" : "BOZUK"} — ${obj.file} (${obj.checked} satır)`);
    if (!obj.ok) console.log(`  kırılma: ${obj.brokenAt} — ${obj.reason}`);
  } else if (obj.mode === "archive") {
    console.log(`[arşiv] ${obj.ok ? "İMZA + ÖZET DOĞRULANDI" : "BOZUK"} — ${obj.manifest}`);
    for (const c of obj.checks) console.log(`  ${c.ok ? "✓" : "✗"} ${c.name}: ${c.detail}`);
  }
}

// ───────────────────────────── 1) Canlı tablo ─────────────────────────────
async function verifyDb() {
  const url = (process.env.DATABASE_URL ?? "").trim();
  if (!url) die("DATABASE_URL tanımlı değil (canlı tablo doğrulaması için gerekli).");
  let pg;
  try {
    pg = await import("pg");
  } catch {
    die("pg paketi bulunamadı (npm install).");
  }
  const client = new pg.default.Client({ connectionString: url });
  await client.connect();
  try {
    const fromId = Number(value("from-id", "0")) || 0;
    let broken = null;
    let checked = 0;
    let chunks = 0;
    let firstId = null;
    let lastId = fromId > 0 ? fromId : null;
    let expectedPrev = GENESIS;
    let exhausted = false;
    if (fromId > 0) {
      const before = await client.query("select hash from audit_logs where id <= $1 order by id desc limit 1", [fromId]);
      expectedPrev = before.rows[0]?.hash ?? GENESIS;
    }
    const maxChunks = Math.min(Math.max(Number(value("max-chunks", "0")) || 0, 0), 1000);
    for (;;) {
      const q = lastId === null
        ? await client.query("select * from audit_logs order by id asc limit $1", [batch])
        : await client.query("select * from audit_logs where id > $1 order by id asc limit $2", [lastId, batch]);
      const rows = q.rows;
      if (rows.length === 0) {
        exhausted = true;
        break;
      }
      chunks++;
      let prev = expectedPrev;
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        const ts = new Date(r.ts).toISOString();
        if (r.prev_hash !== prev) {
          broken = { brokenAtId: r.id, reason: `Önceki kayıt özeti uyuşmuyor (${String(r.prev_hash).slice(0, 12)} ≠ ${String(prev).slice(0, 12)}) — satır silinmiş/araya eklenmiş olabilir` };
          break;
        }
        const want = auditRowHash(r.prev_hash, ts, r.user_id, r.username, r.action, r.entity_type, r.entity_id, r.details);
        if (want !== r.hash) {
          broken = { brokenAtId: r.id, reason: "Satır içeriği özet ile uyuşmuyor (değiştirilmiş)" };
          break;
        }
        prev = r.hash;
        checked++;
        if (firstId === null) firstId = r.id;
        lastId = r.id;
      }
      if (broken) break;
      expectedPrev = prev;
      if (rows.length < batch) {
        exhausted = true;
        break;
      }
      if (maxChunks && chunks >= maxChunks) break;
    }
    const done = !broken && (exhausted || checked === 0);
    return {
      mode: "db",
      ok: !broken,
      done: !!done,
      checked,
      chunks,
      firstId,
      lastId,
      lastHash: expectedPrev,
      brokenAtId: broken?.brokenAtId ?? null,
      reason: broken?.reason ?? (checked ? "Zincir bütün." : "Doğrulanacak satır yok."),
      nextFromId: broken || done ? null : lastId,
    };
  } finally {
    await client.end();
  }
}

// ───────────────────────────── 2) Dosya ─────────────────────────────
function verifyFile(path) {
  if (!path || !existsSync(path)) die(`dosya yok: ${path ?? "(—)"}`);
  const text = readFileSync(path, "utf8");
  // Sondan satır silinmesi dosya içinde iz bırakmaz: kanıt raporundaki son özet
  // (`lastHash`) ve satır sayısı `--expect-last` / `--expect-count` ile verilirse
  // kırpma da yakalanır. Verilmezse bu sınır raporda açıkça söylenir.
  const expectLast = value("expect-last");
  const expectCount = Number(value("expect-count", "0")) || null;
  try {
    const res = verifyExportJsonl(text);
    let ok = res.ok;
    let reason = res.reason;
    if (ok && expectCount !== null && res.checked !== expectCount) {
      ok = false;
      reason = `Satır sayısı beklenenden farklı (${res.checked} ≠ ${expectCount}) — sonda kırpılmış olabilir`;
    }
    if (ok && expectLast && res.lastHash !== expectLast) {
      ok = false;
      reason = `Son özet beklenene uymuyor (${String(res.lastHash).slice(0, 12)} ≠ ${String(expectLast).slice(0, 12)})`;
    }
    if (ok && !expectLast && !expectCount) reason = `${res.reason} (sınır: sondan satır silinmesi dosya içinde görünmez; --expect-last/--expect-count ile kapatın)`;
    return { mode: "file", file: path, ok, checked: res.checked, brokenAt: ok ? null : res.brokenAt, reason, lastHash: res.lastHash };
  } catch (e) {
    return { mode: "file", file: path, ok: false, checked: 0, brokenAt: null, reason: e instanceof Error ? e.message : String(e), lastHash: "" };
  }
}

// ───────────────────────────── 3) Arşiv manifestosu ─────────────────────────────
function verifyArchive(manifestPath, cipherPath) {
  if (!manifestPath || !existsSync(manifestPath)) die(`manifesto yok: ${manifestPath ?? "(—)"}`);
  const checks = [];
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch (e) {
    return { mode: "archive", manifest: manifestPath, ok: false, checks: [{ name: "manifesto", ok: false, detail: `okunamadı: ${e instanceof Error ? e.message : String(e)}` }] };
  }
  const m = parsed.manifest ?? parsed;
  const sig = parsed.signature ?? null;
  if (!archiveKey) checks.push({ name: "imza", ok: false, detail: "AUDIT_ARCHIVE_KEY tanımlı değil → doğrulanamaz" });
  else if (!sig) checks.push({ name: "imza", ok: false, detail: "manifestoda imza yok" });
  else {
    const body = JSON.stringify([m.version, m.createdAt, m.cutoff, m.count, m.firstId, m.lastId, m.prevHash, m.lastHash, m.cipherSha256, m.dir, m.name]);
    const want = createHmac("sha256", archiveKey).update(body).digest();
    const got = Buffer.from(String(sig), "hex");
    const ok = want.length === got.length && timingSafeEqual(want, got);
    checks.push({ name: "imza", ok, detail: ok ? "HMAC-SHA256 eşleşti" : "imza eşleşmiyor (manifesto değiştirilmiş ya da yanlış anahtar)" });
  }
  const file = cipherPath ?? (m.name ? `${m.dir ?? ""}/${m.name}`.replace(/^\/+/, "") : null);
  if (file && existsSync(file)) {
    const digest = createHash("sha256").update(readFileSync(file)).digest("hex");
    const ok = digest === m.cipherSha256;
    checks.push({ name: "şifreli özet", ok, detail: ok ? `SHA-256 eşleşti (${digest.slice(0, 12)}…)` : `SHA-256 farklı (${digest.slice(0, 12)}… ≠ ${String(m.cipherSha256).slice(0, 12)}…)` });
  } else {
    checks.push({ name: "şifreli özet", ok: false, detail: `şifreli dosya bulunamadı (${file ?? "yol yok"}) — --cipher ile verin` });
  }
  return { mode: "archive", manifest: manifestPath, ok: checks.every((c) => c.ok), checks };
}

// ───────────────────────────── Koşu ─────────────────────────────
const filePath = value("file");
const manifestPath = value("archive");
let result;
if (filePath) result = verifyFile(filePath);
else if (manifestPath) result = verifyArchive(manifestPath, value("cipher"));
else result = await verifyDb();

print(result);

if (reportPath) {
  const report = buildVerifyReport({
    at: new Date().toISOString(),
    source: result.mode === "file" ? "export" : result.mode === "archive" ? "archive" : "db",
    ok: !!result.ok,
    checked: result.checked ?? 0,
    firstId: result.firstId ?? null,
    lastId: result.lastId ?? null,
    lastHash: result.lastHash ?? "",
    brokenAt: result.brokenAtId ?? result.brokenAt ?? null,
    reason: result.reason ?? (result.mode === "archive" ? result.checks.map((c) => `${c.name}:${c.ok ? "ok" : "hata"}`).join(", ") : ""),
    chunks: result.chunks ?? 1,
  });
  const sig = signVerifyReport(report, archiveKey);
  writeFileSync(reportPath, JSON.stringify(sig ? { report, signature: sig } : { report, signature: null, warning: "AUDIT_ARCHIVE_KEY yok: rapor imzalanamadı" }, null, 2) + "\n");
  if (!json) console.log(`kanıt raporu yazıldı: ${reportPath}${sig ? " (imzalı)" : " (İMZASIZ — AUDIT_ARCHIVE_KEY yok)"}`);
}

process.exit(result.ok ? 0 : 1);
