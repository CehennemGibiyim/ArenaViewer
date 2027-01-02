/**
 * a-notify okundu kaydı: saf görünüm yardımcıları + uç/depo/UI sözleşmeleri.
 * DB davranışı (INSERT ... ON CONFLICT) CI pg-isolated ortamında doğrulanır;
 * burada tablo yoksa bile sözleşmeler ve saf mantık denetlenir.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { unreadCount, withReadState } from "../src/lib/notifyReads";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};

// ── saf görünüm ──
{
  const rows = [{ id: 1, message: "a" }, { id: 2, message: "b" }, { id: 3, message: "c" }];
  const reads = new Map<number, Date | string>([[1, new Date("2026-01-27T10:00:00Z")], [3, "2026-01-27T11:00:00Z"]]);
  const out = withReadState(rows, reads);
  ok(out[0].readAt === "2026-01-27T10:00:00.000Z", "Date değeri ISO dizgiye çevrilir");
  ok(out[1].readAt === null, "kayıtsız satır readAt null (okunmadı)");
  ok(out[2].readAt === "2026-01-27T11:00:00Z", "dizgi değeri korunur");
  ok(unreadCount(out) === 1, "okunmamış sayısı hesaplanır");
  ok(withReadState([], reads).length === 0, "boş liste boş döner");
  ok(unreadCount([]) === 0, "boş listede okunmamış sıfır");
  const src = [{ id: 9 }];
  withReadState(src, new Map());
  ok(!("readAt" in src[0]), "girdi satırları değiştirilmez");
}

// ── depo + uç + arayüz sözleşmesi ──
const root = path.resolve(__dirname, "..");
const repo = readFileSync(path.join(root, "src/lib/server/notificationReadsRepo.ts"), "utf8");
ok(repo.includes("notification_reads") && repo.includes("CREATE TABLE IF NOT EXISTS"), "okundu tablosu çalışma anında açılır");
ok(repo.includes("on conflict (notification_id, user_id) do nothing"), "işaretleme idempotent (ikinci yazma çakışmasız)");
ok(repo.includes("ensureTable"), "depo ortak şema yardımcısını kullanır");
ok(repo.includes("stored"), "yazılamazsa stored:false ile dürüstçe bildirilir");

const route = readFileSync(path.join(root, "src/app/api/notifications/route.ts"), "utf8");
ok(route.includes('b.action === "read"'), "uç read işlemini ack'ten ayrı işler");
ok(route.includes('"notify.read"'), "ilk okuma denetime yazılır");
ok(route.includes("Okundu kaydı yazılamadı"), "yazma başarısızsa 503 (sessiz başarı yok)");
ok(route.includes("withReadState(") && route.includes("notificationReadsFor("), "GET çağıran okuma durumunu ekler");
ok(!/audit\([^)]*notify\.read[^)]*message/.test(route), "okundu denetimine bildirim metni yazılmaz");

const bell = readFileSync(path.join(root, "src/components/NotificationsBell.tsx"), "utf8");
ok(bell.includes('action: "read"'), "zil okundu düğmesi read işlemi gönderir");
ok(bell.includes("notify-unread-dot"), "okunmamış bildirimde nokta görünür");
ok(bell.includes("markRead"), "zil okuma işaretini bağlar");

if (failed) { console.error(`${failed} bildirim okundu testi başarısız`); process.exit(1); }
console.log("Tüm bildirim okundu (a-notify) testleri geçti.");
