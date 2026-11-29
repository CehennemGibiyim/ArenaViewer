/**
 * G1 — paylaşılan hız sınırı sayacının proxy'de GERÇEKTEN devrede olması.
 *
 * Neden ayrı test: `RedisRateStore` ve `rateHit` daha önce yazılmıştı ama proxy
 * her zaman kendi bellek sayacını kullanıyordu. Yani `REDIS_URL` tanımlı olsa
 * bile çok örnekli kurulumda gerçek sınır ≈ limit × örnek sayısıydı ve bu
 * hiçbir yerde görünmüyordu. Bu test üç şeyi sabitler:
 *   1. `rateSettle`/`settleWith`: bellek deposu anında, ağ deposu bekleyerek;
 *      zaman aşımında **fail-open** (istek geçer) ve `timedOut` işaretlenir.
 *   2. Redis deposu hatasında istek geçer (fail-open) ve `health()` arızayı görür.
 *   3. Proxy kaynağı paylaşılan depoyu kullanır (`rateHit(..., { shared })`),
 *      429'da `X-RateLimit-Shared`, geçen isteklerde de sınır başlıkları yazılır.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  MemoryRateStore, RedisRateStore, rateHit, rateSettle, settleWith, ruleFor, rateSubject,
  resetRateSubject, type RedisLike, type RateRule,
} from "../src/lib/webSecurity";

const rule: RateRule = { limit: 2, windowMs: 60_000 };
const now = 1_700_000_000_000;

async function main() {
  // ── 1) ruleFor sınıf eşleşmeleri (alt yollar dahil) ────────────────────────
  const cases: [string, string, string | null][] = [
    ["/api/shares/abc123", "DELETE", "write"],   // \b ile "api" sınıfına düşüyordu
    ["/api/shares", "POST", "write"],
    ["/api/reports/5/addenda", "POST", "write"],
    ["/api/notifications/sweep", "POST", "write"],
    ["/api/admin/keyring", "POST", "write"],
    ["/api/reports", "GET", "api"],              // okuma: gevşek sınıf
    ["/api/auth/login", "POST", "auth"],
    ["/api/analyze", "POST", "ai"],
    ["/api/pacs/stow", "POST", "pacs"],
    ["/api/csp-report", "POST", "csp"],
    ["/sayfa", "GET", null],
  ];
  for (const [path, method, want] of cases) {
    assert.equal(ruleFor(path, method)?.name ?? null, want, `${method} ${path}`);
}

  // ── 2) rateSettle: bellek deposu anında karar verir ───────────────────────
  const mem = new MemoryRateStore();
  assert.equal(mem.shared, false);
  const s1 = rateSettle(mem, "ip:1.2.3.4", rule, now);
  assert.equal(s1.shared, false);
  // Bellek deposunda söz aynı turda çözülür; her iki yol da doğru sonucu vermeli.
  const r1 = s1.immediate ?? (await settleWith(s1, rule, 100)).result;
  assert.equal(r1.ok, true);
  assert.equal(r1.remaining, 1);
  const r2 = await settleWith(rateSettle(mem, "ip:1.2.3.4", rule, now), rule, 100);
  assert.equal(r2.result.remaining, 0);
  const r3 = await settleWith(rateSettle(mem, "ip:1.2.3.4", rule, now), rule, 100);
  assert.equal(r3.result.ok, false, "bellek sayacı sınırı uygular");
  assert.ok(r3.result.retryAfterSec >= 1);

  // ── 3) Ağ deposu: yavaşsa zaman aşımı → fail-open + timedOut ──────────────
  const yavas: RedisLike = { eval: () => new Promise(() => {}) };  // asla dönmez
  const yavasStore = new RedisRateStore(yavas);
  assert.equal(yavasStore.shared, true);
  const t0 = Date.now();
  const gec = await settleWith(rateSettle(yavasStore, "ip:5.6.7.8", rule, now), rule, 40);
  assert.equal(gec.timedOut, true, "zaman aşımı işaretlenir");
  assert.equal(gec.result.ok, true, "zaman aşımında istek GEÇER (fail-open)");
  assert.ok(Date.now() - t0 < 2000, "zaman aşımı kısa tutulur");

  // ── 4) Redis hatası: fail-open + health arızayı görür ─────────────────────
  const bozuk: RedisLike = { eval: async () => { throw new Error("ECONNREFUSED"); } };
  const bozukStore = new RedisRateStore(bozuk);
  const hata = await settleWith(rateSettle(bozukStore, "ip:9.9.9.9", rule, now), rule, 100);
  assert.equal(hata.result.ok, true, "Redis hatasında istek geçer");
  const h = await bozukStore.health();
  assert.equal(h.ok, false, "sağlık durumu arızayı gösterir");
  assert.match(h.detail, /FAIL-OPEN/);

  // ── 5) rateHit: paylaşılan depo varsa ONdan sayar ────────────────────────
  const paylasilan = new RedisRateStore({ eval: async () => [2, now, 2] });
  const ortak = await rateHit("ip:1.1.1.1", rule, { memory: mem, shared: paylasilan });
  assert.equal(ortak.shared, true, "paylaşılan depo kullanıldı");
  assert.equal(ortak.remaining, 0);
  const yerel = await rateHit("ip:1.1.1.1", rule, { memory: mem });
  assert.equal(yerel.shared, false, "paylaşılan yoksa bellek");

  // ── 6) Proxy gerçekten paylaşılan depoyu kullanıyor (tel bağlantısı) ─────
  const proxy = readFileSync("src/proxy.ts", "utf8");
  assert.match(proxy, /rateHit\(rateSubject\(rule\.name, req\.headers\), rule\.rule, \{ memory: memoryStore\(\), shared: store \}\)/,
    "proxy paylaşılan depoyu rateHit'e verir (sınıf adlı anahtar)");
  assert.match(proxy, /settleWith\(\{ immediate: null, pending: karar \}, rule\.rule\)/, "ağ kararı zaman aşımıyla yarışır");
  assert.match(proxy, /X-RateLimit-Shared/);
  assert.match(proxy, /export async function proxy/, "proxy async");
  assert.doesNotMatch(proxy, /limiter\.hit\(/, "eski yalnız-bellek yolu kalmadı");

    // ── 7) Sınıf ayrımı: bir uçtaki trafik diğerinin kotasını yakmaz ─────────
  const hdr = new Headers({ "x-forwarded-for": "203.0.113.9" });
  assert.equal(rateSubject("auth", hdr), "auth:ip:203.0.113.9", "anahtar sınıf adını taşır");
  assert.notEqual(rateSubject("auth", hdr), rateSubject("ai", hdr), "sınıflar ayrı sayaç");
  const m2 = new MemoryRateStore();
  for (let i = 0; i < 10; i++) await m2.hit(rateSubject("auth", hdr), { limit: 10, windowMs: 60_000 }, now);
  assert.equal((await m2.hit(rateSubject("auth", hdr), { limit: 10, windowMs: 60_000 }, now)).ok, false, "auth kotası doldu");
  assert.equal((await m2.hit(rateSubject("ai", hdr), { limit: 10, windowMs: 60_000 }, now)).ok, true, "AI kotası etkilenmedi");
  assert.ok(rateSubject("auth", hdr, "dr.ayse").startsWith("auth:u:"), "kullanıcı anahtarı da sınıf taşır");

  // ── 8) Başarılı girişte sayaç SIFIRLANIR (ölü `reset` yeniden bağlandı) ──
  const m3 = new MemoryRateStore();
  const anahtar = rateSubject("auth", hdr);
  for (let i = 0; i < 10; i++) await m3.hit(anahtar, { limit: 10, windowMs: 60_000 }, now);
  assert.equal((await m3.hit(anahtar, { limit: 10, windowMs: 60_000 }, now)).ok, false);
  assert.equal(await resetRateSubject("auth", hdr, { memory: m3 }), true);
  assert.equal((await m3.hit(anahtar, { limit: 10, windowMs: 60_000 }, now)).ok, true, "sıfırlama sonrası yeniden deneme hakkı var");
  // Paylaşılan depo varsa ORADA sıfırlanır (bellek değil).
  let redisReset = "";
  const paylasilan2 = new RedisRateStore({
    eval: async (script: string, _n: number, key: string) => { redisReset = String(key); return 1; },
  });
  await resetRateSubject("auth", hdr, { memory: m3, shared: paylasilan2 });
  assert.match(redisReset, /av:rate:auth:ip:203\.0\.113\.9/, "paylaşılan depoda doğru anahtar sıfırlandı");

  // Login rotası sıfırlamayı gerçekten çağırıyor (tel bağlantısı).
  const login = readFileSync("src/app/api/auth/login/route.ts", "utf8");
  assert.match(login, /resetRateSubject\("auth", req\.headers/, "başarılı giriş auth sayacını sıfırlar");
  assert.match(proxy, /rateSubject\(rule\.name, req\.headers\)/, "proxy sınıf adlı anahtar kullanır");

  console.log("PASS g-webhard paylaşılan sayaç: proxy Redis'i kullanıyor, fail-open + sınır başlıkları, kural sınıfları");
}

  main().catch((e) => { console.error(e); process.exit(1); });

