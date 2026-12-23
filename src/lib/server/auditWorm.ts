/**
 * g-audit-export — denetim arşivini **WORM** (S3 Object Lock) deposuna aktaran
 * yürütücü.
 *
 * Akış: yerel/uygulama deposundaki `*.enc` arşivleri + yanlarındaki imzalı
 * manifestolar → plan (`auditWormPlan.ts`) → WORM kovasına Object Lock
 * başlıklarıyla PUT. Şifreli gövde **değiştirilmeden** taşınır (yeniden
 * şifreleme yok; sha256 manifesto ile aynı kalır). Yükleme kararı saf planda;
 * bu modül yalnız depo/bağlantı sınırlarını bağlar.
 *
 * Sınırlar (dürüstçe):
 *  - **Yerel disk WORM değildir.** WORM için S3 uyumlu Object Lock'lı kova
 *    gerekir; `FsStorage` ile yükleme denenirse açık hata verilir (sessiz taklit yok).
 *  - Object Lock **kova oluşturulurken** etkinleştirilmiş olmalıdır (AWS/S3
 *    kuralı); bu modül kovayı yaratmaz, yalnız nesne kilidi gönderir.
 *  - Kilit süresi bitince nesne silinebilir; fiziksel saklama/silme kurum
 *    politikasıdır (bkz. `docs/`).
 */
import { createHash } from "node:crypto";
import { S3Storage, type StorageAdapter } from "@/lib/storageAdapter";
import { retentionConfig } from "@/lib/auditArchivePlan";
import {
  archiveManifestKey,
  formatWormSummary,
  planWormUpload,
  wormConfig,
  wormRetainUntil,
  type WormArchiveInput,
  type WormConfig,
  type WormConfigResult,
  type WormPlan,
} from "@/lib/auditWormPlan";

export interface WormPosture {
  enabled: boolean;
  required: boolean;
  mode: string;
  days: number;
  prefix: string;
  bucketHost: string;
  issues: { severity: string; code: string; message: string }[];
  summary: string;
}

/** Yapılandırmadan (sır sızdırmadan) sağlık görünümü üretir. */
export function wormPosture(env: Record<string, string | undefined> = process.env): WormPosture {
  const { config, issues, required } = wormConfig(env);
  const bucketHost = config ? safeHost(config.endpoint) : "";
  return {
    enabled: !!config,
    required,
    mode: config?.mode ?? "",
    days: config?.days ?? 0,
    prefix: config?.prefix ?? "",
    bucketHost,
    issues,
    summary: config
      ? `WORM açık: ${config.mode}, ${config.days} gün, ${bucketHost}/${config.bucket}`
      : `WORM kapalı${required ? " (ZORUNLU ama yapılandırılmadı)" : ""}`,
  };
}

function safeHost(endpoint: string): string {
  try {
    return new URL(endpoint).host;
  } catch {
    return "";
  }
}

/**
 * WORM hedefi için S3 adaptörü.
 *
 * Kimlik bilgileri **yapılandırma nesnesinde taşınmaz** (sır sızmasın diye);
 * ortamdan ya da açıkça verilir. `env` enjekte edilebilir olması testte sahte
 * anahtarla gerçek SigV4 imzası üretilmesini sağlar.
 */
export function wormStorage(
  cfg: WormConfig,
  opts: { accessKeyId?: string; secretAccessKey?: string; fetchImpl?: typeof fetch } = {},
): S3Storage {
  const accessKeyId = (opts.accessKeyId ?? process.env.AUDIT_WORM_ACCESS_KEY_ID ?? "").trim();
  const secretAccessKey = (opts.secretAccessKey ?? process.env.AUDIT_WORM_SECRET_ACCESS_KEY ?? "").trim();
  if (!accessKeyId || !secretAccessKey) throw new Error("WORM kimlik bilgileri eksik (AUDIT_WORM_ACCESS_KEY_ID / AUDIT_WORM_SECRET_ACCESS_KEY).");
  return new S3Storage({
    endpoint: cfg.endpoint,
    bucket: cfg.bucket,
    accessKeyId,
    secretAccessKey,
    region: cfg.region,
    forcePathStyle: cfg.forcePathStyle,
    ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
  });
}

export interface WormUploadReceipt {
  key: string;
  kind: "cipher" | "manifest";
  bytes: number;
  mode: string;
  retainUntil: string;
}

export interface WormRunResult {
  ran: boolean;
  reason: string;
  plan: WormPlan | null;
  uploaded: WormUploadReceipt[];
  failed: { sourceKey: string; error: string }[];
  summary: string;
}

export interface WormDeps {
  /** Arşivlerin bulunduğu depo (varsayılan: uygulama deposu). */
  source?: StorageAdapter;
  /** WORM kovası (varsayılan: env'den S3Storage). */
  worm?: StorageAdapter;
  env?: Record<string, string | undefined>;
  now?: Date;
  /** Testte ağ yerine sahte fetch. */
  fetchImpl?: typeof fetch;
}

