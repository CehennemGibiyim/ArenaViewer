/**
 * Paylaşım kurum politikası (f-share) — saf karar testleri.
 * Çalıştırma: npm run test:share-policy
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  SHARE_POLICY_DEFAULT,
  parseSharePolicy,
  serializeSharePolicy,
  sharePolicyError,
  sharePolicySummary,
  shareRequiresCode,
  validateSharePolicy,
} from "../src/lib/sharePolicy";

let ok = 0;
function assert(name: string, cond: boolean) {
  if (!cond) throw new Error(`FAIL: ${name}`);
  ok += 1;
}

// --- varsayılan / ayrıştırma ---
assert("varsayılan kod istemez", SHARE_POLICY_DEFAULT.requireCode === false);
assert("varsayılan tavan 720", SHARE_POLICY_DEFAULT.maxTtlHours === 720);
assert("varsayılan görüntüleme tavansız", SHARE_POLICY_DEFAULT.maxViewsCap === null);
assert("boş ayar → varsayılan", parseSharePolicy("").maxTtlHours === 720);
assert("bozuk JSON → varsayılan", parseSharePolicy("{bozuk").requireCode === false);
assert("null → varsayılan", parseSharePolicy(null).maxTtlHours === 720);
assert("JSON metni okunur", parseSharePolicy('{"requireCode":true,"maxTtlHours":72}').requireCode === true);
assert("alan eski kayıtta yoksa tavan yok", parseSharePolicy('{"requireCode":true,"maxTtlHours":72}').maxViewsCap === null);
assert("nesne okunur", parseSharePolicy({ requireCode: 1, maxTtlHours: 168 }).requireCode === true);
assert("geçersiz ttl varsayılana döner", parseSharePolicy({ requireCode: true, maxTtlHours: 5 }).maxTtlHours === 720);
assert("izinli ttl korunur", parseSharePolicy({ maxTtlHours: 24 }).maxTtlHours === 24);
assert("izinli tavan korunur", parseSharePolicy({ maxViewsCap: 10 }).maxViewsCap === 10);
assert("liste dışı tavan yok sayılır (okuma)", parseSharePolicy({ maxViewsCap: 7 }).maxViewsCap === null);
assert("metin tavan sayıya çevrilir", parseSharePolicy({ maxViewsCap: "25" }).maxViewsCap === 25);

// --- serileştirme ---
const ser = serializeSharePolicy({ requireCode: true, maxTtlHours: 72, maxViewsCap: null });
assert("serileştirme üç alan", ser === '{"requireCode":true,"maxTtlHours":72,"maxViewsCap":null}');
assert("gidiş-dönüş", parseSharePolicy(ser).maxTtlHours === 72);
assert("tavan gidiş-dönüş", parseSharePolicy(serializeSharePolicy({ requireCode: false, maxTtlHours: 24, maxViewsCap: 5 })).maxViewsCap === 5);

// --- doğrulama (yazma) ---
const v1 = validateSharePolicy({ requireCode: true, maxTtlHours: 24 });
assert("geçerli politika", v1.ok === true && v1.ok && v1.policy.maxTtlHours === 24);
const v2 = validateSharePolicy({ requireCode: "true" });
assert("tip hatası reddedilir", v2.ok === false && v2.code === "gecersiz");
const v3 = validateSharePolicy({ maxTtlHours: 10 });
assert("izinsiz süre reddedilir", v3.ok === false && v3.code === "gecersiz-sure");
assert("izinsiz süre mesajı liste verir", v3.ok === false && v3.error.includes("24"));
const v4 = validateSharePolicy(null);
assert("null politika reddedilir", v4.ok === false);
assert("requireCode yoksa false", (() => {
  const r = validateSharePolicy({ maxTtlHours: 168 });
  return r.ok && r.policy.requireCode === false;
})());
assert("tavan yoksa null", (() => {
  const r = validateSharePolicy({ maxTtlHours: 168 });
  return r.ok && r.policy.maxViewsCap === null;
})());
assert("açık null tavan geçerli", (() => {
  const r = validateSharePolicy({ maxTtlHours: 168, maxViewsCap: null });
  return r.ok && r.policy.maxViewsCap === null;
})());
assert("izinli tavan geçerli", (() => {
  const r = validateSharePolicy({ maxTtlHours: 168, maxViewsCap: 100 });
  return r.ok && r.policy.maxViewsCap === 100;
})());
for (const bad of [0, 2, 7, -1, 1000, "cok"]) {
  const r = validateSharePolicy({ maxTtlHours: 168, maxViewsCap: bad });
  assert(`liste dışı tavan reddedilir (${String(bad)})`, r.ok === false && r.code === "gecersiz-tavan");
}

// --- oluşturma kuralları ---
const pol = { requireCode: true, maxTtlHours: 72, maxViewsCap: null };
assert("kodsuz istek reddedilir", sharePolicyError(pol, { accessCode: null, ttlHours: 24 })?.code === "kod-zorunlu");
assert("kodlu istek geçer", sharePolicyError(pol, { accessCode: "123456", ttlHours: 24 }) === null);
assert("tavan aşımı reddedilir", sharePolicyError(pol, { accessCode: "123456", ttlHours: 168 })?.code === "sure-politika");
assert("tavan metni süreyi yazar", sharePolicyError(pol, { accessCode: "123456", ttlHours: 720 })?.error.includes("72") === true);
assert("tavan tam sınırda geçer", sharePolicyError(pol, { accessCode: "123456", ttlHours: 72 }) === null);
assert("izinsiz süre reddedilir", sharePolicyError(pol, { accessCode: "123456", ttlHours: 5000 })?.code === "gecersiz-sure");
assert("NaN süre reddedilir", sharePolicyError(pol, { accessCode: null, ttlHours: Number.NaN })?.code === "gecersiz-sure");
const lax = { requireCode: false, maxTtlHours: 720, maxViewsCap: null };
assert("kodsuz politika kodu zorunlu tutmaz", sharePolicyError(lax, { accessCode: null, ttlHours: 720 }) === null);
assert("kod verilirse de kabul", sharePolicyError(lax, { accessCode: "123456", ttlHours: 24 }) === null);
assert("sınırsız link tavansız politikada geçer", sharePolicyError(lax, { accessCode: null, ttlHours: 24, maxViews: null }) === null);
assert("süre kontrolü koddan önce", (() => {
  const e = sharePolicyError({ requireCode: true, maxTtlHours: 24, maxViewsCap: null }, { accessCode: null, ttlHours: 168 });
  return e?.code === "sure-politika";
})());

// --- görüntüleme tavanı ---
const capped = { requireCode: false, maxTtlHours: 720, maxViewsCap: 10 };
assert("tavan varken sınırsız reddedilir", sharePolicyError(capped, { accessCode: null, ttlHours: 24, maxViews: null })?.code === "goruntuleme-politika");
assert("tavan varken belirsiz limit reddedilir", sharePolicyError(capped, { accessCode: null, ttlHours: 24 })?.code === "goruntuleme-politika");
assert("sınırsız reddi nedeni açık", sharePolicyError(capped, { accessCode: null, ttlHours: 24, maxViews: null })?.error.includes("sınırsız") === true);
assert("tavan üstü limit reddedilir", sharePolicyError(capped, { accessCode: null, ttlHours: 24, maxViews: 25 })?.code === "goruntuleme-politika");
assert("tavan üstü mesajı tavanı yazar", sharePolicyError(capped, { accessCode: null, ttlHours: 24, maxViews: 25 })?.error.includes("10") === true);
assert("tavan sınırında geçer", sharePolicyError(capped, { accessCode: null, ttlHours: 24, maxViews: 10 }) === null);
assert("tavan altı geçer", sharePolicyError(capped, { accessCode: null, ttlHours: 24, maxViews: 3 }) === null);
assert("kod kontrolü görüntülemeden önce", (() => {
  const e = sharePolicyError({ requireCode: true, maxTtlHours: 720, maxViewsCap: 10 }, { accessCode: null, ttlHours: 24, maxViews: null });
  return e?.code === "kod-zorunlu";
})());

// --- özet ---
assert("özet kod zorunlu der", sharePolicySummary({ requireCode: true, maxTtlHours: 72, maxViewsCap: null }).includes("zorunlu"));
assert("özet gün yazar", sharePolicySummary({ requireCode: false, maxTtlHours: 168, maxViewsCap: null }).includes("7 gün"));
assert("özet isteğe bağlı der", sharePolicySummary({ requireCode: false, maxTtlHours: 24, maxViewsCap: null }).includes("isteğe bağlı"));
assert("özet tavansız der", sharePolicySummary({ requireCode: false, maxTtlHours: 24, maxViewsCap: null }).includes("tavansız"));
assert("özet tavanı yazar", sharePolicySummary({ requireCode: false, maxTtlHours: 24, maxViewsCap: 10 }).includes("tavanı 10"));

// --- bağlantı düzeyi kod zorunluluğu (f-share) ---
assert("etkin zorunluluk: kurum", shareRequiresCode({ requireCode: true, maxTtlHours: 720, maxViewsCap: null }, undefined) === true);
assert("etkin zorunluluk: bağlantı", shareRequiresCode({ requireCode: false, maxTtlHours: 720, maxViewsCap: null }, true) === true);
assert("etkin zorunluluk: yok", shareRequiresCode({ requireCode: false, maxTtlHours: 720, maxViewsCap: null }, undefined) === false);
assert("etkin zorunluluk: bağlantı kurumun önünü kesmez", shareRequiresCode({ requireCode: true, maxTtlHours: 720, maxViewsCap: null }, false) === true);
assert("bağlantı düzeyi zorunluluk kodsuz reddedilir", sharePolicyError(lax, { accessCode: null, ttlHours: 24, requireCode: true })?.code === "kod-zorunlu");
assert("bağlantı düzeyi ret nedeni bağlantıyı söyler", (sharePolicyError(lax, { accessCode: null, ttlHours: 24, requireCode: true })?.error.includes("Bu bağlantı") ?? false) === true);
assert("bağlantı düzeyi zorunluluk kodla geçer", sharePolicyError(lax, { accessCode: "123456", ttlHours: 24, requireCode: true }) === null);
assert("bağlantı false kurum zorunluluğunu gevşetemez", sharePolicyError({ requireCode: true, maxTtlHours: 720, maxViewsCap: null }, { accessCode: null, ttlHours: 24, requireCode: false })?.code === "kod-zorunlu");
assert("bağlantı false + kod verilirse geçer", sharePolicyError({ requireCode: true, maxTtlHours: 720, maxViewsCap: null }, { accessCode: "123456", ttlHours: 24, requireCode: false }) === null);
assert("requireCode yoksa eski davranış", sharePolicyError(lax, { accessCode: null, ttlHours: 24 }) === null);

// --- rota/UI sözleşmesi (kaynak kilidi) ---
const sharesRoute = readFileSync(join(process.cwd(), "src/app/api/shares/route.ts"), "utf8");
assert("rota requireCode'u politikaya iletir", sharesRoute.includes("requireCode: linkRequireCode"));
assert("rota mantıksal olmayan requireCode'u reddeder", sharesRoute.includes("gecersiz-kod-zorunlulugu"));
assert("denetim etkin zorunluluğu taşır", sharesRoute.includes("codeRequired"));
const rpm = readFileSync(join(process.cwd(), "src/components/ReportPrintModal.tsx"), "utf8");
assert("rapor paylaşımında bağlantı düzeyi anahtar var", rpm.includes("shareRequireCode"));
const sid = readFileSync(join(process.cwd(), "src/components/ShareImageDialog.tsx"), "utf8");
assert("görüntü paylaşımında bağlantı düzeyi anahtar var", sid.includes("requireCode: requireCode ? true : undefined"));

console.log(`share-policy: ${ok} assert OK`);
