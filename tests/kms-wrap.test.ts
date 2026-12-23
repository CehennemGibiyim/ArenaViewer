/**
 * g-kms kalanı — harici KMS ile **imzalı anahtar sarmalama**.
 *
 * Neden ayrı test: bu kod anahtar yaşam döngüsünün en kritik yeridir; yanlış
 * anahtarla şifreleme **veri kaybı** demektir. Burada üç güvence sınanır:
 *   1. sarmalanmış kayıt biçimi (bozuk satır tüm halkayı reddeder),
 *   2. sağlayıcı sözleşmesi (yerel: AAD + GCM bütünlüğü; http: HMAC imza),
 *   3. halka kurulumu (`initKeyringFromKms`): kid uyuşmazlığı/imza hatasında
 *      halka **kurulmaz**, doğru durumda anahtar yalnız bellekte kurulur.
 */
import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes } from "node:crypto";
import {
  deriveLocalKek, hexEqual, HttpKmsProvider, LocalWrapProvider, packWrappedKey,
  parseWrappedKey, parseWrappedKeyring, WRAPPED_PREFIX,
} from "../src/lib/kmsWrap";
import { canWrap, ensureKeyring, initKeyringFromKms, kmsConfig, kmsStatus, providerFromConfig, wrapNewDek, wrappedConfigFor } from "../src/lib/server/kmsKeyring";
import {
  decryptText, encryptText, getKeyring, installKeyring, keyId, keyringInfo, keyringProblem, keySource, KeyringUnavailableError, resetKeyring,
} from "../src/lib/server/crypto";

let pass = 0, fail = 0;
const ok = (c: boolean, m: string) => { if (c) { pass++; console.log(`PASS ${m}`); } else { fail++; console.log(`FAIL ${m}`); } };
const hmac = (k: string, s: string) => createHmac("sha256", k).update(s).digest("hex");

