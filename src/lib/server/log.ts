/**
 * Yapılandırılabilir günlük (g-metrics / G6).
 *
 * Neden: operatör günlük hacmini hastane ölçeğinde ayarlayabilmeli. Üretimde
 * `info` altı gürültü (`debug`) kapatılabilir; bir arıza incelenirken geçici
 * olarak açılabilir. Ayrıca her satır **yapısal** (JSON) olabilsin ki SIEM /
 * Loki / journald ayrıştırabilsin — serbest metin günlükleri ayrıştırmak kırılgan.
 *
 * Karar **saf** fonksiyonlarda (`parseLogLevel`, `wants`, `formatLine`), burada
 * yalnız `process.stdout/stderr`'a yazan ince bir kabuk var. Böylece seviye
 * filtreleme ve biçim test edilebilir; sunucu günlükçüsü değiştirilirse test
 * değişmez.
 *
 * Ortam:
 *  - `LOG_LEVEL` = hareketli|debug|bilgi|uyari|hata|sessiz (İngilizce adlar da kabul)
 *    varsayılan: `bilgi` (üretimde `LOG_FORMAT=json` önerilir)
 *  - `LOG_FORMAT` = metin | json (varsayılan metin)
 *
 * GÜVENLİK: hasta verisi günlüğe yazılmaz. `safeMessage` uzun metni kısaltır;
 * günlük kaydına PHI koymak çağıranın sorumluluğudur — burada yalnız
 * kazara tüm gövde basılmasını engelleyen sınırlar var.
 */

export type LogLevel = "debug" | "info" | "warn" | "error" | "silent";
export type LogFormat = "text" | "json";

const SEVIYE_SIRA: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };

const ESLEME: Record<string, LogLevel> = {
  // Türkçe
  hareketli: "debug", ayrinti: "debug", ayrıntı: "debug",
  bilgi: "info",
  uyari: "warn", uyarı: "warn",
  hata: "error",
  sessiz: "silent",
  // İngilizce / kısa
  debug: "debug", trace: "debug", verbose: "debug",
  info: "info", information: "info", notice: "info",
  warn: "warn", warning: "warn",
  error: "error", fatal: "error", critical: "error",
  silent: "silent", off: "silent", none: "silent",
};

/** Ortam değerini seviyeye çevirir; tanınmayan değer **güvenli** varsayılana döner. */
export function parseLogLevel(raw: string | undefined | null): { level: LogLevel; warning: string | null } {
  const v = (raw ?? "").trim();
  if (!v) return { level: "info", warning: null };
  const l = ESLEME[v.toLocaleLowerCase("tr")];
  if (!l) {
    return {
      level: "info",
      warning: `LOG_LEVEL tanınmadı ("${v.slice(0, 20)}"); "bilgi" kullanılıyor. Geçerli: hareketli|debug|bilgi|uyari|hata|sessiz.`,
    };
  }
  return { level: l, warning: null };
}

/** Ortam değerini biçime çevirir. */
export function parseLogFormat(raw: string | undefined | null): LogFormat {
  return (raw ?? "").trim().toLocaleLowerCase("tr") === "json" ? "json" : "text";
}

/** Bu seviye, yapılandırılmış eşiğin üstünde mi? (`silent` hiçbir şey yazmaz.) */
export function wants(configured: LogLevel, level: LogLevel): boolean {
  if (configured === "silent" || level === "silent") return false;
  return SEVIYE_SIRA[level] >= SEVIYE_SIRA[configured];
}

/**
 * Tek satır biçimlendirir.
 *  - metin: `[2026-01-01T10:00:00.000Z] [BILGI] [kapsam] mesaj {"a":1}`
 *  - json : `{"ts":...,"level":"info","scope":"kapsam","msg":"...","data":{...}}`
 * Kontrol karakterleri temizlenir (günlük enjeksiyonu); `\n` tek satıra indirilir.
 */
export function formatLine(
  level: LogLevel,
  scope: string,
  msg: string,
  data: Record<string, unknown> | undefined,
  opts: { format: LogFormat; now?: Date; maxMsg?: number },
): string {
  const ts = (opts.now ?? new Date()).toISOString();
  const max = opts.maxMsg ?? 2000;
  const temiz = String(msg ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").slice(0, max).trim();
  const kapsam = String(scope ?? "").replace(/[^\w.:-]/g, "").slice(0, 40);
  if (opts.format === "json") {
    // JSON.stringify kaçış yapar: jsonl olarak tek satır kalır.
    return JSON.stringify({ ts, level, scope: kapsam, msg: temiz, ...(data ? { data } : {}) });
  }
  const etiket = level === "info" ? "BILGI" : level === "debug" ? "HAREKETLI" : level === "warn" ? "UYARI" : "HATA";
  return `[${ts}] [${etiket}]${kapsam ? ` [${kapsam}]` : ""} ${temiz}${data ? ` ${JSON.stringify(data)}` : ""}`;
}

// ───────────────────────── Süreç kabuğu ─────────────────────────

interface Logger {
  level: LogLevel;
  format: LogFormat;
  debug(scope: string, msg: string, data?: Record<string, unknown>): void;
  info(scope: string, msg: string, data?: Record<string, unknown>): void;
  warn(scope: string, msg: string, data?: Record<string, unknown>): void;
  error(scope: string, msg: string, data?: Record<string, unknown>): void;
}

const g = globalThis as unknown as { __avLogger?: Logger };

function kur(): Logger {
  const { level, warning } = parseLogLevel(process.env.LOG_LEVEL);
  const format = parseLogFormat(process.env.LOG_FORMAT);
  const yaz = (lvl: LogLevel, scope: string, msg: string, data?: Record<string, unknown>) => {
    if (!wants(level, lvl)) return;
    const satir = formatLine(lvl, scope, msg, data, { format });
    // Uyarı/hata stderr'e; bilgi/hareketli stdout'a (journald ayrımı).
    if (lvl === "warn" || lvl === "error") process.stderr.write(satir + "\n");
    else process.stdout.write(satir + "\n");
  };
  const logger: Logger = {
    level, format,
    debug: (s, m, d) => yaz("debug", s, m, d),
    info: (s, m, d) => yaz("info", s, m, d),
    warn: (s, m, d) => yaz("warn", s, m, d),
    error: (s, m, d) => yaz("error", s, m, d),
  };
  if (warning) process.stderr.write(formatLine("warn", "log", warning, undefined, { format: "text" }) + "\n");
  return logger;
}

/** Süreç geneli günlükçü (ortam değişikliği için `resetLogger()`). */
export function log(): Logger {
  return (g.__avLogger ??= kur());
}

/** Ortam değiştiyse yeniden kurar (testler ve `/api/health` bilgisi için). */
export function resetLogger(): Logger {
  g.__avLogger = undefined;
  return log();
}

/** Yönetim/sağlık ekranı için özet (sır yok). */
export function loggingInfo(): { level: LogLevel; format: LogFormat; warning: string | null } {
  const { level, warning } = parseLogLevel(process.env.LOG_LEVEL);
  return { level, format: parseLogFormat(process.env.LOG_FORMAT), warning };
}
