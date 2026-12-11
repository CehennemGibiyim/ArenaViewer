/**
 * Dış servis adaptörleri (kurumsal hat) — saf çekirdek.
 *
 * NES (nitelikli imza), OIDC/SAML kimlik sağlayıcısı, SMTP/SMS ağ geçidi ve
 * DICOM C-STORE köprüsü gibi **kurum dışı bağımlılıklar** bu sürümde gerçek
 * sağlayıcıya bağlı değildir. Bu modül her biri için tek bir sözleşme tanımlar:
 *
 *  - **Sahte servis (mock):** ortam değişkeni hiç tanımlı değilse kullanılır;
 *    ağa çıkmaz, deterministik kimlik/ Makbuz üretir, gerçek işlem YAPMAZ ve
 *    bunu makbuzda açıkça yazar.
 *  - **Gerçek servis (live):** gereken tüm ortam değişkenleri tanımlıysa.
 *  - **Yapılandırılmamış (disabled):** değişkenlerin bir kısmı tanımlıysa.
 *    Bu durumda **sahte servise düşülmez** (fail-closed): yarım yapılandırma
 *    sessizce demo davranışına kaymaz, yöneticiye eksik değişkenler gösterilir.
 *
 * Sırlar: yalnızca değişken **adları** raporlanır; değerler hiçbir zaman
 * yanıta, günlüğe veya denetim ayrıntısına yazılmaz.
 */

export type ProviderKind = "signature" | "identity" | "messaging" | "cstore";
export type ProviderMode = "mock" | "live" | "disabled";
export type EnvLike = Record<string, string | undefined>;

export interface ProviderSpec {
  kind: ProviderKind;
  label: string;
  /** Kurumdaki karşılığı. */
  purpose: string;
  /** Gerçek servis için gereken tüm ortam değişkenleri. */
  required: readonly string[];
  /** Sahte servisin NE YAPMADIĞI — arayüzde aynen gösterilir. */
  mockLimit: string;
}

export const PROVIDER_SPECS: readonly ProviderSpec[] = [
  {
    kind: "signature",
    label: "NES — nitelikli elektronik imza",
    purpose: "Rapor onayını akreditasyonlu sağlayıcı ile imzalar (5070 sayılı Kanun kapsamı).",
    required: ["NES_GATEWAY_URL", "NES_API_KEY"],
    mockLimit: "Sahte servis nitelikli imza ÜRETMEZ; makbuz «mock» olarak işaretlenir ve yasal imza sayılmaz.",
  },
  {
    kind: "identity",
    label: "Kimlik sağlayıcısı — OIDC / SAML",
    purpose: "Kurumsal tek oturum açma (SSO) ve MFA politikasını devralır.",
    required: ["OIDC_ISSUER", "OIDC_CLIENT_ID", "OIDC_CLIENT_SECRET"],
    mockLimit: "Sahte sağlayıcı gerçek bilet (token) vermez; yetkilendirme adresi yalnız akışı gösterir.",
  },
  {
    kind: "messaging",
    label: "SMTP / SMS ağ geçidi",
    purpose: "Kritik bulgu ve kapanış döngüsü bildirimlerini e-posta/SMS kanalına iletir.",
    required: ["MESSAGING_GATEWAY_URL"],
    mockLimit: "Sahte ağ geçidi mesajı GÖNDERMEZ; alıcı maskelenmiş bir makbuz döner.",
  },
  {
    kind: "cstore",
    label: "DICOM C-STORE köprüsü",
    purpose: "SR/SEG/RTSTRUCT nesnelerini DIMSE C-STORE ile PACS'e gönderir (dcm4che köprüsü).",
    required: ["CSTORE_BRIDGE_URL"],
    mockLimit: "Sahte köprü PACS'e HİÇBİR nesne göndermez; yalnız sözleşme doğrulanır.",
  },
];

/** Ortamdan okunan, entegrasyonla ilgili olabilecek önek listesi (sızıntı denetimi için). */
export const INTEGRATION_ENV_PREFIXES = ["NES_", "OIDC_", "SAML_", "MESSAGING_", "SMTP_", "SMS_", "CSTORE_"] as const;

export function specOf(kind: ProviderKind): ProviderSpec {
  const s = PROVIDER_SPECS.find((p) => p.kind === kind);
  if (!s) throw new Error(`Bilinmeyen sağlayıcı: ${kind}`);
  return s;
}

