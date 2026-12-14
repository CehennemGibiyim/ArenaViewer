/**
 * e-stow — STOW-RS hata sınıflandırması (saf çekirdek).
 *
 * ## Neden bu modül var
 *
 * `isRetryableStowError` (`server/stowQueue.ts`) kuyruğa alınıp alınmayacağına
 * karar veriyordu; **gerçek hata metinleriyle ölçüldüğünde 7 kalıcı hata
 * «yeniden denenebilir» sayılıyordu**:
 *
 * | Gerçek metin | Eski karar | Doğru |
 * |---|---|---|
 * | `PACS adresi yapılandırılmamış.` | retry | **stop** (yapılandırma hatası; sonsuz döngü) |
 * | `DICOM SOP Instance UID okunamadı; gönderim yapılmadı.` | retry | **stop** (nesne bozuk; asla düzelmez) |
 * | `Geçersiz adres: …` | retry | **stop** |
 * | `PACS gönderim sonucu doğrulanamadı (…)` | retry | **stop** (yanıt beklenen biçimde değil) |
 * | `PACS yanıtı: 409` | retry | **stop** (çakışma) |
 * | `PACS yanıtı: 422` | retry | **stop** (işlenemez varlık) |
 * | `FailedSOPSequence 0008,1198` (İngilizce etiket) | retry | **stop** (içerik reddi) |
 *
 * Eski kural metnin içinde `reddetti` kelimesini ya da `(4xx)` biçiminde
 * **parantezli** kodu arıyordu. `friendlyStatus` ise `PACS yanıtı: 409` gibi
 * **parantezsiz** metin üretiyor; `0008,1198` reddi de DICOM JSON ayrıştırma
 * başarısız olduğunda **Türkçeleşmeden** çıkıyor. Sonuç: kalıcı hatalar 8 kez
 * yeniden deneniyor, asla düzelmiyor ve kuyrukta birikiyordu.
 *
 * ## Tasarım
 *
 * Sınıflandırma **açık ve pozitif** yapılır: yalnızca bilinen geçici koşullar
 * (`retry`) listelenir, geri kalan her şey `stop`tur. Bilinmeyen bir metni
 * «muhtemelen geçici» saymak, kalıcı bir hatayı sonsuz döngüye sokar;
 * bilinmeyeni durdurmak ise en fazla bir kez fazla denemekten vazgeçirir —
 * zararı asimetriktir.
 *
 * ## Dürüst sınır
 *
 * Bu sınıflandırma **metin tabanlıdır** (HTTP durum kodunun tipi taşınmıyor).
 * Kurumsal PACS'in ürettiği yeni bir hata metni burada tanınmazsa `stop`
 * olur — güvenli taraf, ama kullanıcı yeniden dener. Transport katmanına
 * (durum kodu/`Failure Reason` sayısal alanı) geçiş ayrı bir iştir ve bu
 * modülün kapsamı dışındadır.
 */

export type StowRetryVerdict = "retry" | "stop";

/** Sınıflandırma gerekçesi — kullanıcıya/denetime gösterilebilir. */
export type StowRetryReason =
  | "gecici-sunucu"      // 5xx
  | "istek-siniri"       // 429
  | "ag"                 // bağlantı/zaman aşımı/DNS
  | "gecici-tls"         // geçici olmayan TLS hataları ayrı ele alınır
  | "içerik-reddi"       // 0008,1198
  | "kimlik"             // 401/403
  | "yiyecek-yok"        // 404
  | "istemci-hatasi"     // diğer 4xx
  | "yapılandırma"       // adres eksik/geçersiz
  | "nesne-gecersiz"     // UID okunamadı vb.
  | "dogrulama"          // yanıt beklenen biçimde değil
  | "bilinmeyen";

export interface StowRetryDecision {
  verdict: StowRetryVerdict;
  reason: StowRetryReason;
}

/**
 * **Geçici** koşullar (yeniden denemeye değer):
 *  - 5xx sunucu hatası,
 *  - 429 istek sınırı,
 *  - ağ hatası: bağlantı reddi, DNS, zaman aşımı, bağlantı sıfırlama.
 *
 * Bilinçli olarak **değil**: 401/403 (yeniden denemek kimlik bilgisini
 * düzeltmez), 408 (istek zaten gitmemiş olabilir ama çoğu PACS 408'i
 * tekrar edilebilir saymaz — kullanıcı yeniden dener), TLS sertifika hataları
 * (kalıcı yapılandırma sorunu).
 */
const TRANSIENT = [
  /\b5\d\d\b/,                              // 500..599
  /\b429\b/,                                // istek sınırı
  /sunucu hatası \(5\d\d\)/i,               // friendlyStatus: "PACS sunucu hatası (503)"
  /istek sınırına ulaştı/i,                 // friendlyStatus 429 metni
  /zaman aşımı|timeout|ETIMEDOUT/i,
  /ECONNREFUSED|ECONNRESET|EPIPE|EAI_AGAIN|ENOTFOUND/i,
  /ulaşılamadı|bağlantı reddedildi|adresi çözümlenemedi/i,
] as const;

