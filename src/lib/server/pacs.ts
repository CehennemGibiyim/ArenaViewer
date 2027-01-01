import http from "node:http";
import * as dicomParser from "dicom-parser";
import https from "node:https";
import { decryptText, isEncrypted } from "./crypto";
import { parseStowResponse } from "@/lib/stowResponse";
import { DEFAULT_PACS, EMPTY_TLS, isHttpUrl, isMtlsConfigured, trimRoot, type PacsConfig, type PacsTls } from "@/lib/pacsPresets";

/**
 * DICOMweb (QIDO-RS / WADO-RS) istemcisi — sunucu tarafı.
 *
 * Neden node:http/https ve global fetch değil:
 *  - kurum içi PACS'ler sıkça self-signed sertifika kullanır; bunun için istek başına
 *    `rejectUnauthorized` ayarı gerekir (fetch/undici bu seçeneği doğrudan sunmaz).
 *  - gecikme/ağ hatalarını kullanıcıya Türkçe ve ayırt edilebilir mesaja çevirmek istiyoruz.
 *
 * Kimlik ve adres bilgileri yönetim ekranından gelir (app_settings), ortam değişkeni
 * yalnızca geriye dönük uyumluluk için (`PACS_AUTH_HEADER`) gözetilir.
 */

export interface PacsStudy {
  studyUid: string;
  patientName: string;
  patientId: string;
  studyDate: string;
  modalities: string;
  description: string;
  instances: number;
}
export interface PacsInstance {
  seriesUid: string;
  sopUid: string;
  /** QIDO includefield=00200013 (InstanceNumber) — varsa kesit sıralaması için */
  instanceNumber?: number;
  /** ImagePositionPatient[2] (0020,0032); yoksa SliceLocation (0020,1041) */
  sliceLocation?: number;
  /** Slice Thickness (0018,0050) */
  sliceThickness?: number;
  /** Rows/Columns (0028,0010/0011) — iskelet dizi tahsisi için */
  rows?: number;
  cols?: number;
  /** Pixel Spacing[0] (0028,0030) — mm/px */
  pixelSpacing?: number;
  /**
   * Number of Frames (0028,0008) — `includefield` ile istenir.
   * >1 ise örnek **çok kareli**dir: iskelette tek kesit değil bu kadar kesit
   * kaplar (US cine, XA, PET). Alan gelmezse 1 varsayılır.
   */
  numberOfFrames?: number;
  /**
   * SOP Class UID (0008,0016) — `includefield` ile istenir. RDSR gibi **nesne
   * türüne göre** seçim yapan yollar (doz paneli) bunu kullanır; PACS alanı
   * döndürmezse boş kalır ve çağıran katman "bilinmiyor" davranışını seçer.
   */
  sopClassUid?: string;
  /**
   * Transfer Syntax UID (0002,0010) — `includefield` ile istenir (e-wado-frame).
   * Sıkıştırılmış çok kareli örneklerde kare düzeyinde codec çözümünün
   * planı için gerekir; gelmezse çağıran tam indirme yolunda kalır.
   */
  transferSyntaxUid?: string;
  /** SamplesPerPixel (0028,0002), BitsAllocated (0028,0100), BitsStored (0028,0101), PixelRepresentation (0028,0103) — kare planı için. */
  samplesPerPixel?: number;
  bitsAllocated?: number;
  bitsStored?: number;
  pixelRep?: number;
  /** PhotometricInterpretation (0028,0004) — renkli kare planının dönüşüm kararı için (RGB/YBR_FULL). */
  photometricInterpretation?: string;
}

type DJson = Record<string, { Value?: unknown[] } | undefined>;

export const isUid = (s: string) => /^[0-9]+(\.[0-9]+)*$/.test(s) && s.length <= 64;

function numVal(o: DJson, tag: string): number | undefined {
  const v = o[tag]?.Value?.[0];
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : undefined;
}
/** DS/IS dizisinin ilk sayısal ögesi (ör. PixelSpacing ["0.75","0.75"]). */
function dsFirst(o: DJson, tag: string): number | undefined {
  const v = o[tag]?.Value;
  if (!Array.isArray(v)) return undefined;
  const first = v[0];
  const n = typeof first === "number" ? first : typeof first === "string" ? Number(first) : NaN;
  return Number.isFinite(n) ? n : undefined;
}

/** ImagePositionPatient[2] (z) — Value dizisinin üçüncü ögesi. */
function ippZ(o: DJson): number | undefined {
  const v = o["00200032"]?.Value;
  if (!Array.isArray(v)) return undefined;
  const third = v[2];
  const n = typeof third === "number" ? third : typeof third === "string" ? Number(third) : NaN;
  return Number.isFinite(n) ? n : undefined;
}