/**
 * Planı uygular: yalnız planda olan nesneleri, Object Lock başlıklarıyla yükler.
 *
 * Hata davranışı: bir arşiv yüklenemezse **diğerleri denenir** ve hata
 * `failed` listesinde döner; sessizce "tamam" denmez.
 */
export async function uploadArchivesToWorm(deps: WormDeps = {}): Promise<WormRunResult> {
  const env = deps.env ?? process.env;
  const { config, issues, required } = wormConfig(env);
  if (!config) {
    const reason = issues.map((i) => i.message).join(" ");
    return { ran: false, reason: reason || "WORM yapılandırılmadı.", plan: null, uploaded: [], failed: [], summary: required ? "WORM ZORUNLU ama kapalı — kurulum gerekli." : "WORM kapalı; yükleme yapılmadı." };
  }
  const now = deps.now ?? new Date();
  // Depo modülü DB/settings bağımlı; testte enjekte edilebilsin diye tembel yüklenir.
  const source = deps.source ?? (await import("./storage")).fileStorage();
  const worm = deps.worm ?? wormStorage(config, {
    accessKeyId: (env.AUDIT_WORM_ACCESS_KEY_ID ?? "").trim(),
    secretAccessKey: (env.AUDIT_WORM_SECRET_ACCESS_KEY ?? "").trim(),
    ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
  });

  // 1) Arşivleri ve manifestolarını oku (SHA-256 manifestodan gelir).
  const dir = retentionConfig(env).dir;
  let objects: { key: string; size: number }[] = [];
  try {
    objects = await source.list(`${dir}/`);
  } catch (e) {
    return { ran: false, reason: `Arşiv deposu okunamadı: ${errText(e)}`, plan: null, uploaded: [], failed: [], summary: "Yükleme yapılamadı." };
  }
  const archives: WormArchiveInput[] = [];
  for (const o of objects) {
    if (!o.key.endsWith(".enc")) continue;
    const manifest = await readManifest(source, o.key);
    archives.push({ key: o.key, ...(manifest?.cipherSha256 ? { cipherSha256: manifest.cipherSha256 } : {}) });
  }

  // 2) Zaten yüklenmiş nesneleri tek listeyle öğren (idempotent koşu).
  let existing: Set<string> = new Set();
  try {
    existing = new Set((await worm.list(`${config.prefix}/`)).map((o) => o.key));
  } catch {
    // liste alınamazsa yükleme yine denenir; Object Lock ezmeyi engeller.
    existing = new Set();
  }

  // 3) Plan + uygula.
  const plan = planWormUpload(archives, config, now, existing);
  const uploaded: WormUploadReceipt[] = [];
  const failed: { sourceKey: string; error: string }[] = [];
  for (const item of plan.uploads) {
    try {
      const body = await source.get(item.sourceKey);
      if (!body) {
        failed.push({ sourceKey: item.sourceKey, error: "kaynak nesne bulunamadı" });
        continue;
      }
      await worm.put(item.key, body, { objectLock: { mode: item.mode, retainUntil: item.retainUntil } });
      uploaded.push({
        key: item.key,
        kind: item.kind,
        bytes: body.byteLength,
        mode: item.mode,
        retainUntil: item.retainUntil.toISOString(),
      });
    } catch (e) {
      failed.push({ sourceKey: item.sourceKey, error: errText(e) });
    }
  }

  const summary = `${formatWormSummary(plan)} — yüklenen ${uploaded.length}, hata ${failed.length}`;
  return { ran: true, reason: failed.length ? "Bazı nesneler yüklenemedi." : "", plan, uploaded, failed, summary };
}

async function readManifest(source: StorageAdapter, encKey: string): Promise<{ cipherSha256?: string } | null> {
  try {
    const raw = await source.get(archiveManifestKey(encKey));
    if (!raw) return null;
    const parsed = JSON.parse(raw.toString("utf8")) as { manifest?: { cipherSha256?: string } };
    return parsed.manifest ?? null;
  } catch {
    return null;
  }
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Yerel disk (veya Object Lock desteklemeyen) depoya yükleme reddi — test/denetim için. */
export function assertWormCapable(store: StorageAdapter): void {
  if (store.kind !== "s3") {
    throw new Error("WORM için S3 uyumlu Object Lock'lı kova gerekir; yerel disk WORM taklidi yapılmaz.");
  }
}

/** İçerik parmak izi (denetim ayrıntısında nesne kimliği için). */
export function sha256OfKey(key: string): string {
  return createHash("sha256").update(key).digest("hex").slice(0, 16);
}

export { wormRetainUntil };
export type { WormConfig, WormConfigResult };
