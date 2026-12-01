/**
 * Dış servis adaptörlerinin sunucu tarafı (kurumsal hat).
 *
 * Saf çekirdek `@/lib/integrationAdapters` durumu ve sahte servisleri tanımlar;
 * bu dosya **gerçek servis** çağrılarını tek noktada toplar. Böylece kurum
 * gerçek NES/OIDC/SMTP/C-STORE servisini bağladığında uygulama kodunda tek
 * değişiklik ortam değişkenleridir.
 *
 * Kurallar:
 *  - `disabled` (yarım yapılandırma) durumunda **ağa çıkılmaz** ve sahte servise
 *    düşülmez; çağrı açık hatayla döner (fail-closed).
 *  - Tüm ağ çağrıları 5 sn ile sınırlıdır ve **istisna fırlatmaz**.
 *  - Günlük/denetim/yanıt metinlerine yalnız hedefin **host**'u yazılır; yol,
 *    sorgu ve sırlar yazılmaz.
 */
import {
  mockCstore, mockIdentity, mockMessage, mockSignature, probeMock, probeSample, providerStatus, providerStatuses,
  summarizeModes, specOf,
  type CstoreRequest, type EnvLike, type IdentityRequest, type IdentityReceipt, type OutboundMessage,
  type ProviderKind, type ProviderReceipt, type ProviderStatus, type ProviderMode, type SignatureRequest,
} from "@/lib/integrationAdapters";

export interface ProviderSnapshot {
  providers: ProviderStatus[];
  summary: { mock: number; live: number; disabled: number };
}

/** Yönetici arayüzü/API için durum listesi (değer değil, yalnız ad ve mod). */
export function providerSnapshot(env: EnvLike = process.env): ProviderSnapshot {
  const providers = providerStatuses(env);
  return { providers, summary: summarizeModes(providers) };
}

/** Hedefin yalnız host'unu döndürür (yol/sorgu/kimlik bilgisi sızmaz). */
export function safeHost(raw: string): string {
  try {
    const u = new URL(raw);
    return `${u.protocol}//${u.host}`;
  } catch {
    return "geçersiz adres";
  }
}

const TIMEOUT_MS = 5000;

async function callJson(
  url: string,
  init: RequestInit,
  fetchImpl: typeof fetch,
): Promise<{ ok: boolean; status: number; body: unknown; error?: string }> {
  try {
    const r = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    const text = await r.text().catch(() => "");
    let body: unknown = null;
    if (text) {
      try { body = JSON.parse(text); } catch { body = text.slice(0, 300); }
    }
    return { ok: r.ok, status: r.status, body };
  } catch (e) {
    return { ok: false, status: 0, body: null, error: e instanceof Error ? e.message.slice(0, 200) : "ağ hatası" };
  }
}

export interface ProbeOutcome {
  kind: ProviderKind;
  mode: ProviderMode;
  ok: boolean;
  ms: number;
  reference: string;
  detail: string;
  /** Gerçek servis sınamasında yalnız host; sahte serviste "sahte servis". */
  target: string;
}

