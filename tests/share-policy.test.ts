/**
 * Paylaşım kurum politikası (f-share) — saf karar testleri.
 * Çalıştırma: npm run test:share-policy
 */
import {
  SHARE_POLICY_DEFAULT,
  parseSharePolicy,
  serializeSharePolicy,
  sharePolicyError,
  sharePolicySummary,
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
assert("boş ayar → varsayılan", parseSharePolicy("").maxTtlHours === 720);
assert("bozuk JSON → varsayılan", parseSharePolicy("{bozuk").requireCode === false);
assert("null → varsayılan", parseSharePolicy(null).maxTtlHours === 720);
assert("JSON metni okunur", parseSharePolicy('{"requireCode":true,"maxTtlHours":72}').requireCode === true);
assert("nesne okunur", parseSharePolicy({ requireCode: 1, maxTtlHours: 168 }).requireCode === true);
assert("geçersiz ttl varsayılana döner", parseSharePolicy({ requireCode: true, maxTtlHours: 5 }).maxTtlHours === 720);
assert("izinli ttl korunur", parseSharePolicy({ maxTtlHours: 24 }).maxTtlHours === 24);

// --- serileştirme ---
const ser = serializeSharePolicy({ requireCode: true, maxTtlHours: 72 });
assert("serileştirme iki alan", ser === '{"requireCode":true,"maxTtlHours":72}');
assert("gidiş-dönüş", parseSharePolicy(ser).maxTtlHours === 72);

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

// --- oluşturma kuralları ---
const pol = { requireCode: true, maxTtlHours: 72 };
assert("kodsuz istek reddedilir", sharePolicyError(pol, { accessCode: null, ttlHours: 24 })?.code === "kod-zorunlu");
assert("kodlu istek geçer", sharePolicyError(pol, { accessCode: "123456", ttlHours: 24 }) === null);
assert("tavan aşımı reddedilir", sharePolicyError(pol, { accessCode: "123456", ttlHours: 168 })?.code === "sure-politika");
assert("tavan metni süreyi yazar", sharePolicyError(pol, { accessCode: "123456", ttlHours: 720 })?.error.includes("72") === true);
assert("tavan tam sınırda geçer", sharePolicyError(pol, { accessCode: "123456", ttlHours: 72 }) === null);
assert("izinsiz süre reddedilir", sharePolicyError(pol, { accessCode: "123456", ttlHours: 5000 })?.code === "gecersiz-sure");
assert("NaN süre reddedilir", sharePolicyError(pol, { accessCode: null, ttlHours: Number.NaN })?.code === "gecersiz-sure");
const lax = { requireCode: false, maxTtlHours: 720 };
assert("kodsuz politika kodu zorunlu tutmaz", sharePolicyError(lax, { accessCode: null, ttlHours: 720 }) === null);
assert("kod verilirse de kabul", sharePolicyError(lax, { accessCode: "123456", ttlHours: 24 }) === null);
assert("süre kontrolü koddan önce", (() => {
  const e = sharePolicyError({ requireCode: true, maxTtlHours: 24 }, { accessCode: null, ttlHours: 168 });
  return e?.code === "sure-politika";
})());

// --- özet ---
assert("özet kod zorunlu der", sharePolicySummary({ requireCode: true, maxTtlHours: 72 }).includes("zorunlu"));
assert("özet gün yazar", sharePolicySummary({ requireCode: false, maxTtlHours: 168 }).includes("7 gün"));
assert("özet isteğe bağlı der", sharePolicySummary({ requireCode: false, maxTtlHours: 24 }).includes("isteğe bağlı"));

console.log(`share-policy: ${ok} assert OK`);