/** QIDO instance yanıtını (ham JSON dizisi) alanları saklamadan ayrıştırır — saf işlev, test edilebilir. */
export function parseQidoInstances(arr: DJson[]): PacsInstance[] {
  const out: PacsInstance[] = [];
  for (const o of arr ?? []) {
    if (!o || typeof o !== "object") continue;
    const seriesUid = val(o, "0020000E");
    const sopUid = val(o, "00080018");
    if (!seriesUid || !sopUid) continue;
    out.push({
      seriesUid,
      sopUid,
      instanceNumber: numVal(o, "00200013"),
      sliceLocation: ippZ(o) ?? numVal(o, "00201041"),
      sliceThickness: numVal(o, "00180050"),
      rows: numVal(o, "00280010"),
      cols: numVal(o, "00280011"),
      pixelSpacing: dsFirst(o, "00280030"),
      numberOfFrames: numVal(o, "00280008"),
      sopClassUid: val(o, "00080016") || undefined,
      transferSyntaxUid: val(o, "00020010") || undefined,
      samplesPerPixel: numVal(o, "00280002"),
      bitsAllocated: numVal(o, "00280100"),
      bitsStored: numVal(o, "00280101"),
      pixelRep: numVal(o, "00280103"),
      photometricInterpretation: val(o, "00280004") || undefined,
    });
  }
  return out;
}

function val(o: DJson, tag: string): string {
  const v = o[tag]?.Value?.[0];
  if (v && typeof v === "object" && "Alphabetic" in v) return String((v as { Alphabetic: string }).Alphabetic);
  return v === undefined || v === null ? "" : String(v);
}

// ───────────── Yapılandırma ─────────────

const unseal = (s: string) => (s && isEncrypted(s) ? decryptText(s) : s);

/** Kayıtlı yapılandırmadaki şifreli alanları çözer (pacsConfig yükleyicisi çağırır). */
export function unsealPacsConfig(c: PacsConfig): PacsConfig {
  const out = { ...c, auth: { ...c.auth }, tls: { ...EMPTY_TLS, ...(c.tls ?? {}) } };
  out.auth.password = unseal(out.auth.password);
  out.auth.token = unseal(out.auth.token);
  out.auth.headerValue = unseal(out.auth.headerValue);
  out.tls.clientKeyPem = unseal(out.tls.clientKeyPem);
  out.qidoRoot = trimRoot(out.qidoRoot || "");
  out.wadoRoot = trimRoot(out.wadoRoot || "");
  return out;
}

/**
 * Yapılandırmanın geçerli sürümü: QIDO kökü zorunlu.
 * (Yükleme/DB erişimi ayrı dosyada: pacsConfig.ts — istemci testleri DB gerektirmez.)
 */
export function coercePacsConfig(raw: unknown): PacsConfig | null {
  if (!raw || typeof raw !== "object") return null;
  const c = { ...DEFAULT_PACS, ...(raw as Partial<PacsConfig>) };
  c.auth = { ...DEFAULT_PACS.auth, ...((raw as PacsConfig).auth ?? {}) };
  c.tls = { ...EMPTY_TLS, ...(((raw as PacsConfig).tls ?? {}) as Partial<PacsTls>) };
  const out = unsealPacsConfig(c as PacsConfig);
  if (!out.qidoRoot || !isHttpUrl(out.qidoRoot)) return null;
  if (out.wadoRoot && !isHttpUrl(out.wadoRoot)) out.wadoRoot = "";
  return out;
}

/** Yöneticiye gösterilecek sürüm: sır değerleri boşaltılır, varlıkları bayrakla bildirilir. */
export function publicPacsConfig(c: PacsConfig): PacsConfig & { hasPassword: boolean; hasToken: boolean; hasHeader: boolean; hasClientKey: boolean } {
  return {
    ...c,
    tls: { ...EMPTY_TLS, ...(c.tls ?? {}), clientKeyPem: "" },
    auth: { ...c.auth, password: "", token: "", headerValue: "" },
    hasPassword: !!c.auth.password,
    hasToken: !!c.auth.token,
    hasHeader: !!c.auth.headerValue,
    hasClientKey: !!c.tls?.clientKeyPem,
  };
}

/** mTLS/CA seçenekleri: yalnız https isteklerine eklenir (http.request bilinmeyen alanları yok sayar, yine de eklemiyoruz). */
function tlsOptions(cfg: PacsConfig): { ca?: string; cert?: string; key?: string } {
  const t = cfg.tls;
  if (!t) return {};
  const out: { ca?: string; cert?: string; key?: string } = {};
  if (t.caPem) out.ca = t.caPem;
  if (isMtlsConfigured(t)) { out.cert = t.clientCertPem; out.key = t.clientKeyPem; }
  return out;
}