export function isProviderKind(v: unknown): v is ProviderKind {
  return typeof v === "string" && PROVIDER_SPECS.some((p) => p.kind === v);
}

const envValue = (env: EnvLike, name: string): string => (env[name] ?? "").trim();

export interface ProviderStatus {
  kind: ProviderKind;
  label: string;
  purpose: string;
  mode: ProviderMode;
  /** Gereken ortam değişkeni ADLARI (değer yok). */
  required: string[];
  present: string[];
  missing: string[];
  /** Kullanıcıya gösterilecek gerekçe (Türkçe, sır içermez). */
  reason: string;
  mockLimit: string;
}

/**
 * Tek sağlayıcının durumu. Kurallar:
 *  - hiç değişken yok → mock,
 *  - hepsi var → live,
 *  - bir kısmı var → disabled (fail-closed).
 */
export function providerStatus(kind: ProviderKind, env: EnvLike = process.env): ProviderStatus {
  const spec = specOf(kind);
  const present = spec.required.filter((n) => envValue(env, n) !== "");
  const missing = spec.required.filter((n) => envValue(env, n) === "");
  let mode: ProviderMode;
  let reason: string;
  if (present.length === 0) {
    mode = "mock";
    reason = "Gerçek servis yapılandırılmadı; demo için sahte servis kullanılıyor.";
  } else if (missing.length === 0) {
    mode = "live";
    reason = "Tüm ortam değişkenleri tanımlı; gerçek servis kullanılacak.";
  } else {
    mode = "disabled";
    reason = `Yarım yapılandırma: ${missing.join(", ")} eksik. Gerçek servise bağlanılmaz ve sahte servise düşülmez.`;
  }
  return {
    kind, label: spec.label, purpose: spec.purpose, mode,
    required: [...spec.required], present, missing, reason, mockLimit: spec.mockLimit,
  };
}

export function providerStatuses(env: EnvLike = process.env): ProviderStatus[] {
  return PROVIDER_SPECS.map((s) => providerStatus(s.kind, env));
}

export function summarizeModes(statuses: readonly ProviderStatus[]): { mock: number; live: number; disabled: number } {
  return statuses.reduce(
    (acc, s) => ({ ...acc, [s.mode]: acc[s.mode] + 1 }),
    { mock: 0, live: 0, disabled: 0 },
  );
}

/** Yanıtın/denetim kaydının sır sızdırmadığını doğrulamak için testlerde kullanılır. */
export function containsSecretValues(payload: unknown, env: EnvLike): string[] {
  const text = JSON.stringify(payload ?? "");
  return INTEGRATION_ENV_PREFIXES.flatMap((prefix) =>
    Object.keys(env)
      .filter((k) => k.startsWith(prefix) && envValue(env, k).length >= 4)
      .filter((k) => text.includes(envValue(env, k))),
  );
}

// ───────────────────────── sahte servisler ─────────────────────────

/** Sağlayıcının döndürdüğü ham imza delili (doğrulama `esisignReceipt` içinde). */
export interface SignatureReceiptEvidence {
  reference?: string;
  /** Kompakt JWS (header.payload.signature). */
  receipt?: string;
  /** PEM sertifika zinciri (yaprak → kök). */
  certificates?: string[];
  /** Sağlayıcıdan gelen iptal bilgisi (varsa). */
  revocation?: { status?: string; checkedAt?: string; source?: string };
  /** Zaman damgası delili (saklanır; sunucuda doğrulanmaz). */
  timestamp?: { time?: string; token?: string };
}

export interface ProviderReceipt {
  ok: boolean;
  mode: ProviderMode;
  /** Makbuz kimliği (denetim kaydına yazılır; sır içermez). */
  reference: string;
  /** Kullanıcıya gösterilecek kısa açıklama. */
  detail: string;
  /** Yalnız imza sağlayıcısında: doğrulanabilir delil (yoksa nitelikli imza sayılmaz). */
  evidence?: SignatureReceiptEvidence;
}

const sha8 = (s: string): string => {
  // Node dışı bağlamda da çalışsın diye basit deterministik özet (güvenlik iddiası yok).
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
};

export interface SignatureRequest {
  /** Rapor içeriğinin SHA-256 özeti (64 hex). */
  contentHash: string;
  signerName: string;
  method?: string;
}