async function main() {
  // ── 1. Kayıt biçimi ──
  const dek = randomBytes(32);
  const kek = deriveLocalKek("test-kek-secret-at-least-16-chars");
  const local = new LocalWrapProvider(kek);
  const wrapped = await local.wrap(dek, "kek-1");
  const record = {
    provider: "local", keyId: "kek-1", kid: keyId(dek), createdAt: "2026-12-01T09:00:00.000Z", wrapped,
  };
  const packedLine = packWrappedKey(record);
  ok(packedLine.startsWith(WRAPPED_PREFIX), `sarmalanmış kayıt öneki doğru (${packedLine.slice(0, 12)}…)`);
  const parsed = parseWrappedKey(packedLine);
  ok(parsed?.kid === record.kid && parsed.keyId === "kek-1" && parsed.wrapped === wrapped, "paketle/çöz kayıpsız");
  ok(parseWrappedKey("enc:v2:abc") === null, "yanlış önek reddedilir");
  ok(parseWrappedKey(`${WRAPPED_PREFIX}local:kek-1:kisa:2026-12-01T09:00:00.000Z:xx`) === null, "geçersiz kid reddedilir");
  ok(parseWrappedKeyring(packedLine).length === 1, "tek satırlık halka çözülür");
  assert.throws(() => parseWrappedKeyring(`${packedLine},bozuk-satir`), /biçim bozuk/, "bozuk satır tüm halkayı reddeder");
  ok(parseWrappedKeyring("").length === 0, "boş yapılandırma boş halka");
  assert.throws(() => packWrappedKey({ ...record, kid: "kisa" }), /geçersiz/, "geçersiz kid paketlenmez");

  // ── 2. Yerel sağlayıcı: AAD + GCM bütünlüğü ──
  ok((await local.unwrap(wrapped, "kek-1")).equals(dek), "yerel sarmalama çözülür");
  await assert.rejects(() => local.unwrap(wrapped, "baska-kek"), /^Error/, "yanlış KEK kimliği (AAD) çözmez");
  const tampered = wrapped.slice(0, -4) + (wrapped.endsWith("AAAA") ? "BBBB" : "AAAA");
  await assert.rejects(() => local.unwrap(tampered, "kek-1"), /^Error/, "değiştirilmiş sarmalanmış metin reddedilir");
  await assert.rejects(() => local.wrap(Buffer.alloc(16), "kek-1"), /32 bayt/, "16 bayt anahtar sarmalanmaz");
  assert.throws(() => deriveLocalKek("kisa"), /en az 16/, "kısa yerel sır reddedilir");
  assert.throws(() => new LocalWrapProvider(Buffer.alloc(8)), /32 bayt/, "geçersiz KEK uzunluğu reddedilir");

  // ── 3. HTTP sağlayıcı: istek/yanıt imzası ──
  const hmacKey = "paylasilan-imza-sirri-1234567890";
  interface Call { url: string; body: string; sig: string; auth: string }
  const calls: Call[] = [];
  let signResponses = true;
  let responseKeyLength = 32;
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = String(init?.body ?? "");
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({ url, body, sig: headers["x-kms-signature"], auth: headers.authorization });
    const req = JSON.parse(body) as { keyId: string; plaintext?: string; ciphertext?: string };
    const value = url.endsWith("/wrap")
      ? Buffer.from(`sarmalanmis:${req.plaintext}`).toString("base64")
      : req.ciphertext === "gecerli"
        ? Buffer.alloc(responseKeyLength, 7).toString("base64")
        : Buffer.alloc(responseKeyLength, 7).toString("base64");
    const resp: Record<string, string> = { keyId: req.keyId };
    if (url.endsWith("/wrap")) resp.ciphertext = value; else resp.plaintext = value;
    const outHeaders: Record<string, string> = { "content-type": "application/json" };
    if (signResponses) outHeaders["x-kms-signature"] = hmac(hmacKey, `${url.endsWith("/wrap") ? "/wrap" : "/unwrap"}\n${req.keyId}\n${value}`);
    return new Response(JSON.stringify(resp), { status: 200, headers: outHeaders });
  }) as typeof fetch;
  const http = new HttpKmsProvider({ endpoint: "https://kms.kurum.local/v1", token: "tok-abc", hmacKey, fetchImpl });

  const cipher = await http.wrap(dek, "kek-9");
  ok(calls[0].url === "https://kms.kurum.local/v1/wrap", "sarmalama ucu doğru adrese gider");
  ok(calls[0].auth === "Bearer tok-abc", "Bearer belirteci gönderilir");
  ok(calls[0].sig === hmac(hmacKey, calls[0].body), "istek gövdesi HMAC ile imzalanır");
  ok(JSON.parse(calls[0].body).ts && JSON.parse(calls[0].body).nonce, "istek zaman damgası + nonce taşır (yeniden oynatma zorlaşır)");
  ok(cipher.length > 0, "sarmalanmış metin döner");

  const unwrapped = await http.unwrap("gecerli", "kek-9");
  ok(unwrapped.length === 32, "KMS'ten çözülen DEK 32 bayt");
  ok(calls[1].sig === hmac(hmacKey, calls[1].body), "çözme isteği de imzalı");

  signResponses = false;
  await assert.rejects(() => http.unwrap("gecerli", "kek-9"), /imzası doğrulanamadı/, "imzasız yanıt kabul edilmez");
  signResponses = true;
  responseKeyLength = 16;
  await assert.rejects(() => http.unwrap("gecerli", "kek-9"), /32 bayt değil/, "kısa anahtar reddedilir");
  responseKeyLength = 32;
  await assert.rejects(() => new HttpKmsProvider({ endpoint: "https://kms/x", token: "t", hmacKey, fetchImpl: (async () => new Response("nope", { status: 403 })) as typeof fetch }).unwrap("c", "k"), /KMS \/unwrap 403/, "yetki hatası açık");
  await assert.rejects(() => new HttpKmsProvider({ endpoint: "https://kms/x", token: "t", hmacKey, fetchImpl: (async () => new Response("html", { status: 200 })) as typeof fetch }).wrap(dek, "k"), /JSON değil/, "JSON olmayan yanıt reddedilir");
  ok(hexEqual("a".repeat(64), "a".repeat(64)) && !hexEqual("a".repeat(64), "b".repeat(64)), "sabit zamanlı hex karşılaştırma doğru");

  // ── 4. Halka kurulumu (initKeyringFromKms) ──
  const dek2 = randomBytes(32);
  const line2 = packWrappedKey({
    provider: "local", keyId: "kek-1", kid: keyId(dek2), createdAt: "2026-12-02T09:00:00.000Z",
    wrapped: await local.wrap(dek2, "kek-1"),
  });
  const env = { DATA_ENCRYPTION_KEYS_WRAPPED: line2, KMS_PROVIDER: "local", KMS_LOCAL_KEK: "test-kek-secret-at-least-16-chars" };

  ok(kmsConfig({}) === null, "sarmalanmış anahtar yok → KMS yapılandırılmamış");
  const status0 = kmsStatus({});
  ok(!status0.configured && status0.keys.length === 0, "durum: yapılandırılmadı");
  const status1 = kmsStatus(env);
  ok(status1.configured && status1.provider === "local" && status1.keys.length === 1 && status1.keys[0].kid === keyId(dek2), "durum: kayıt kimliği okunur (sarmalanmış metin gösterilmez)");
  ok(!JSON.stringify(status1).includes(line2), "durum özeti sarmalanmış metni sızdırmaz");
  ok(providerFromConfig(kmsConfig(env)!, env) instanceof LocalWrapProvider, "yapılandırmadan sağlayıcı üretilir");

  // Yanlış yerel sır → çözme başarısız, halka KURULMAZ.
  const wrong = await initKeyringFromKms({ env: { ...env, KMS_LOCAL_KEK: "baska-bir-sir-1234567890" } });
  ok(!wrong.ok && Boolean(wrong.error), `yanlış KEK ile halka kurulmaz: ${wrong.error?.slice(0, 60)}`);

  // kid uyuşmazlığı (sarmalanmış metin başka anahtara ait) → reddedilir.
  const mismatched = packWrappedKey({
    provider: "local", keyId: "kek-1", kid: "deadbeef", createdAt: "2026-12-02T09:00:00.000Z",
    wrapped: await local.wrap(dek2, "kek-1"),
  });
  const bad2 = await initKeyringFromKms({ env: { ...env, DATA_ENCRYPTION_KEYS_WRAPPED: mismatched } });
  ok(!bad2.ok && /uyuşmuyor/.test(bad2.error ?? ""), `kimlik uyuşmazlığı yakalanır: ${bad2.error}`);

  // Doğru yapılandırma → halka kurulur, şifreleme KMS anahtarıyla yapılır.
  resetKeyring();
  const init = await initKeyringFromKms({ env });
  ok(init.ok && init.kids.length === 1 && init.kids[0] === keyId(dek2), "halka KMS'ten kurulur");
  ok(keySource() === "kms", "anahtar kaynağı 'kms' olarak işaretlenir");
  const enc = encryptText("hasta kimliği");
  ok(enc.startsWith(`enc:v2:${keyId(dek2)}:`), "şifreleme KMS'ten çözülen anahtarla yapılır");
  ok(decryptText(enc) === "hasta kimliği", "kayıt geri çözülür");
  resetKeyring();
  installKeyring([randomBytes(32)], { source: "env" });
  ok(keySource() === "env", "halka değiştirilince kaynak güncellenir");

  // ── 4b. Mevcut kurulumun KMS'e geçişi ──
  const yerelAnahtar = randomBytes(32);
  resetKeyring();
  installKeyring([yerelAnahtar], { source: "env" });
  const eskiKayit = encryptText("KMS öncesi hasta");
  resetKeyring();
  const gecis = await initKeyringFromKms({ env: { ...env, DATA_ENCRYPTION_KEY: yerelAnahtar.toString("base64") } });
  ok(gecis.ok && gecis.kids.length === 1 && getKeyring().current === keyId(dek2), "geçişte yazan anahtar KMS'tendir");
  ok(decryptText(eskiKayit) === "KMS öncesi hasta", "geçişten önceki kayıt okunur kalır (rotasyonla taşınabilir)");
  ok(encryptText("yeni").startsWith(`enc:v2:${keyId(dek2)}:`), "yeni kayıt KMS anahtarıyla yazılır");
  ok(keyringInfo().keys.find((k) => k.kid === keyId(yerelAnahtar))?.current === false, "yerel anahtar yalnız okuma içindir");

  // İlk anahtar: sarmalanmış kayıt henüz yokken de sarmalanabilmeli.
  const baglanti = { KMS_PROVIDER: "local", KMS_LOCAL_KEK: "test-kek-secret-at-least-16-chars", KMS_KEY_ID: "kek-1" };
  ok(!canWrap({}) && !canWrap({ ...baglanti, KMS_LOCAL_KEK: "" }) && !canWrap({ ...baglanti, KMS_KEY_ID: "" }), "eksik bağlantıyla sarmalama önerilmez");
  ok(canWrap(baglanti) && kmsStatus(baglanti).canWrap && !kmsStatus(baglanti).configured, "bağlantı tanımlıysa ilk anahtar üretilebilir");

  // ── 4c. KMS yanıt vermezse yerel anahtara düşülmez ──
  const once = { ...process.env };
  Object.assign(process.env, { ...env, KMS_LOCAL_KEK: "baska-bir-sir-1234567890", DATA_ENCRYPTION_KEY: yerelAnahtar.toString("base64") });
  resetKeyring();
  ok(!(await initKeyringFromKms()).ok, "KMS çözemedi");
  assert.throws(() => encryptText("kayıt"), KeyringUnavailableError, "halka yokken yazılmaz (yerel anahtarla da)");
  ok(decryptText(eskiKayit) === "[çözülemedi]" && keyringProblem() !== null && keySource() === "kms", "okuma da kapalıdır, neden bildirilir");
  await assert.rejects(() => ensureKeyring(), /KMS'ten alınamadı/, "betikler halka kurulamadan sürmez");
  process.env.KMS_LOCAL_KEK = env.KMS_LOCAL_KEK;
  await ensureKeyring();
  ok(keyringProblem() === null && getKeyring().current === keyId(dek2), "KMS dönünce halka kurulur");

  // Next.js açılış kancasını ve API uçlarını ayrı paketler: ikinci modül kopyası aynı halkayı görmeli.
  const yol = require.resolve("../src/lib/server/crypto");
  delete require.cache[yol];
  const kopya = require("../src/lib/server/crypto") as typeof import("../src/lib/server/crypto");
  ok(kopya.getKeyring !== getKeyring && kopya.getKeyring().current === keyId(dek2), "halka modül kopyaları arasında ortaktır");
  for (const k of Object.keys(process.env)) if (!(k in once)) delete process.env[k];
  Object.assign(process.env, once);
  resetKeyring();

  // ── 5. Yeni DEK üret + sarmala ──
  const existing = line2;
  const gen = await wrapNewDek({ provider: local, keyId: "kek-1", existing, dek: randomBytes(32), now: "2026-12-03T09:00:00.000Z" });
  ok(/^[0-9a-f]{8}$/.test(gen.record.kid) && gen.record.kid !== keyId(dek), "yeni kayıt kimliği hesaplanır ve eskisinden farklı");
  ok(gen.fullConfig === `${existing},${gen.packed}`, "yeni satır mevcut yapılandırmanın sonuna eklenir");
  const genParsed = parseWrappedKeyring(gen.fullConfig);
  ok(genParsed.length === 2 && genParsed[1].kid === gen.record.kid, "yeni kayıt çözülebilir halka üretir");
  ok(wrappedConfigFor(gen.record.kid, { DATA_ENCRYPTION_KEYS_WRAPPED: gen.fullConfig }) === gen.packed, "eski anahtar çıkarılırken yalnız aktif kayıt kalır");
  ok((await local.unwrap(genParsed[1].wrapped, "kek-1")).length === 32, "yeni DEK KMS ile sarmalanmış (açık verilmez)");
  await assert.rejects(() => wrapNewDek({ provider: local, keyId: "kek-1", dek: Buffer.alloc(8) }), /32 bayt/, "kısa DEK sarmalanmaz");

  // Paketlenmiş metin deterministik değil (her sarmalama farklı nonce/IV).
  const a = await local.wrap(dek, "kek-1");
  const b = await local.wrap(dek, "kek-1");
  ok(a !== b, "aynı DEK iki kez sarmalandığında farklı metin üretir (IV rastgele)");

  // İmza anahtarı yardımcı doğrulaması (regresyon: HMAC hex biçimi)
  ok(createHash("sha256").update("x").digest("hex").length === 64, "sha256 hex uzunluğu 64");

  console.log(`\n${pass} PASS · ${fail} FAIL`);
  assert.equal(fail, 0, `${fail} test başarısız`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
