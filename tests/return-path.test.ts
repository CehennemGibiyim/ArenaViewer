/**
 * Dönüş yolu güvenliği (w-auth) — açık yönlendirme (CWE-601) testleri.
 *
 * 1. Saf kural: aynı kökende kalan yollar kabul, kaçışlar reddedilir.
 * 2. **Gerçek kusur regresyonu:** eski `startsWith("/")` kontrolü `/\evil.example`
 *    yolunu kabul ediyordu ve `new URL()` bunu `https://evil.example` yapıyordu.
 *    Aynı kaçış `integrationAdapters.safeReturnPath` üzerinden de sınanır
 *    (tek kaynak iddiası: iki fonksiyon aynı sonucu vermeli).
 * 3. Depo kapısı: elle yazılmış `startsWith("//")` kontrolleri geri gelmesin —
 *    giriş akışları ortak kuralı kullanmalı.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MAX_RETURN_PATH, returnPathOr, safeReturnPath } from "../src/lib/returnPath";
import { safeReturnPath as adaptersSafeReturnPath } from "../src/lib/integrationAdapters";

let ok = 0;
function check(name: string, cond: boolean) {
  if (!cond) throw new Error(`FAIL: ${name}`);
  ok += 1;
}

const BASE = "http://local.invalid/";
/** Yolun çözümlendiği köken — tarayıcının yönlendirmede kullanacağı adres. */
const originOf = (p: string) => new URL(p, BASE).origin;

// ── 1) Kabul: aynı kökende kalan yollar ─────────────────────────────────────
for (const p of ["/", "/tercihler", "/rapor/5?x=1", "/a#b", "/a?q=//x", "/yonetim/kullanicilar?tab=users"]) {
  assert.equal(safeReturnPath(p), p, `kabul edilmeli: ${p}`);
  ok += 1;
}
assert.equal(safeReturnPath("  /a  "), "/a", "baş/son boşluk kırpılır");
ok += 1;
assert.equal(returnPathOr(undefined), "/", "tanımsız → kök");
assert.equal(returnPathOr("//evil"), "/", "güvensiz → kök");
assert.equal(returnPathOr("//evil", "/tercihler"), "/tercihler", "güvensiz → verilen yedek");
ok += 2;

// ── 2) Red: gerçek kaçışlar ────────────────────────────────────────────────
const escapes: [string, string][] = [
  ["//evil.example", "protokol-göreli"],
  ["/\\evil.example", "ters bölü → tarayıcıda //"],
  ["/\\/evil.example", "ters bölü + eğik çizgi"],
  ["\\/evil.example", "ters bölüyle başlayan"],
  ["/\t/x", "sekme karakteri"],
  ["/\n/x", "satır başı"],
  ["/\u0000/x", "NUL"],
  ["/%2f%2fevil.example", "kodlanmış çift eğik çizgi"],
  ["/%5cevil.example", "kodlanmış ters bölü"],
  ["https://evil.example", "mutlak adres"],
  ["http://evil.example/x", "mutlak adres (http)"],
  ["javascript:alert(1)", "javascript şeması"],
  ["data:text/html,<script>alert(1)</script>", "data şeması"],
  ["", "boş"],
  ["x", "eğik çizgisiz"],
  ["   ", "yalnız boşluk"],
];
for (const [p, why] of escapes) {
  assert.equal(safeReturnPath(p), null, `reddedilmeli (${why}): ${JSON.stringify(p)}`);
  ok += 1;
}
assert.equal(safeReturnPath("/" + "a".repeat(MAX_RETURN_PATH)), null, "aşırı uzun yol reddedilir");
ok += 1;

// ── 3) Regresyon: kabul edilen her yol gerçekten aynı kökende kalıyor ───────
// Eski kusur burada görünür: `/\evil.example` eski kontrolden geçip
// `https://evil.example` üretiyordu. Artık kabul listesinin tamamı aynı kökende.
const accepted = ["/", "/tercihler", "/rapor/5?x=1", "/a#b", "/a?q=//x", "/%2e%2e/ok"];
for (const p of accepted) {
  const v = safeReturnPath(p);
  if (v === null) continue;
  assert.equal(originOf(v), "http://local.invalid", `kabul edilen yol köken değiştirmemeli: ${p}`);
  ok += 1;
}
// Eski (kusurlu) kuralın kaçırdığı örnek — kanıt olarak burada da doğrulanır.
const oldRule = (p: string) => p.startsWith("/") && !p.startsWith("//") && !/[\s\r\n]/.test(p) ? p : null;
const sneaky = "/\\evil.example";
assert.equal(oldRule(sneaky), sneaky, "eski kural bu yolu kabul ediyordu (kusurun kanıtı)");
assert.equal(originOf(sneaky), "http://evil.example", "…ve başka kökene çözümleniyordu");
assert.equal(safeReturnPath(sneaky), null, "yeni kural reddeder");
ok += 3;

// ── 4) Tek kaynak: adaptör katmanı aynı sonucu verir ───────────────────────
for (const p of ["/tercihler", "/\\evil.example", "//evil.example", "https://evil.example", "/%2f%2f"]) {
  assert.equal(adaptersSafeReturnPath(p), safeReturnPath(p), `adaptör ile çekirdek aynı sonucu vermeli: ${JSON.stringify(p)}`);
  ok += 1;
}

// ── 5) Depo kapısı: elle yazılmış kopya kontrol geri gelmesin ──────────────
const flows = [
  "src/app/api/auth/oidc/start/route.ts",
  "src/app/api/auth/oidc/callback/route.ts",
  "src/app/api/auth/saml/start/route.ts",
  "src/app/api/auth/saml/callback/route.ts",
  "src/components/LoginForm.tsx",
];
for (const f of flows) {
  const src = readFileSync(f, "utf8");
  check(`${f}: ortak kuralı kullanır`, /returnPathOr\(|returnPath\(/.test(src));
  check(`${f}: elle yazılmış // kontrolü yok`, !/startsWith\("\/\/"\)/.test(src));
}
const samlLib = readFileSync("src/lib/server/saml.ts", "utf8");
check("saml.ts: imzalı durumdaki dönüş yolu da ortak kuraldan geçer", samlLib.includes("returnPathOr(o.x)"));
check("saml.ts: elle yazılmış // kontrolü yok", !samlLib.includes('startsWith("//")'));
const adapters = readFileSync("src/lib/integrationAdapters.ts", "utf8");
check("adaptörler kuralı yeniden dışa aktarır (kopya yok)", adapters.includes('from "./returnPath"') && !adapters.includes('startsWith("//")'));

console.log(`return-path: ${ok} assert OK (açık yönlendirme kapalı, 6 akış tek kuralı kullanıyor)`);
