/**
 * G6 — yapılandırılabilir günlük testleri.
 *
 * Neden: `LOG_LEVEL` hiç yoktu; günlük hacmi/hassasiyeti operatör kararıydı
 * ama kod sabitti. Burada karar (seviye eşiği, biçim, enjeksiyon temizliği)
 * ve gerçek yazma yolu (stdout/stderr) sınanır.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  parseLogLevel, parseLogFormat, wants, formatLine, log, resetLogger, loggingInfo,
} from "../src/lib/server/log";

// ── 1) Seviye çözümleme: Türkçe + İngilizce adlar, bilinmeyen → güvenli varsayılan ──
const esle: [string | undefined, string][] = [
  [undefined, "info"], ["", "info"], ["bilgi", "info"], ["INFO", "info"],
  ["hareketli", "debug"], ["debug", "debug"], ["ayrıntı", "debug"],
  ["uyari", "warn"], ["warning", "warn"], ["hata", "error"], ["fatal", "error"],
  ["sessiz", "silent"], ["off", "silent"],
];
for (const [girdi, beklenen] of esle) {
  assert.equal(parseLogLevel(girdi).level, beklenen, `LOG_LEVEL=${girdi}`);
}
const bilinmeyen = parseLogLevel("çok-ayrıntılı");
assert.equal(bilinmeyen.level, "info", "bilinmeyen değer bilgi'ye düşer");
assert.match(bilinmeyen.warning ?? "", /LOG_LEVEL tanınmadı/, "uyarı üretilir (sessiz yutulmaz)");

// ── 2) Eşik: yapılandırılan seviyenin altı yazılmaz ────────────────────────
assert.equal(wants("info", "debug"), false);
assert.equal(wants("info", "info"), true);
assert.equal(wants("info", "warn"), true);
assert.equal(wants("warn", "info"), false);
assert.equal(wants("debug", "debug"), true);
assert.equal(wants("silent", "error"), false, "sessiz hiçbir şey yazmaz");
assert.equal(wants("error", "warn"), false);

// ── 3) Biçim: metin + JSON, tek satır garantisi, enjeksiyon temizliği ─────
assert.equal(parseLogFormat("JSON"), "json");
assert.equal(parseLogFormat("metin"), "text");
assert.equal(parseLogFormat(undefined), "text");

const saat = new Date("2026-01-02T03:04:05.000Z");
const metin = formatLine("warn", "audit", "satır 1\nsatır 2", { n: 1 }, { format: "text", now: saat });
assert.match(metin, /^\[2026-01-02T03:04:05\.000Z\] \[UYARI\] \[audit\]/);
assert.doesNotMatch(metin, /\n/, "satır sonu günlüğü bölmez (enjeksiyon)");
assert.match(metin, /satır 1 satır 2/);

const json = formatLine("info", "db", "havuz hazır", { süre: 12 }, { format: "json", now: saat });
const cozulen = JSON.parse(json) as Record<string, unknown>;
assert.equal(cozulen.level, "info");
assert.equal(cozulen.scope, "db");
assert.equal(cozulen.msg, "havuz hazır");
assert.deepEqual(cozulen.data, { süre: 12 });
assert.doesNotMatch(json, /\n/, "JSON günlük tek satır (jsonl)");

// Çok uzun mesaj kırpılır; kapsam güvenli karakterlere indirgenir.
const uzun = formatLine("error", "a[b]c\nd", "x".repeat(5000), undefined, { format: "json", now: saat, maxMsg: 100 });
const uzunC = JSON.parse(uzun) as { scope: string; msg: string };
assert.equal(uzunC.msg.length, 100, "mesaj sınırlanır");
assert.equal(uzunC.scope, "abcd", "kapsam adı güvenli karakterlere indirgenir (enjeksiyon yok)");

// ── 4) Gerçek yazma: seviye filtresi stdout/stderr'i gerçekten yönetir ────
const out: string[] = [];
const err: string[] = [];
const oWrite = process.stdout.write.bind(process.stdout);
const eWrite = process.stderr.write.bind(process.stderr);
process.stdout.write = ((c: string) => { out.push(String(c)); return true; }) as typeof process.stdout.write;
process.stderr.write = ((c: string) => { err.push(String(c)); return true; }) as typeof process.stderr.write;
try {
  process.env.LOG_LEVEL = "uyari";
  process.env.LOG_FORMAT = "json";
  const l = resetLogger();
  l.debug("t", "görünmez");
  l.info("t", "görünmez");
  l.warn("t", "uyarı görünür");
  l.error("t", "hata görünür");
  assert.equal(out.length, 0, "uyari seviyesinde stdout'a bilgi/hareketli yazılmaz");
  assert.equal(err.length, 2, "uyarı ve hata stderr'e yazılır");
  assert.match(err[0], /"level":"warn"/);

  // Seviye sessiz → hiçbir şey.
  process.env.LOG_LEVEL = "sessiz";
  resetLogger();
  log().error("t", "yok");
  assert.equal(err.length, 2, "sessiz: hata bile yazılmaz");

  // Bilinmeyen seviye: bir kez uyarı yazılır (sessiz yutulmaz).
  process.env.LOG_LEVEL = "saçma";
  resetLogger();
  assert.ok(err.some((l) => l.includes("LOG_LEVEL tanınmadı")), "geçersiz seviye uyarı üretir");
} finally {
  process.stdout.write = oWrite;
  process.stderr.write = eWrite;
  delete process.env.LOG_LEVEL;
  delete process.env.LOG_FORMAT;
  resetLogger();
}

// ── 5) Sağlık bilgisi + kaynak tel bağlantısı ─────────────────────────────
const info = loggingInfo();
assert.equal(info.format, "text");
assert.ok(["debug", "info", "warn", "error", "silent"].includes(info.level));

const health = readFileSync("src/app/api/admin/health/route.ts", "utf8");
assert.match(health, /loggingInfo\(\)/, "sağlık ucu günlük yapılandırmasını gösterir");
assert.match(health, /log-level/, "geçersiz seviye sağlık denetiminde görünür");

// console.* çağrıları sunucu kodunda günlükçüye taşındı (proxy Edge istisnası).
for (const p of [
  "src/app/api/csp-report/route.ts",
  "src/lib/server/audit.ts",
  "src/db/index.ts",
  "src/app/api/security/access-anomaly/route.ts",
]) {
  const src = readFileSync(p, "utf8");
  assert.match(src, /log\(\)\./, `${p} günlükçüyü kullanıyor`);
  assert.doesNotMatch(src, /console\.(log|warn|error)\(/, `${p} doğrudan console kullanmıyor`);
}
const env = readFileSync(".env.example", "utf8");
assert.match(env, /LOG_LEVEL=/, ".env.example LOG_LEVEL belgeliyor");
assert.match(env, /LOG_FORMAT=/, ".env.example LOG_FORMAT belgeliyor");

console.log("PASS g-metrics günlük: seviye eşiği, metin/JSON biçimi, enjeksiyon temizliği, stdout/stderr ayrımı, sağlık entegrasyonu");