function buildHeaders(cfg: PacsConfig, accept: string): Record<string, string> {
  const h: Record<string, string> = { Accept: accept, "Cache-Control": "no-cache" };
  const a = cfg.auth;
  if (a.type === "basic" && (a.username || a.password)) {
    h.Authorization = `Basic ${Buffer.from(`${a.username}:${a.password}`, "utf8").toString("base64")}`;
  } else if (a.type === "bearer" && a.token) {
    h.Authorization = `Bearer ${a.token}`;
  } else if (a.type === "header" && a.headerName && a.headerValue) {
    h[a.headerName] = a.headerValue;
  } else if (a.type === "none" && process.env.PACS_AUTH_HEADER) {
    // Geriye dönük uyumluluk: ortam değişkeni hâlâ desteklenir.
    h.Authorization = process.env.PACS_AUTH_HEADER;
  }
  return h;
}

// ───────────── HTTP katmanı ─────────────

interface RawResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

/** Ağ/sertifika hatalarını Türkçe ve ayırt edilebilir mesaja çevirir. */
function netError(e: unknown): Error {
  const err = e as NodeJS.ErrnoException & { code?: string };
  const code = err.code ?? "";
  if (code === "ECONNREFUSED") return new Error("PACS'e ulaşılamadı — bağlantı reddedildi (adres veya port yanlış olabilir).");
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return new Error("PACS adresi çözümlenemedi — alan adını kontrol edin.");
  if (code === "ETIMEDOUT" || err.message === "timeout") return new Error("PACS zaman aşımına uğradı — sunucu yanıt vermiyor.");
  if (["UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "UNABLE_TO_GET_CRL_ISSUER_CERT", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "CERT_CHAIN_TOO_LONG", "UNKNOWN_CA"].includes(code)) {
    return new Error(`CA doğrulanamadı (${code}) — kurumsal CA PEM'ini PACS ayarlarındaki "CA (PEM)" alanına yapıştırın.`);
  }
  if (["SELF_SIGNED_CERT_IN_CHAIN", "DEPTH_ZERO_SELF_SIGNED_CERT", "ERR_TLS_CERT_ALTNAME_INVALID", "CERT_HAS_EXPIRED"].includes(code)) {
    return new Error(`Sertifika hatası (${code}) — kurum içi sunucu self-signed sertifika kullanıyorsa ayarlardan "self-signed sertifikaya izin ver" seçeneğini açın.`);
  }
  if (code.startsWith("ERR_SSL") || code.startsWith("ERR_TLS") || code === "EPROTO") {
    return new Error(`TLS el sıkışması başarısız (${code}) — sunucu mTLS istiyorsa "CA (PEM)" + istemci sertifikası/anahtarını, self-signed ise ilgili seçeneği girin.`);
  }
  return new Error(`PACS bağlantı hatası: ${err.message}${code ? ` (${code})` : ""}`);
}

function requestBuffer(urlStr: string, cfg: PacsConfig, accept: string, timeoutMs: number, method = "GET"): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    let u: URL;
    try {
      u = new URL(urlStr);
    } catch {
      reject(new Error(`Geçersiz adres: ${urlStr}`));
      return;
    }
    const mod = u.protocol === "https:" ? https : http;
    const req = mod.request(
      u,
      {
        method,
        headers: buildHeaders(cfg, accept),
        // Kurum içi PACS'lerde yaygın self-signed sertifika (yalnızca sunucu tarafında).
        rejectUnauthorized: !cfg.allowSelfSigned,
        ...(u.protocol === "https:" ? tlsOptions(cfg) : {}),
        timeout: timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
        res.on("error", (e) => reject(netError(e)));
      },
    );
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", (e) => reject(netError(e)));
    req.end();
  });
}

/**
 * HTTP durumunu taşıyan PACS hatası.
 *
 * Neden gerekli: kare getirmede 404/405/406/501 "uç nokta yok" anlamına gelir ve
 * güvenli geri dönüş denemesini hak eder; 401/403/5xx ise **edemez** (yanlış tanı).
 * Durum kodu yalnız mesaj metninden ayrıştırılarak değil, tiple taşınır.
 */
export class PacsHttpError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "PacsHttpError";
  }
}

/** HTTP durumunu ayırt edilebilir Türkçe mesaja çevirir. */
export function friendlyStatus(status: number): string {
  if (status === 400) return "PACS geçersiz istek döndürdü (400) — sorgu parametrelerini kontrol edin.";
  if (status === 401) return "Kimlik doğrulama gerekli veya hatalı (401) — kullanıcı adı/parola ya da token'ı kontrol edin.";
  if (status === 403) return "Erişim reddedildi (403) — hesabın bu kayda yetkisi yok.";
  if (status === 404) return "Adres veya yol bulunamadı (404) — taban URL'yi kontrol edin (ör. /dicom-web, /dcm4chee-arc/aets/AET/rs).";
  if (status === 405) return "İstek yöntemi desteklenmiyor (405).";
  if (status === 406) return "Sunucu istenen içerik türünü kabul etmedi (406) — includefield/Accept ayarını deneyin.";
  if (status === 413) return "Sorgu çok geniş (413) — arama terimini daraltın.";
  if (status === 429) return "PACS istek sınırına ulaştı (429) — biraz bekleyip tekrar deneyin.";
  if (status >= 500) return `PACS sunucu hatası (${status}).`;
  return `PACS yanıtı: ${status}`;
}

