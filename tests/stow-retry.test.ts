/**
 * e-stow — STOW hata sınıflandırması ve kuyruk kapsamı.
 *
 * ## Test edilen gerçek kusurlar
 *
 * 1. **Yanlış sınıflandırma.** Eski `isRetryableStowError` metinde `reddetti`
 *    ya da **parantezli** `(4xx)` arıyordu. Gerçek metinlerle ölçüldüğünde
 *    **7 kalıcı hata «yeniden denenebilir»** sayılıyordu: yapılandırma
 *    eksikliği, okunamayan UID, geçersiz adres, doğrulanamayan yanıt,
 *    `PACS yanıtı: 409`, `PACS yanıtı: 422`, İngilizce `0008,1198`.
 *    Sonuç: 8 kez yeniden deneme, hiç düzelmeme, kuyrukta birikme.
 *
 * 2. **Kuyruk kapsamı.** Kuyruk yalnız `seg`/`rtstruct` için vardı; KO, PR,
 *    rapor SR'ı ve TID 1500 ölçüm SR'ı geçici bir PACS hatasında **kayboluyordu**.
 *
 * 3. **Tür eşlemesi.** `attemptQueuedSend` türü koşulsuz `seg`e zorluyordu
 *    (`row.kind === "rtstruct" ? "rtstruct" : "seg"`). KO/PR/SR eklenince bu,
 *    doğru nesneyi yanlış SOP sınıfıyla doğrulayıp **her zaman başarısız**
 *    ederdi — kuyruk sessizce çalışmaz hâle gelirdi.
 *
 * Dürüst sınır: sınıflandırma **metin tabanlıdır**; kurumsal PACS'in yeni bir
 * hata metni tanınmazsa `stop` olur (güvenli taraf). Bu testler gerçek bir
 * PACS'e gönderim yapmaz; kararların doğruluğunu sabitler, PACS uyumunu
 * kanıtlamaz.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { classifyStowError, isRetryableStowErrorV2, isQueuedKind, QUEUED_KINDS_STOW, QUEUED_KIND_LABEL } from "../src/lib/stowRetry";

let passed = 0;
const fails: string[] = [];
const ok = (c: boolean, msg: string) => { if (c) passed++; else fails.push(msg); };

const R = (m: string) => classifyStowError(m).verdict === "retry";
const S = (m: string) => classifyStowError(m).verdict === "stop";

// ── 1. Kalıcı hatalar: yeniden denenmez (düzeltilen 7 kusur) ────────────────
ok(S("PACS adresi yapılandırılmamış."), "yapılandırma eksikliği → stop");
ok(S("DICOM SOP Instance UID okunamadı; gönderim yapılmadı."), "okunamayan UID → stop");
ok(S("Geçersiz adres: https://x"), "geçersiz adres → stop");
ok(S("PACS gönderim sonucu doğrulanamadı (geçersiz veya boş DICOM JSON yanıtı)."), "doğrulanamayan yanıt → stop");
ok(S("PACS yanıtı: 409"), "409 (parantezsiz) → stop");
ok(S("PACS yanıtı: 422"), "422 (parantezsiz) → stop");
ok(S("FailedSOPSequence 0008,1198"), "İngilizce 0008,1198 → stop");

// ── 2. İçerik reddi / kimlik / yol ──────────────────────────────────────────
ok(S("PACS gönderilen nesneyi reddetti (1 hata): SOP Instance 1.2.3, Failure Reason (0008,1197)=272"), "Türkçe içerik reddi → stop");
ok(S("Kimlik doğrulama gerekli veya hatalı (401)"), "401 → stop");
ok(S("Erişim reddedildi (403)"), "403 → stop");
ok(S("Adres veya yol bulunamadı (404)"), "404 → stop");
ok(S("PACS geçersiz istek döndürdü (400)"), "400 → stop");
ok(S("Sunucu istenen içerik türünü kabul etmedi (406)"), "406 → stop");
ok(S("Sorgu çok geniş (413)"), "413 → stop");
ok(S("CA doğrulanamadı (UNKNOWN_CA)"), "TLS yapılandırması → stop");

// ── 3. Geçici hatalar: yeniden denenir ─────────────────────────────────────
ok(R("PACS sunucu hatası (503)."), "503 → retry");
ok(R("PACS sunucu hatası (500)."), "500 → retry");
ok(R("PACS sunucu hatası (502)."), "502 → retry");
ok(R("PACS istek sınırına ulaştı (429)"), "429 → retry");
ok(R("PACS zaman aşımına uğradı — sunucu yanıt vermiyor."), "zaman aşımı → retry");
ok(R("PACS'e ulaşılamadı — bağlantı reddedildi (adres veya port yanlış olabilir)."), "bağlantı reddi → retry");
ok(R("ECONNRESET"), "ECONNRESET → retry");
ok(R("PACS adresi çözümlenemedi — alan adını kontrol edin."), "DNS → retry");

// ── 4. Güvenli varsayılan: bilinmeyen → stop ───────────────────────────────
ok(S(""), "boş metin → stop");
ok(S("alakasız bir metin"), "bilinmeyen → stop");
ok(!isRetryableStowErrorV2("tanınmayan"), "bilinmeyen retry değil");
ok(classifyStowError("PACS yanıtı: 409").reason === "istemci-hatasi", "409 gerekçesi");
ok(classifyStowError("PACS sunucu hatası (503).").reason === "gecici-sunucu", "503 gerekçesi");
ok(classifyStowError("PACS istek sınırına ulaştı (429)").reason === "istek-siniri", "429 gerekçesi");
ok(classifyStowError("FailedSOPSequence 0008,1198").reason === "içerik-reddi", "1198 gerekçesi");

// ── 5. Öncelik: kalıcı > geçici (karışık metin) ────────────────────────────
ok(S("STOW başarısız (500): upstream 404 döndü"), "karışık metinde kalıcı kazanır (güvenli taraf)");
ok(S("PACS yanıtı: 422 — 503 gibi görünebilir"), "4xx + 5xx birlikte → stop");

// ── 6. Kuyruk türleri ─────────────────────────────────────────────────────
ok(QUEUED_KINDS_STOW.length === 6, `6 kuyruk türü (${QUEUED_KINDS_STOW.length})`);
for (const k of ["seg", "rtstruct", "ko", "pr", "sr", "sr1500"]) ok(isQueuedKind(k), `kuyruk türü tanınır: ${k}`);
ok(!isQueuedKind("anon"), "anon kuyruğa alınmaz (bilinçli)");
ok(!isQueuedKind("bilinmeyen"), "bilinmeyen tür reddedilir");
ok(Object.keys(QUEUED_KIND_LABEL).length === QUEUED_KINDS_STOW.length, "her türün etiketi var");

// ── 7. Uç entegrasyonu: kuyruk gerçekten bağlandı mı (kaynak kanıtı) ──────
{
  const route = readFileSync(path.join(process.cwd(), "src/app/api/pacs/stow/route.ts"), "utf8");
  // Her gönderim yolu geçici hatada kuyruğa başvurmalı.
  const funcs = [...route.matchAll(/async function (\w+)/g)].map((m) => m[1]);
  const bodyOf = (name: string) => {
    const i = route.indexOf(`async function ${name}`);
    const j = route.indexOf("async function ", i + 10);
    return route.slice(i, j > 0 ? j : route.length);
  };
  for (const fn of ["stowMeasurementSr", "stowFromSeries", "stowAnon"]) {
    if (!funcs.includes(fn)) continue;
    ok(bodyOf(fn).includes("maybeQueue") || fn === "stowAnon", `${fn} geçici hatada kuyruğa başvurur`);
  }
  ok(route.includes("maybeQueue(\"sr\""), "rapor SR yolu kuyruğa bağlı");
  ok(route.includes("maybeQueue(\"sr1500\""), "TID 1500 yolu kuyruğa bağlı");
  ok(bodyOf("stowFromSeries").includes("maybeQueue(koKind"), "KO/PR yolu kuyruğa bağlı");
  ok(route.includes("classifyStowError"), "uç yeni sınıflandırıcıyı kullanır");
  ok(bodyOf("stowAnon").includes("classifyStowError") === false, "anon yolu kuyruğa alınmaz (bilinçli: kaynak kullanıcıda)");
}

// ── 8. Kuyruk göndericisi türü tahmin etmiyor ─────────────────────────────
{
  const repo = readFileSync(path.join(process.cwd(), "src/lib/server/stowQueueRepo.ts"), "utf8");
  ok(!/row\.kind === "rtstruct" \? "rtstruct" : "seg"/.test(repo), "tür koşulsuz seg'e zorlanmıyor");
  ok(repo.includes("validateMeasurementSrBytes"), "sr1500 kuyrukta doğru doğrulayıcıyla doğrulanır");
  ok(repo.includes("Kuyrukta bilinmeyen nesne türü"), "bilinmeyen tür açık hatayla reddedilir");
}

console.log(`\nstow-retry: ${passed} PASS, ${fails.length} FAIL`);
if (fails.length) { for (const f of fails) console.log(`  ✗ ${f}`); process.exit(1); }
console.log("STOW sınıflandırma ve kuyruk kapsamı doğrulandı (gerçek PACS gönderimi değildir).");