/** Sağlayıcıyı sınar; sonuç denetim kaydına yazılabilir (sır içermez). */
export async function probeProvider(
  kind: ProviderKind,
  env: EnvLike = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<ProbeOutcome> {
  const status = providerStatus(kind, env);
  const started = Date.now();
  if (status.mode === "disabled") {
    return { kind, mode: status.mode, ok: false, ms: 0, reference: "", detail: status.reason, target: "yapılandırma eksik" };
  }
  if (status.mode === "mock") {
    const r = probeMock(kind);
    return { kind, mode: "mock", ok: r.ok, ms: Date.now() - started, reference: r.reference, detail: r.detail, target: "sahte servis" };
  }

  const spec = specOf(kind);
  const base = (env[spec.required[0]] ?? "").trim().replace(/\/+$/, "");
  const host = safeHost(base);
  const sample = probeSample(kind);
  let res: { ok: boolean; status: number; body: unknown; error?: string };
  if (kind === "identity") {
    res = await callJson(`${base}/.well-known/openid-configuration`, { method: "GET", headers: { Accept: "application/json" } }, fetchImpl);
  } else if (kind === "signature") {
    res = await callJson(`${base}/probe`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${(env.NES_API_KEY ?? "").trim()}` },
      body: JSON.stringify(sample),
    }, fetchImpl);
  } else if (kind === "messaging") {
    res = await callJson(`${base}/probe`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ app: "atikviewer", event: "probe" }),
    }, fetchImpl);
  } else {
    res = await callJson(`${base}/health`, { method: "GET", headers: { Accept: "application/json" } }, fetchImpl);
  }

  if (!res.ok) {
    return {
      kind, mode: "live", ok: false, ms: Date.now() - started, reference: "", target: host,
      detail: res.error ? `Bağlantı hatası: ${res.error}` : `Servis ${res.status} döndü.`,
    };
  }
  // OIDC: keşif belgesi gerçekten kimlik sağlayıcısı mı?
  if (kind === "identity") {
    const b = (res.body ?? {}) as { issuer?: unknown; authorization_endpoint?: unknown };
    if (typeof b.issuer !== "string" || typeof b.authorization_endpoint !== "string") {
      return { kind, mode: "live", ok: false, ms: Date.now() - started, reference: "", target: host, detail: "Keşif belgesinde issuer/authorization_endpoint yok." };
    }
  }
  return {
    kind, mode: "live", ok: true, ms: Date.now() - started, reference: `LIVE-${kind.toUpperCase()}`,
    target: host, detail: "Gerçek servis yanıt verdi; sınama başarılı.",
  };
}

/** Gerçek servis varsa mesajı iletir; yoksa sahte ağ geçidi makbuzu döner. */
export async function dispatchMessage(
  msg: OutboundMessage,
  env: EnvLike = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<ProviderReceipt> {
  const status = providerStatus("messaging", env);
  if (status.mode === "disabled") return { ok: false, mode: "disabled", reference: "", detail: status.reason };
  if (status.mode === "mock") return mockMessage(msg);
  const base = (env.MESSAGING_GATEWAY_URL ?? "").trim().replace(/\/+$/, "");
  const res = await callJson(base, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(msg),
  }, fetchImpl);
  if (!res.ok) return { ok: false, mode: "live", reference: "", detail: res.error ? `Ağ geçidi hatası: ${res.error}` : `Ağ geçidi ${res.status} döndü.` };
  const ref = (res.body as { reference?: unknown } | null)?.reference;
  return { ok: true, mode: "live", reference: typeof ref === "string" ? ref : "LIVE-MESSAGING", detail: "Ağ geçidi mesajı kabul etti." };
}

/** NES imza isteği: sahte servis nitelikli imza üretmez (makbuzda yazar). */
export async function requestSignature(
  req: SignatureRequest,
  env: EnvLike = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<ProviderReceipt> {
  const status = providerStatus("signature", env);
  if (status.mode === "disabled") return { ok: false, mode: "disabled", reference: "", detail: status.reason };
  if (status.mode === "mock") return mockSignature(req);
  const base = (env.NES_GATEWAY_URL ?? "").trim().replace(/\/+$/, "");
  const res = await callJson(`${base}/sign`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${(env.NES_API_KEY ?? "").trim()}` },
    body: JSON.stringify(req),
  }, fetchImpl);
  if (!res.ok) return { ok: false, mode: "live", reference: "", detail: res.error ? `NES hatası: ${res.error}` : `NES ${res.status} döndü.` };
  const b = (res.body ?? {}) as Record<string, unknown>;
  const ref = typeof b.reference === "string" ? b.reference : "";
  // Sağlayıcı sözleşmesi: JWS makbuz + (varsa) sertifika zinciri, iptal bilgisi ve
  // zaman damgası. Bu alanlar yoksa nitelikli imza kaydı AÇILMAZ (çağıran doğrular).
  const rawReceipt = [b.receipt, b.jws, b.receiptJws, b.token].find((x): x is string => typeof x === "string" && !!x.trim());
  const certs = Array.isArray(b.certificates)
    ? b.certificates.filter((c): c is string => typeof c === "string")
    : Array.isArray(b.chain) ? b.chain.filter((c): c is string => typeof c === "string") : undefined;
  const rev = b.revocation && typeof b.revocation === "object" ? (b.revocation as { status?: unknown; checkedAt?: unknown; source?: unknown }) : null;
  const ts = b.timestamp && typeof b.timestamp === "object" ? (b.timestamp as { time?: unknown; token?: unknown }) : null;
  const evidence = rawReceipt
    ? {
        ...(ref ? { reference: ref } : {}),
        receipt: rawReceipt,
        ...(certs ? { certificates: certs } : {}),
        ...(rev ? { revocation: {
          status: typeof rev.status === "string" ? rev.status : "",
          checkedAt: typeof rev.checkedAt === "string" ? rev.checkedAt : "",
          source: typeof rev.source === "string" ? rev.source : "",
        } } : {}),
        ...(ts ? { timestamp: {
          time: typeof ts.time === "string" ? ts.time : "",
          token: typeof ts.token === "string" ? ts.token : "",
        } } : {}),
      }
    : undefined;
  return {
    ok: true, mode: "live", reference: ref || "LIVE-NES", detail: "Sağlayıcı imza makbuzu döndü.",
    ...(evidence ? { evidence } : {}),
  };
}

