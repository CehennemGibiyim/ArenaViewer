/**
 * a-notify — push karar kuralları testi (`src/lib/pushAlerts.ts`) ve
 * `pushSettings` ayrıştırması.
 *
 * Kilitlenen davranışlar:
 *  - Yük **kimliksiz**: hasta adı/TCKN/yorum alanı yok, gövde tek satır ve kırpılı.
 *  - Kritik olay eşik yanlış yapılandırılsa bile **her zaman** gönderilir.
 *  - Eşik altı olay gönderilmez (alarm yorgunluğu).
 *  - Tıklama URL'si uygulama içi göreli (`/`), dış kökene taşımaz.
 *  - Ölü abonelik "etkin" sayılmaz (dürüst sayaç).
 *  - Ayar ayrıştırma bozuk girdide varsayılana döner (fail-safe).
 */
import {
  PUSH_BODY_MAX, PUSH_LIMITS, PUSH_MAX_PER_USER, PUSH_MIN_SEVERITY_DEFAULT, PUSH_SETTINGS_DEFAULT,
  buildPushPayload, flattenMessage, parsePushSettings, pushPayloadBytes, pushReadiness,
  severityAtLeastPush, shouldPush, subscriptionLabel, summarySubscriptions,
} from "../src/lib/pushAlerts";
import type { NotifyEvent } from "../src/lib/notifyChannels";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};

const ev = (over: Partial<NotifyEvent> = {}): NotifyEvent => ({
  severity: "kritik",
  studyUid: "1.2.840.113619.2.55.3.604688.1",
  message: "BT · Beyin: intrakraniyal kanama aday (Kesit 12) — radyolog teyidi gerekir",
  modality: "CT",
  kind: "critical_finding",
  ...over,
});

// ── önem eşiği ──
ok(PUSH_MIN_SEVERITY_DEFAULT === "yuksek", "varsayılan push eşiği yüksek");
ok(severityAtLeastPush("kritik", "yuksek"), "kritik ≥ yüksek");
ok(severityAtLeastPush("yuksek", "yuksek"), "yüksek ≥ yüksek");
ok(!severityAtLeastPush("orta", "yuksek"), "orta < yüksek");
ok(!severityAtLeastPush("bilgi", "dusuk"), "bilgi < düşük");

// ── shouldPush ──
ok(shouldPush(ev(), { enabled: true }), "kritik → push");
ok(shouldPush(ev({ severity: "yuksek" }), { enabled: true }), "yüksek → push (varsayılan eşik)");
ok(!shouldPush(ev({ severity: "orta" }), { enabled: true }), "orta → push yok");
ok(!shouldPush(ev(), { enabled: false }), "kapalıysa kritik bile gönderilmez");
ok(shouldPush(ev(), { enabled: true, minSeverity: "bilgi" }), "eşik düşürülünce kritik yine gönderilir");
ok(shouldPush(ev({ severity: "orta" }), { enabled: true, minSeverity: "orta" }), "eşik orta → orta gönderilir");
// Eşik yanlış yapılandırılıp `kritik`'ten yüksek bir değere (imkânsız) ayarlanamaz;
// ama eşik `kritik` iken `yuksek` olay gönderilmez — davranış açık:
ok(!shouldPush(ev({ severity: "yuksek" }), { enabled: true, minSeverity: "kritik" }), "eşik kritik → yüksek gönderilmez");

// ── flattenMessage ──
ok(flattenMessage("a\nb\tc") === "a b c", "satır sonu/sekme boşluğa çevrilir");
const long = flattenMessage("kelime ".repeat(100));
ok(long.length <= PUSH_BODY_MAX && long.endsWith("…"), `uzun cümle ${PUSH_BODY_MAX} sınırında kırpılır`);
ok(flattenMessage("  kısa  ") === "kısa", "kenar boşlukları atılır");
ok(flattenMessage("") === "", "boş metin boş kalır");

// ── buildPushPayload: kimliksizlik ve biçim ──
const p = buildPushPayload(ev(), new Date("2026-12-10T09:00:00Z"));
ok(p.title.includes("Kritik"), "kritik başlık «Kritik» içerir");
ok(p.body.includes("BT") || p.body.includes("Beyin"), "gövde modalite/mesajı taşır");
ok(p.studyUid === ev().studyUid, "çalışma UID taşınır (hasta kimliği değil)");
ok(p.url === `/?study=${encodeURIComponent(ev().studyUid)}`, "tıklama URL'si göreli ve UID'ye bağlı");
ok(p.url.startsWith("/") && !p.url.startsWith("//"), "tıklama URL'si dış kökene taşımaz");
ok(p.tag.length <= 32, "tag ≤ 32 karakter (RFC 8030 Topic sınırı)");
ok(p.at === "2026-12-10T09:00:00.000Z", "zaman damgası enjekte edilebilir (deterministik test)");
const json = JSON.stringify(p).toLowerCase();
for (const forbidden of ["hasta", "tckn", "ad soyad", "patientname", "birthdate", "protocol"]) {
  ok(!json.includes(forbidden), `yükte «${forbidden}» alanı yok`);
}
ok(pushPayloadBytes(p) < 1000, "tipik yük 1 KB'ın altında (3993 sınırına bol pay)");