/** Kalıcı koşullar — `TRANSIENT` ile çakışırsa **stop** kazanır. */
const PERMANENT: { re: RegExp; reason: StowRetryReason }[] = [
  { re: /0008,1198|FailedSOPSequence/, reason: "içerik-reddi" },
  { re: /reddetti/i, reason: "içerik-reddi" },
  { re: /\b(401|403)\b|kimlik doğrulama|erişim reddedildi/i, reason: "kimlik" },
  { re: /\b404\b|bulunamadı/i, reason: "yiyecek-yok" },
  { re: /\b(400|405|406|409|413|415|422)\b/i, reason: "istemci-hatasi" },
  { re: /yapılandırılmamış|Geçersiz adres/i, reason: "yapılandırma" },
  { re: /UID okunamadı|gönderim yapılmadı/i, reason: "nesne-gecersiz" },
  { re: /doğrulanamadı/i, reason: "dogrulama" },
  { re: /sertifika|CA doğrulanamadı|SELF_SIGNED_CERT/i, reason: "yapılandırma" },
];

/**
 * STOW hatasını sınıflandırır.
 *
 * Sıra önemli: **önce kalıcı koşullar**. Böylece «503 aldık ama gövdede 404
 * de var» gibi karışık metinlerde güvenli taraf (stop) seçilir.
 */
export function classifyStowError(message: string | null | undefined): StowRetryDecision {
  const m = (message ?? "").trim();
  if (!m) return { verdict: "stop", reason: "bilinmeyen" };

  for (const p of PERMANENT) {
    if (p.re.test(m)) {
      // TLS/ağ hatası istisnası: "sertifika" geçse bile ECONNRESET ise geçici say.
      if (p.reason === "yapılandırma" && /sertifika/i.test(m) && !/CA doğrulanamadı|SELF_SIGNED_CERT/i.test(m)) {
        continue;
      }
      return { verdict: "stop", reason: p.reason };
    }
  }
  for (const re of TRANSIENT) {
    if (re.test(m)) return { verdict: "retry", reason: /429|istek sınırına/.test(m) ? "istek-siniri" : /zaman aşımı|timeout|ECONN|ulaşılamadı|çözümlenemedi/i.test(m) ? "ag" : "gecici-sunucu" };
  }
  // Bilinmeyen → durdur (güvenli taraf; sonsuz döngüden iyidir).
  return { verdict: "stop", reason: "bilinmeyen" };
}

/** Eski API ile uyum: yalnız «yeniden denenmeli mi?». */
export function isRetryableStowErrorV2(message: string): boolean {
  return classifyStowError(message).verdict === "retry";
}

export const STOW_REASON_LABEL: Record<StowRetryReason, string> = {
  "gecici-sunucu": "geçici sunucu hatası (5xx)",
  "istek-siniri": "istek sınırı (429)",
  "ag": "ağ hatası",
  "gecici-tls": "geçici TLS sorunu",
  "içerik-reddi": "PACS nesneyi reddetti (içerik)",
  "kimlik": "kimlik/yetki hatası",
  "yiyecek-yok": "adres/yol bulunamadı",
  "istemci-hatasi": "geçersiz istek (4xx)",
  "yapılandırma": "PACS yapılandırma hatası",
  "nesne-gecersiz": "nesne geçersiz",
  "dogrulama": "yanıt doğrulanamadı",
  "bilinmeyen": "bilinmeyen hata",
};

/* ── Kuyrukta türe göre doğrulama ────────────────────────────────────────────
 * Kuyruk yalnız seg/rtstruct'ı tanıyordu: `attemptQueuedSend` türü koşulsuz
 * `seg`e zorluyordu (`row.kind === "rtstruct" ? … : "seg"`). KO/PR/SR
 * eklendiğinde bu, doğru nesneyi yanlış SOP sınıfıyla doğrulayıp **her zaman
 * başarısız** eder — kuyruk sessizce çalışmaz hâle gelirdi. Aşağıdaki eşleme
 * türü doğru doğrulayıcıya yönlendirir ve testle sabitlenir.
 */

/** Kuyruğa alınabilen türler (stowQueue.QueuedKind ile aynı küme). */
export const QUEUED_KINDS_STOW = ["seg", "rtstruct", "ko", "pr", "sr", "sr1500"] as const;
export type StowQueuedKind = (typeof QUEUED_KINDS_STOW)[number];

export function isQueuedKind(v: string): v is StowQueuedKind {
  return (QUEUED_KINDS_STOW as readonly string[]).includes(v);
}

/** Türün insan-okur adı (kuyruk satırında ve hatada). */
export const QUEUED_KIND_LABEL: Record<StowQueuedKind, string> = {
  seg: "DICOM Segmentation (SEG)",
  rtstruct: "RT Structure Set (RTSTRUCT)",
  ko: "Key Object Selection (KO)",
  pr: "Presentation State (PR)",
  sr: "Rapor SR (Basic Text)",
  sr1500: "TID 1500 ölçüm SR (Comprehensive)",
};