/** Kimlik akışı başlatır (gerçek sağlayıcıda keşif belgesi okunur). */
export async function beginIdentity(
  req: IdentityRequest,
  env: EnvLike = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<IdentityReceipt> {
  const status = providerStatus("identity", env);
  if (status.mode === "disabled") {
    return { ok: false, mode: "disabled", authorizeUrl: "", state: "", detail: status.reason };
  }
  if (status.mode === "mock") return mockIdentity(req);
  const issuer = (env.OIDC_ISSUER ?? "").trim().replace(/\/+$/, "");
  const res = await callJson(`${issuer}/.well-known/openid-configuration`, { method: "GET", headers: { Accept: "application/json" } }, fetchImpl);
  const b = (res.body ?? {}) as { authorization_endpoint?: unknown };
  if (!res.ok || typeof b.authorization_endpoint !== "string") {
    return { ok: false, mode: "live", authorizeUrl: "", state: "", detail: "Kimlik sağlayıcı keşif belgesi okunamadı." };
  }
  const state = `live-${Date.now().toString(36)}`;
  const url = new URL(b.authorization_endpoint);
  url.searchParams.set("client_id", (env.OIDC_CLIENT_ID ?? "").trim());
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", "openid profile email");
  url.searchParams.set("state", state);
  url.searchParams.set("redirect_uri", String(req.returnTo ?? "/"));
  return { ok: true, mode: "live", authorizeUrl: url.toString(), state, detail: "Kimlik sağlayıcı akışı hazır." };
}

/** C-STORE gönderimi: sahte köprü PACS'e nesne göndermez. */
export async function requestCstore(
  req: CstoreRequest,
  env: EnvLike = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<ProviderReceipt> {
  const status = providerStatus("cstore", env);
  if (status.mode === "disabled") return { ok: false, mode: "disabled", reference: "", detail: status.reason };
  if (status.mode === "mock") return mockCstore(req);
  const base = (env.CSTORE_BRIDGE_URL ?? "").trim().replace(/\/+$/, "");
  const res = await callJson(`${base}/store`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(req),
  }, fetchImpl);
  if (!res.ok) return { ok: false, mode: "live", reference: "", detail: res.error ? `Köprü hatası: ${res.error}` : `Köprü ${res.status} döndü.` };
  const ref = (res.body as { reference?: unknown } | null)?.reference;
  return { ok: true, mode: "live", reference: typeof ref === "string" ? ref : "LIVE-CSTORE", detail: "Köprü nesneyi kabul etti." };
}