// UID olmayan olay: kök URL, tag «genel».
const p2 = buildPushPayload(ev({ studyUid: "", kind: "security_anomaly", severity: "yuksek" }), new Date("2026-12-10T09:00:00Z"));
ok(p2.url === "/", "UID yoksa kök URL");
ok(p2.tag.includes("genel"), "UID yoksa tag «genel»");
ok(!p2.title.includes("kritik"), "kritik olmayan başlıkta «kritik» etiketi yok");

// Çok uzun mesaj: yük yine sınırda kalır.
const p3 = buildPushPayload(ev({ message: "çok uzun bulgu metni ".repeat(400) }), new Date("2026-12-10T09:00:00Z"));
ok(pushPayloadBytes(p3) <= 3993, "aşırı uzun mesajda bile yük 3993 baytı aşmaz");

// ── abonelik görünümü ──
ok(subscriptionLabel("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1") === "iOS · Safari", "iOS Safari etiketi");
ok(subscriptionLabel("Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36") === "Android · Chrome", "Android Chrome etiketi");
ok(subscriptionLabel("") === "Cihaz", "boş UA → «Cihaz»");
ok(subscriptionLabel("x".repeat(200)).length <= 40, "etiket kırpılır");

const s = summarySubscriptions([
  { deadAt: null, failCount: 0 },
  { deadAt: null, failCount: 2 },
  { deadAt: "2026-01-01T00:00:00Z", failCount: 5 },
]);
ok(s.total === 3 && s.active === 2 && s.dead === 1 && s.failing === 1, "özet: ölü abonelik etkin sayılmaz");
ok(summarySubscriptions([]).total === 0, "boş liste");

// ── hazırlık / dürüst sınırlar ──
ok(!pushReadiness({ hasVapid: false, enabled: true, activeSubscriptions: 3 }).ready, "VAPID yok → hazır değil");
ok(!pushReadiness({ hasVapid: true, enabled: false, activeSubscriptions: 3 }).ready, "kapalı → hazır değil");
ok(!pushReadiness({ hasVapid: true, enabled: true, activeSubscriptions: 0 }).ready, "abone yok → hazır değil");
ok(pushReadiness({ hasVapid: true, enabled: true, activeSubscriptions: 2 }).ready, "anahtar+açık+abone → hazır");
ok(PUSH_LIMITS.some((l) => l.toLowerCase().includes("ios")), "iOS kurulum sınırı belgelenir");
ok(PUSH_LIMITS.some((l) => l.includes("teslim garantisi değildir")), "teslim garantisi olmadığı yazılır");
ok(PUSH_LIMITS.some((l) => l.includes("kimliksiz")), "yükün kimliksiz olduğu yazılır");
ok(PUSH_MAX_PER_USER === 5, "kullanıcı başına 5 abonelik");

// ── ayar ayrıştırma (fail-safe) ──
ok(parsePushSettings("").enabled === true, "boş ayar → varsayılan etkin");
ok(parsePushSettings("bozuk{json").minSeverity === PUSH_SETTINGS_DEFAULT.minSeverity, "bozuk JSON → varsayılan eşik");
ok(parsePushSettings(JSON.stringify({ enabled: false })).enabled === false, "enabled:false korunur");
ok(parsePushSettings(JSON.stringify({ minSeverity: "saglik" })).minSeverity === "yuksek", "geçersiz eşik → varsayılan");
ok(parsePushSettings(JSON.stringify({ ttl: 10 })).ttl === PUSH_SETTINGS_DEFAULT.ttl, "çok kısa TTL → varsayılan");
ok(parsePushSettings(JSON.stringify({ ttl: 999999 })).ttl === 86_400, "TTL 24 saatle sınırlanır");
ok(parsePushSettings(JSON.stringify({ ttl: 300 })).ttl === 300, "geçerli TTL korunur");

console.log(failed === 0 ? "\npushAlerts: tüm assert geçti" : `\npushAlerts: ${failed} FAIL`);
if (failed) process.exit(1);