/** Sahte NES: nitelikli imza üretmez, yalnız sözleşmeyi doğrular ve makbuz döner. */
export function mockSignature(req: SignatureRequest): ProviderReceipt {
  const hash = String(req.contentHash ?? "").trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(hash)) {
    return { ok: false, mode: "mock", reference: "", detail: "İçerik özeti SHA-256 (64 hex) değil; imza isteği reddedildi." };
  }
  if (!String(req.signerName ?? "").trim()) {
    return { ok: false, mode: "mock", reference: "", detail: "İmza sahibi boş; istek reddedildi." };
  }
  return {
    ok: true, mode: "mock", reference: `MOCK-NES-${sha8(hash + req.signerName)}`,
    detail: "Sahte servis: nitelikli imza ÜRETİLMEDİ; yalnız sözleşme doğrulandı.",
  };
}

export interface IdentityRequest {
  /** Dönüş yolu — yalnızca uygulama içi göreli yol kabul edilir. */
  returnTo?: string;
  /** Testlerde deterministik davranış için; verilmezse dönüş yolu kullanılır. */
  seed?: string;
}

export interface IdentityReceipt {
  ok: boolean;
  mode: ProviderMode;
  authorizeUrl: string;
  state: string;
  detail: string;
}

/**
 * Açık yönlendirme koruması — **tek kaynak** `src/lib/returnPath.ts`.
 *
 * Eski elle yazılmış kontrol yalnız `//` ile başlamayı reddediyordu; `/\evil.example`
 * gibi tek eğik çizgiyle başlayıp tarayıcıda başka kökene çözümlenen yollar
 * geçiyordu (açık yönlendirme). Burada yalnız yeniden dışa aktarılır: sahte kimlik
 * adaptörü ile giriş akışları **aynı** kuralı kullanır.
 */
import { safeReturnPath } from "./returnPath";

export { safeReturnPath };

/** Sahte OIDC: gerçek bilet vermez; deterministik `state` ile akışı gösterir. */
export function mockIdentity(req: IdentityRequest = {}): IdentityReceipt {
  const returnTo = safeReturnPath(req.returnTo);
  if (returnTo === null) {
    return { ok: false, mode: "mock", authorizeUrl: "", state: "", detail: "Dönüş yolu göreli değil; açık yönlendirme engellendi." };
  }
  const seed = String(req.seed ?? returnTo);
  const state = sha8(`mock-oidc:${seed}`);
  return {
    ok: true, mode: "mock", state,
    authorizeUrl: `mock://oidc/authorize?state=${state}&redirect_uri=${encodeURIComponent(returnTo)}`,
    detail: "Sahte sağlayıcı: gerçek oturum bileti VERİLMEZ; yalnız akış ve `state` üretildi.",
  };
}

export type MessageChannel = "email" | "sms";
export const MESSAGE_CHANNELS: readonly MessageChannel[] = ["email", "sms"];
export const MAX_MESSAGE_CHARS = 1000;

export interface OutboundMessage {
  channel: MessageChannel;
  /** E-posta adresi veya E.164 benzeri telefon (boşluklar temizlenir). */
  to: string;
  subject?: string;
  text: string;
}

export function isMessageChannel(v: unknown): v is MessageChannel {
  return typeof v === "string" && (MESSAGE_CHANNELS as readonly string[]).includes(v);
}

/** Doğrulama: hata metni döner (geçerliyse `null`). */
export function validateMessage(m: OutboundMessage): string | null {
  if (!isMessageChannel(m.channel)) return "Kanal e-posta veya SMS olmalı.";
  const to = (m.to ?? "").trim();
  if (m.channel === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(to)) return "E-posta adresi geçersiz.";
  if (m.channel === "sms" && !/^\+?\d{10,15}$/.test(to.replace(/[\s()-]/g, ""))) return "Telefon numarası geçersiz (10–15 hane).";
  const text = (m.text ?? "").trim();
  if (!text) return "Mesaj metni boş.";
  if (text.length > MAX_MESSAGE_CHARS) return `Mesaj metni çok uzun (en fazla ${MAX_MESSAGE_CHARS} karakter).`;
  return null;
}