async function getJson(url: string, cfg: PacsConfig, timeoutMs: number): Promise<DJson[]> {
  const res = await requestBuffer(url, cfg, "application/dicom+json", timeoutMs);
  if (res.status === 204) return [];
  if (!res.status || res.status >= 400) throw new Error(friendlyStatus(res.status));
  const text = res.body.toString("utf8").trim();
  if (!text) return [];
  if (!text.startsWith("[") && !text.startsWith("{")) {
    throw new Error("PACS beklenmeyen yanıt verdi (JSON değil) — adresin DICOMweb uç noktası olduğundan emin olun.");
  }
  try {
    const parsed = JSON.parse(text) as unknown;
    return Array.isArray(parsed) ? (parsed as DJson[]) : [];
  } catch {
    throw new Error("PACS yanıtı ayrıştırılamadı (geçersiz JSON).");
  }
}

// ───────────── QIDO-RS ─────────────

export async function qidoStudies(cfg: PacsConfig, q: string): Promise<PacsStudy[]> {
  const params = new URLSearchParams({ limit: String(Math.max(1, Math.min(1000, cfg.limit || 50))) });
  if (q) params.set(/^[0-9A-Za-z_-]{4,}$/.test(q) && /\d/.test(q) ? "PatientID" : "PatientName", `*${q}*`);
  if (cfg.includefield) for (const f of ["00080061", "00081030", "00201208"]) params.append("includefield", f);
  const arr = await getJson(`${cfg.qidoRoot}/studies?${params}`, cfg, 20000);
  return arr.map((o) => ({
    studyUid: val(o, "0020000D"),
    patientName: val(o, "00100010").replace(/\^/g, " "),
    patientId: val(o, "00100020"),
    studyDate: val(o, "00080020"),
    modalities: (o["00080061"]?.Value ?? []).join("/"),
    description: val(o, "00081030"),
    instances: Number(val(o, "00201208")) || 0,
  }));
}

/**
 * Çalışmanın instance listesi.
 *
 * `opts.sopClassUid` verilirse DICOMweb'e `SOPClassUID` **filtresi** de gider;
 * ancak bazı PACS'ler bu filtreyi yok sayar (veya desteklemez), bu yüzden
 * çağıran katman sonucu **yine de yerelde** süzmek zorundadır. Bu yüzden
 * `sopClassUid` alanı her durumda `includefield` ile istenir.
 */
export async function qidoInstances(
  cfg: PacsConfig,
  studyUid: string,
  opts: { sopClassUid?: string } = {}
): Promise<PacsInstance[]> {
  const params = new URLSearchParams({ limit: "5000" });
  if (opts.sopClassUid) params.set("SOPClassUID", opts.sopClassUid);
  if (cfg.includefield) {
    // includefield yoksa (strict PACS) eski iki alanla yetinilir; iskelet tahsisi için
    // rows/cols gerekir — eksikse istemci metadata yoluna düşer.
    for (const f of ["0020000E", "00080018", "00080016", "00200013", "00200032", "00201041", "00180050", "00280010", "00280011", "00280030", "00280008", "00020010", "00280002", "00280100", "00280101", "00280103", "00280004"]) {
      params.append("includefield", f);
    }
  }
  const arr = await getJson(`${cfg.qidoRoot}/studies/${studyUid}/instances?${params}`, cfg, 30000);
  return parseQidoInstances(arr as DJson[]);
}

// ───────────── STOW-RS (gönderme) ─────────────

export interface StowResult {
  ok: boolean;
  /** PACS'in belirttiği reddedilen SOP Instance UID'leri */
  failed: string[];
  /** Başarıyla kaydedilen nesne sayısı */
  stored: number;
  message: string;
}

