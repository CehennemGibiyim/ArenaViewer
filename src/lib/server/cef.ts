/**
 * Denetim olaylarını CEF (Common Event Format) satırına çevirir.
 * Saf fonksiyondur; veritabanı gerektirmez ve dışa aktarım/testler tarafından
 * doğrudan kullanılır.
 */

export interface CefEvent {
  ts: Date | string;
  username: string;
  action: string;
  entityType: string;
  entityId: string;
  details: string;
}

/** Başlık alanı: `|` ve `\` kaçırılır, satır sonu olamaz. */
const head = (v: string) => v.replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ");
/** Uzantı değeri: `=` ve `\` kaçırılır, satır sonu `\n` olur; `|` burada ayraç değildir. */
const value = (v: string) => v.replace(/\\/g, "\\\\").replace(/=/g, "\\=").replace(/\r\n?|\n/g, "\\n");

export function cefLine(r: CefEvent): string {
  const severity = r.action.includes("delete") || r.action.includes("approve") ? 7 : 4;
  const extension = [
    `rt=${new Date(r.ts).getTime()}`,
    `suser=${value(r.username || "sistem")}`,
    `cs1=${value(r.entityType)} cs1Label=entityType`,
    `cs2=${value(r.entityId)} cs2Label=entityId`,
    `cs3=${value((r.details ?? "").slice(0, 500))} cs3Label=details`,
  ].join(" "); // alanlar boşlukla ayrılır; bitişik yazılırsa toplayıcı satırı ayrıştıramaz
  return `CEF:0|ArenaViewer|ATIK|1.0|${head(r.action)}|${head(r.entityType || "event")}|${severity}|${extension}`;
}

/** UDP syslog iletisi: `<PRI>Ay gg ss:dd:sn sunucu CEF:…` (tesis 13 «denetim», önem 6). */
export function syslogMessage(cef: string, host: string, at = new Date()): string {
  const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][at.getMonth()];
  const two = (n: number) => String(n).padStart(2, "0");
  return `<110>${month} ${String(at.getDate()).padStart(2, " ")} ${two(at.getHours())}:${two(at.getMinutes())}:${two(at.getSeconds())} ${host.replace(/\s+/g, "-") || "atikviewer"} ${cef}`;
}