/** Alıcıyı maskeler: `ayse@ornek.com` → `a***@ornek.com`, `+905321112233` → `+90***233`. */
export function maskDestination(m: { channel: MessageChannel; to: string }): string {
  const to = (m.to ?? "").trim();
  if (m.channel === "email") {
    const [local, domain] = to.split("@");
    if (!local || !domain) return "***";
    return `${local.slice(0, 1)}***@${domain}`;
  }
  const digits = to.replace(/[\s()-]/g, "");
  return digits.length <= 5 ? "***" : `${digits.slice(0, 3)}***${digits.slice(-3)}`;
}

/** Sahte ağ geçidi: mesaj GÖNDERMEZ; alıcı maskeli makbuz döner. */
export function mockMessage(m: OutboundMessage): ProviderReceipt & { maskedTo?: string } {
  const err = validateMessage(m);
  if (err) return { ok: false, mode: "mock", reference: "", detail: err };
  const maskedTo = maskDestination(m);
  return {
    ok: true, mode: "mock", maskedTo,
    reference: `MOCK-${m.channel.toUpperCase()}-${sha8(`${m.channel}:${m.to}:${m.text}`)}`,
    detail: `Sahte ağ geçidi: mesaj GÖNDERİLMEDİ (alıcı ${maskedTo}).`,
  };
}

export interface CstoreRequest {
  sopClassUid: string;
  sopInstanceUid: string;
  /** Gönderilecek baytların SHA-256 özeti (64 hex) — içerik kanıtı. */
  sha256?: string;
}

const UID_RE = /^\d+(\.\d+)+$/;

/** Sahte C-STORE köprüsü: PACS'e nesne göndermez; UID/özet sözleşmesini doğrular. */
export function mockCstore(req: CstoreRequest): ProviderReceipt {
  const cls = String(req.sopClassUid ?? "").trim();
  const inst = String(req.sopInstanceUid ?? "").trim();
  if (!UID_RE.test(cls) || !UID_RE.test(inst)) {
    return { ok: false, mode: "mock", reference: "", detail: "SOP Class/Instance UID noktalı sayı biçiminde değil." };
  }
  const digest = String(req.sha256 ?? "").trim().toLowerCase();
  if (digest && !/^[a-f0-9]{64}$/.test(digest)) {
    return { ok: false, mode: "mock", reference: "", detail: "İçerik özeti SHA-256 (64 hex) değil." };
  }
  return {
    ok: true, mode: "mock", reference: `MOCK-CSTORE-${sha8(inst)}`,
    detail: "Sahte köprü: PACS'e nesne GÖNDERİLMEDİ; yalnız sözleşme doğrulandı.",
  };
}

// ───────────────────────── sınama (probe) ─────────────────────────

export const PROBE_AUDIT_ACTION = "integration.probe";
export const DISPATCH_AUDIT_ACTION = "integration.dispatch";

/** Her sağlayıcı için sınama yükü (gerçek servise gönderilecek gövde). */
export function probeSample(kind: ProviderKind): Record<string, unknown> {
  switch (kind) {
    case "signature":
      return { contentHash: "0".repeat(64), signerName: "ATIKVIEWER sınama", method: "nes-nitelikli" };
    case "identity":
      return { returnTo: "/", seed: "probe" };
    case "messaging":
      return { channel: "email", to: "probe@example.invalid", subject: "ATIKVIEWER sınama", text: "Entegrasyon sınaması; hasta verisi yok." };
    case "cstore":
      return { sopClassUid: "1.2.840.10008.5.1.4.1.1.88.33", sopInstanceUid: "1.2.826.0.1.3680043.10.999.1", sha256: "0".repeat(64) };
  }
}

/** Sahte servisle uçtan uca sınama (ağ yok, deterministik). */
export function probeMock(kind: ProviderKind): ProviderReceipt {
  switch (kind) {
    case "signature":
      return mockSignature(probeSample("signature") as unknown as SignatureRequest);
    case "identity": {
      const r = mockIdentity(probeSample("identity") as unknown as IdentityRequest);
      return { ok: r.ok, mode: "mock", reference: `MOCK-OIDC-${r.state}`, detail: r.detail };
    }
    case "messaging":
      return mockMessage(probeSample("messaging") as unknown as OutboundMessage);
    case "cstore":
      return mockCstore(probeSample("cstore") as unknown as CstoreRequest);
  }
}