function boundary() {
  return `ATIK-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * DICOM nesnesini PACS'e STOW-RS ile gönderir (`POST {wado|qido}/studies`).
 * Gövde multipart/related; type="application/dicom". Yanıt application/dicom+json
 * ise Referenced/FailedSOPSequence ayrıştırılır.
 */
export async function stowInstance(cfg: PacsConfig, bytes: Uint8Array, timeoutMs = 60000): Promise<StowResult> {
  const root = cfg.wadoRoot || cfg.qidoRoot;
  if (!root) throw new Error("PACS adresi yapılandırılmamış.");
  let sopUid = "";
  try { sopUid = dicomParser.parseDicom(bytes, { untilTag: "x00080018" }).string("x00080018") ?? ""; } catch { /* geçersiz içerik reddedilir */ }
  if (!isUid(sopUid)) throw new Error("DICOM SOP Instance UID okunamadı; gönderim yapılmadı.");
  const urlStr = `${trimRoot(root)}/studies`;
  const bnd = boundary();
  const head = Buffer.from(`--${bnd}\r\nContent-Type: application/dicom\r\nContent-Length: ${bytes.length}\r\n\r\n`, "ascii");
  const tail = Buffer.from(`\r\n--${bnd}--\r\n`, "ascii");
  const body = Buffer.concat([head, Buffer.from(bytes), tail]);
  const headers = buildHeaders(cfg, "application/dicom+json; charset=utf-8");
  headers["Content-Type"] = `multipart/related; type="application/dicom"; boundary=${bnd}`;
  headers["Content-Length"] = String(body.length);

  const res = await new Promise<RawResponse>((resolve, reject) => {
    let u: URL;
    try { u = new URL(urlStr); } catch { reject(new Error(`Geçersiz adres: ${urlStr}`)); return; }
    const mod = u.protocol === "https:" ? https : http;
    const req = mod.request(u, {
      method: "POST",
      headers,
      rejectUnauthorized: !cfg.allowSelfSigned,
      ...(u.protocol === "https:" ? tlsOptions(cfg) : {}),
      timeout: timeoutMs,
    }, (r) => {
      const chunks: Buffer[] = [];
      r.on("data", (c: Buffer) => chunks.push(c));
      r.on("end", () => resolve({ status: r.statusCode ?? 0, headers: r.headers, body: Buffer.concat(chunks) }));
      r.on("error", (e) => reject(netError(e)));
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", (e) => reject(netError(e)));
    req.end(body);
  });

  if (!res.status || res.status >= 400) {
    // A0.3: Red yanıtının FailedSOPSequence (0008,1198) detayını kullanıcıya ulaştır;
    // gövde DICOM JSON değilse (ör. proxy HTML'i) eski dostça mesaja düşülür.
    try {
      parseStowResponse(res.body.toString("utf8").trim(), sopUid);
    } catch (e) {
      if (e instanceof Error && e.message.includes("reddetti")) throw e;
    }
    throw new Error(friendlyStatus(res.status));
  }
  // HTTP 2xx tek başına kabul kanıtı değildir: 202 kısmi red içerebilir.
  // Bir nesne gönderildiği için tam bir Referenced SOP kaydı aranır.
  const { stored } = parseStowResponse(res.body.toString("utf8").trim(), sopUid);
  return { ok: true, failed: [], stored, message: "PACS nesneyi kabul etti." };
}

// ───────────── metadata + BulkDataURI (OHIF uyumu) ─────────────

/**
 * BulkDataURI güvenlik denetimi (SSRF koruması): çözülmüş URI yalnızca yapılandırılan
 * PACS kökleriyle AYNI host (ve port) üzerindeki http/https adreslerine izin verir.
 * Başka hiçbir adrese — dahili ağ/internet fark etmeksizin — istek yapılmaz.
 */
export function isAllowedBulkdataUri(uriStr: string, cfg: PacsConfig): { ok: true; url: URL } | { ok: false; error: string } {
  let u: URL;
  try { u = new URL(uriStr); } catch { return { ok: false, error: "Geçersiz BulkDataURI." }; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return { ok: false, error: "BulkDataURI http/https olmalıdır." };
  if (u.username || u.password) return { ok: false, error: "BulkDataURI kullanıcı bilgisi içeremez." };
  if (u.hash) return { ok: false, error: "BulkDataURI fragment içeremez." };
  const roots = [cfg.qidoRoot, cfg.wadoRoot].map((t) => (t || "").trim()).filter(Boolean);
  if (!roots.length) return { ok: false, error: "PACS adresi yapılandırılmamış." };
  const sameHost = roots.some((t) => { try { return new URL(t).host === u.host; } catch { return false; } });
  if (!sameHost) return { ok: false, error: "BulkDataURI PACS ile aynı sunucuda olmalıdır (harici adres engellendi)." };
  return { ok: true, url: u };
}

/** Örnek metadata'sı (application/dicom+json). */
export async function wadoMetadata(cfg: PacsConfig, studyUid: string, seriesUid: string, sopUid: string): Promise<unknown> {
  const root = cfg.wadoRoot || cfg.qidoRoot;
  if (!root) throw new Error("PACS adresi yapılandırılmamış.");
  const url = `${root}/studies/${studyUid}/series/${seriesUid}/instances/${sopUid}/metadata`;
  const res = await requestBuffer(url, cfg, "application/dicom+json", 30000);
  if (res.status >= 400 || !res.status) throw new Error(friendlyStatus(res.status));
  if (res.body.length > 64 * 1024 * 1024) throw new Error("metadata yanıtı sınırı aşıldı (64 MB).");
  try {
    return JSON.parse(res.body.toString("utf8"));
  } catch {
    throw new Error("PACS metadata yanıtı JSON değil.");
  }
}

const BULKDATA_MAX_BYTES = 256 * 1024 * 1024;

/** BulkDataURI'den ikili veriyi indirir (host denetimli). */
export async function fetchBulkdata(cfg: PacsConfig, uri: string, timeoutMs = 120000): Promise<Uint8Array> {
  const check = isAllowedBulkdataUri(uri, cfg);
  if (!check.ok) throw new Error(check.error);
  const res = await requestBuffer(check.url.toString(), cfg, "application/octet-stream", timeoutMs);
  if (res.status >= 400 || !res.status) throw new Error(friendlyStatus(res.status));
  if (res.body.length > BULKDATA_MAX_BYTES) throw new Error("BulkDataURI yanıtı sınırı aşıldı (256 MB).");
  return new Uint8Array(res.body);
}

// ───────────── WADO-RS ─────────────

/** multipart/related gövdesinden ilk parçayı (DICOM nesnesi) çıkarır. */
export function parseMultipartRelated(buf: Uint8Array, contentType: string): Uint8Array | null {
  const parts = parseAllMultipart(buf, contentType);
  // Bir instance isteğinde fazla/eksik parça sessizce kabul edilmez.
  return parts.length === 1 ? parts[0] : null;
}

export async function wadoInstance(cfg: PacsConfig, studyUid: string, seriesUid: string, sopUid: string): Promise<Uint8Array> {
  const root = cfg.wadoRoot || cfg.qidoRoot;
  const res = await requestBuffer(
    `${root}/studies/${studyUid}/series/${seriesUid}/instances/${sopUid}`,
    cfg,
    'multipart/related; type="application/dicom"; transfer-syntax=*',
    60000,
  );
  if (res.status >= 400 || !res.status) throw new Error(friendlyStatus(res.status));
  const ct = res.headers["content-type"] ?? "";
  if (/multipart\/related/i.test(ct)) {
    const part = parseMultipartRelated(new Uint8Array(res.body), ct);
    if (!part) throw new Error("PACS multipart yanıtı ayrıştırılamadı.");
    return part;
  }
  if (/json/i.test(ct)) throw new Error("PACS DICOM yerine JSON döndürdü — WADO kök adresini kontrol edin.");
  return new Uint8Array(res.body);
}

/**
 * Kare (frame-level) getirme: `GET .../instances/{sop}/frames/{1,2,3}`.
 * Kabuk bileşeni görüntüye ihtiyaç duyduğunda yalnız kareyi indirir; büyük
 * çalışmalarda tüm instance indirmekten çok daha az bant genişliği kullanır.
 * Yanıt tek parçalı (odağu çıplak) veya multipart/related olabilir; ikisi de
 * desteklenir. `accept` ile sıkıştırılmış aktarım (jpeg/l JPEG-LS/JPEG2000)
 * istenebilir — PACS desteklemiyorsa 406 döner.
 */
export async function wadoFrames(
  cfg: PacsConfig,
  ref: { studyUid: string; seriesUid: string; sopUid: string },
  frames: number[],
  accept = 'multipart/related; type="application/octet-stream"; transfer-syntax=*',
  timeoutMs = 60000,
): Promise<Uint8Array[]> {
  const root = cfg.wadoRoot || cfg.qidoRoot;
  if (!root) throw new Error("PACS adresi yapılandırılmamış.");
  const list = [...new Set(frames.filter((f) => Number.isInteger(f) && f > 0))].slice(0, 500);
  if (!list.length) throw new Error("Geçersiz kare numarası.");
  const url = `${root}/studies/${ref.studyUid}/series/${ref.seriesUid}/instances/${ref.sopUid}/frames/${list.join(",")}`;
  const res = await requestBuffer(url, cfg, accept, timeoutMs);
  if (res.status >= 400 || !res.status) throw new PacsHttpError(friendlyStatus(res.status), res.status);
  const ct = res.headers["content-type"] ?? "";
  if (/json/i.test(ct) && !/octet-stream/i.test(ct)) throw new Error("PACS kare yerine JSON döndürdü — kare URI'sini kontrol edin.");
  if (/multipart\/related/i.test(ct)) {
    const parts = parseAllMultipart(new Uint8Array(res.body), ct);
    if (!parts.length) throw new Error("PACS multipart kare yanıtı ayrıştırılamadı.");
    return parts;
  }
  return [new Uint8Array(res.body)];
}

/**
 * MIME delimiter yalnız satır başında ve geçerli bir delimiter satırıysa tanınır.
 * Eksik kapanış/başlık veya boş parçada TÜM yanıt reddedilir. Bu kontrol geçerli
 * çerçevelenmiş bir parçanın içindeki piksel kaybını tespit edemez. MIME preamble
 * ve epilogue yok sayılır.
 */
export function parseAllMultipart(buf: Uint8Array, contentType: string): Uint8Array[] {
  const m = /(?:^|;)\s*boundary\s*=\s*(?:"([^"\r\n]*)"|([^;\s]+))/i.exec(contentType);
  const boundary = m?.[1] ?? m?.[2];
  if (!boundary || boundary.length > 70 || !/^[0-9A-Za-z'()+_,.\/:=? -]*[0-9A-Za-z'()+_,.\/:=?-]$/.test(boundary)) return [];
  const b = Buffer.from(buf);
  const marker = Buffer.from(`--${boundary}`, "ascii");

  function delimiter(from: number): { pos: number; end: number; closing: boolean } | null {
    let i = from;
    while ((i = b.indexOf(marker, i)) !== -1) {
      const startOfLine = i === 0 || (i >= 2 && b[i - 2] === 13 && b[i - 1] === 10);
      let p = i + marker.length;
      const closing = b[p] === 45 && b[p + 1] === 45;
      if (closing) p += 2;
      while (b[p] === 32 || b[p] === 9) p++;
      if (startOfLine && ((b[p] === 13 && b[p + 1] === 10) || (closing && p === b.length))) {
        return { pos: i, end: p === b.length ? p : p + 2, closing };
      }
      i += marker.length;
    }
    return null;
  }

  let current = delimiter(0);
  if (!current || current.closing) return [];
  const out: Uint8Array[] = [];
  while (current) {
    const next = delimiter(current.end);
    if (!next) return []; // kapanış delimiter'ı zorunlu
    const headerEnd = b.indexOf("\r\n\r\n", current.end);
    if (headerEnd < current.end || headerEnd + 4 > next.pos - 2 || headerEnd - current.end > 65536) return [];
    const headers = b.subarray(current.end, headerEnd).toString("latin1").split("\r\n");
    let hasField = false;
    for (const line of headers) {
      if (/[\x00-\x08\x0a-\x1f\x7f]/.test(line)) return [];
      if (/^[ \t]/.test(line)) { if (!hasField) return []; continue; }
      if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+:/.test(line)) return [];
      hasField = true;
    }
    const bodyStart = headerEnd + 4;
    const bodyEnd = next.pos - 2; // delimiter öncesindeki CRLF, kare baytı değildir
    if (bodyEnd <= bodyStart) return [];
    out.push(new Uint8Array(b.subarray(bodyStart, bodyEnd)));
    if (next.closing) return out;
    current = next;
  }
  return [];
}

// ───────────── Bağlantı testi ─────────────

export interface PacsTestStep {
  name: string;
  ok: boolean;
  http: number | null;
  ms: number;
  message: string;
}

export interface PacsTestResult {
  ok: boolean;
  steps: PacsTestStep[];
}

/**
 * Yöneticinin "Bağlantıyı test et" düğmesi için: yetenek sorgusu + sınırlı bir arama.
 * 401/403/404/406 ayrıştırılır ki adres mi yetki mi hatası olduğu anlaşılsın.
 */
export async function testConnection(cfg: PacsConfig): Promise<PacsTestResult> {
  const steps: PacsTestStep[] = [];
  const base = cfg.qidoRoot;
  if (!base) {
    return { ok: false, steps: [{ name: "Adres", ok: false, http: null, ms: 0, message: "DICOMweb adresi boş — önce kaydedin." }] };
  }

  // 1) Yetenek sorgusu (OPTIONS) — PS3.18 §10.4; birçok sunucu 405 döndürür, bu normaldir.
  {
    const t = Date.now();
    try {
      const r = await requestBuffer(base, cfg, "*/*", 10000, "OPTIONS");
      const ms = Date.now() - t;
      steps.push({
        name: "Uç noktası erişimi (OPTIONS)",
        ok: r.status > 0 && r.status < 500,
        http: r.status,
        ms,
        message: r.status >= 200 && r.status < 300 ? `Sunucu yeteneklerini bildirdi (${r.status}).` : `${r.status} — çoğu sunucu OPTIONS desteklemez; sorun değil.`,
      });
    } catch (e) {
      steps.push({ name: "Uç noktası erişimi (OPTIONS)", ok: false, http: null, ms: Date.now() - t, message: e instanceof Error ? e.message : String(e) });
      return { ok: false, steps };
    }
  }

  // 2) Sınırlı arama — kimlik/yol hatalarını burada yakalar.
  {
    const t = Date.now();
    try {
      const params = new URLSearchParams({ limit: "1" });
      if (cfg.includefield) params.append("includefield", "all");
      const r = await requestBuffer(`${base}/studies?${params}`, cfg, "application/dicom+json", 15000);
      const ms = Date.now() - t;
      const empty = r.status === 204;
      const ok = r.status === 200 || empty;
      steps.push({
        name: "Hasta araması (QIDO-RS /studies?limit=1)",
        ok,
        http: r.status,
        ms,
        message: ok
          ? empty
            ? "204 — bağlantı başarılı, arşivde kayıt yok (boş sonuç normaldir)."
            : `${r.status} — arşivden yanıt alındı.`
          : friendlyStatus(r.status),
      });
      if (ok) {
        let n = -1;
        try {
          const parsed = JSON.parse(r.body.toString("utf8")) as unknown[];
          if (Array.isArray(parsed)) n = parsed.length;
        } catch {
          n = -1;
        }
        steps.push({
          name: "Yanıt biçimi",
          ok: n >= 0,
          http: r.status,
          ms: 0,
          message: n > 0 ? "application/dicom+json listesi alındı — hasta araması kullanılabilir." : "Yanıt JSON listesi değil — adres DICOMweb uç noktası olmayabilir.",
        });
      }
    } catch (e) {
      steps.push({ name: "Hasta araması (QIDO-RS)", ok: false, http: null, ms: Date.now() - t, message: e instanceof Error ? e.message : String(e) });
    }
  }

  // 3) WADO kökü farklıysa onu da dener (dcm4chee /wado ayrımı vb.).
  if (cfg.wadoRoot && cfg.wadoRoot !== base) {
    const t = Date.now();
    try {
      const r = await requestBuffer(`${cfg.wadoRoot}/`, cfg, "*/*", 10000);
      steps.push({
        name: "Görüntü kökü (WADO-RS)",
        ok: r.status > 0 && r.status < 500,
        http: r.status,
        ms: Date.now() - t,
        message: r.status < 400 ? `${r.status} — görüntü kökü yanıt veriyor.` : friendlyStatus(r.status),
      });
    } catch (e) {
      steps.push({ name: "Görüntü kökü (WADO-RS)", ok: false, http: null, ms: Date.now() - t, message: e instanceof Error ? e.message : String(e) });
    }
  }

  const hardFail = steps.some((s) => !s.ok && s.name.startsWith("Hasta araması"));
  return { ok: !hardFail && steps.length > 0, steps };
}

// ───────────── Modality Worklist (MWL) ─────────────

/**
 * MWL sorgusu: DICOMweb `?modality=CT&scheduled-date=20260115&stationAE=...`
 * parametreleriyle planlanan işlem adımlarını çeker.
 *
 * Neden tek uçta üç yol:
 *  - `qidoRoot` + `/modality-worklist` (DICOMweb standardı; dcm4chee/Orthanc eklentisi)
 *  - `mwlRoot` (yapılandırmada ayrı kök varsa; ör. `/dcm4chee-arc/aets/DCM4CHEE/rs`)
 *  - `dimseUrl` (kurum içi C-FIND köprüsü — `scripts/mwl-cfind-proxy.ts` bu uca
 *    DIMSE C-FIND atıp DICOM JSON döndürür; Node'da DIMSE yığını olmadığı için
 *    soket işini ayrı süreç yapar, bu istemci yalnızca HTTP konuşur).
 *
 * Sıralama: `mwlRoot` → DICOMweb → DIMSE köprüsü. İlk başarılı olan kazanır;
 * tümü başarısızsa en anlamlı hata (401/403 > diğerleri) fırlatılır.
 */
export interface MwlQuery {
  modality?: string;
  /** ScheduledProcedureStepStartDate — DICOM DA ("20260115") */
  date?: string;
  /** Scheduled Station AE Title */
  stationAe?: string;
  limit?: number;
}

const DA = /^\d{8}$/;

export async function fetchMwl(
  cfg: PacsConfig,
  q: MwlQuery,
  extra: { mwlRoot?: string; dimseUrl?: string } = {},
  timeoutMs = 30000,
): Promise<unknown[]> {
  const date = (q.date ?? "").replace(/[^0-9]/g, "");
  const params = new URLSearchParams({ limit: String(Math.max(1, Math.min(500, q.limit ?? 100))) });
  if (q.modality) params.set("modality", q.modality);
  if (date && DA.test(date)) params.set("scheduled-date", date);
  if (q.stationAe) params.set("stationAE", q.stationAe);
  if (cfg.includefield) params.set("includefield", "all");

  const attempts: { label: string; url: string }[] = [];
  const roots = [extra.mwlRoot, cfg.wadoRoot, cfg.qidoRoot].filter(Boolean) as string[];
  for (const r of [...new Set(roots)]) attempts.push({ label: "DICOMweb MWL", url: `${r}/modality-worklist?${params}` });
  if (extra.dimseUrl) attempts.push({ label: "DIMSE C-FIND köprüsü", url: `${extra.dimseUrl}${extra.dimseUrl.includes("?") ? "&" : "?"}${params}` });

  const errors: { status: number; message: string }[] = [];
  for (const a of attempts) {
    try {
      const arr = await getJson(a.url, cfg, timeoutMs);
      return arr;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const code = Number(/\((\d{3})\)/.exec(msg)?.[1] ?? 0);
      // Köprü ucu 404 dönerse yol yok demektir; kimlik hatası değil.
      errors.push({ status: code, message: `${a.label}: ${msg}` });
    }
  }
  // Kimlik/yetki hatası diğerlerinden daha çok şey anlatır; onu öne çıkar.
  const primary = errors.find((e) => e.status === 401 || e.status === 403) ?? errors[0];
  throw new Error(
    primary
      ? `MWL sorgusu başarısız: ${primary.message} (denenen yol sayısı: ${attempts.length})`
      : "MWL için yapılandırılmış adres yok (PACS → MWL kökü veya DIMSE köprüsü).",
  );
}
