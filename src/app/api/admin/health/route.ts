import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { keySource, getKeyring } from "@/lib/server/crypto";
import { fileStorage } from "@/lib/server/storage";
import { APP_VERSION } from "@/lib/version";
import { evaluateEnv, parsePrometheus, summarizeChecks, tenantGucCheck, tenantIntegrityCheck, tenantRlsCheck, type EnvSnapshot, type TenantGucSnapshot, type TenantIntegritySnapshot, type TenantRlsSnapshot } from "@/lib/adminHealth";
import { loggingInfo } from "@/lib/server/log";
import { rateStorePlan } from "@/lib/webSecurity";
import { describeRetention, retentionConfig } from "@/lib/auditArchivePlan";
import { ldapConfig } from "@/lib/server/ldap";
import { appOrigin } from "@/lib/server/requestOrigin";
import { smtpConfigFromEnv } from "@/lib/server/smtp";
import { GET as metricsRoute } from "@/app/api/metrics/route";
import { GET as readyRoute } from "@/app/api/health/ready/route";
import { GET as liveRoute } from "@/app/api/health/live/route";

export const dynamic = "force-dynamic";

/**
 * Yönetim → Sistem sağlığı sekmesinin tek veri kaynağı (yalnız yönetici).
 *
 * Neden ayrı uç: panelin ortam bayraklarını, sağlık uçlarını ve Prometheus
 * metriklerini **tarayıcıdan** ayrı ayrı çağırması hem gürültü hem de
 * METRICS_TOKEN varsa imkânsızdı (jeton sunucuda kalmalı). Burada metrikler
 * sunucu tarafında okunup ayrıştırılmış olarak verilir; hiçbir sır değeri
 * (anahtar, parola, jeton) yanıta yazılmaz.
 */
export async function GET(req: NextRequest) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;

  // Anahtar sayısı: halka okunamazsa 0 (uydurma yok).
  let keyCount = 0;
  try {
    keyCount = getKeyring().keys.size;
  } catch {
    keyCount = 0;
  }

  const env: EnvSnapshot = {
    authMode: process.env.AUTH_MODE ?? "",
    requireAccountAuth: process.env.REQUIRE_ACCOUNT_AUTH ?? "",
    requireTls: process.env.REQUIRE_TLS ?? "0",
    hstsMaxAge: process.env.HSTS_MAX_AGE ?? "",
    keySource: keySource(),
    keyCount,
    databaseUrl: !!process.env.DATABASE_URL,
    llmConfigured: !!process.env.LLM_API_URL && !!process.env.LLM_API_KEY,
    metricsToken: !!process.env.METRICS_TOKEN,
    auditSiemUrl: !!process.env.AUDIT_SIEM_URL,
    auditSyslogHost: !!process.env.AUDIT_SYSLOG_HOST,
    storage: (() => {
      try {
        return fileStorage().describe();
      } catch {
        return "bilinmiyor";
      }
    })(),
    nodeEnv: process.env.NODE_ENV ?? "",
    appVersion: APP_VERSION,
    ingestApiKey: !!process.env.INGEST_API_KEY,
    hisApiKey: !!process.env.HIS_API_KEY,
    requireTotpRoles: process.env.REQUIRE_TOTP_FOR_ROLES ?? "yonetici",
    ldap: (() => {
      const c = ldapConfig();
      return {
        enabled: !!c,
        mode: (c ? (c.bindDn ? "arama" : "sablon") : "yok") as "arama" | "sablon" | "yok",
        tls: !!c && c.url.toLowerCase().startsWith("ldaps://"),
        autoProvision: !!c?.autoProvision,
      };
    })(),
    resetMail: { smtp: !!smtpConfigFromEnv(), appUrl: !!appOrigin() },
  };

  // Hız sınırı deposu: çok örnekli kurulumda bellek deposu sessiz seyreltme
  // demektir; panel bunu "kritik" olarak görür (g-webhard).
  const plan = rateStorePlan();
  const live = globalThis.__avRateStore;
  const rateStore = {
    kind: plan.kind,
    shared: plan.shared,
    warning: plan.warning,
    // Depo kurulduysa sağlığı; kurulmadıysa "yok" (uydurma yok).
    health: live ? await live.health() : null,
  };

  const ret = retentionConfig();
  const archive = { days: ret.days, batch: ret.batch, dir: ret.dir, note: describeRetention(ret) };

  const checks = evaluateEnv(env);
  // Denetim saklama politikası tanımsızsa üretimde denetim izi süresiz büyür
  // ve "ne zaman silinecek" sorusu yanıtsız kalır (g-audit-export).
  if (!ret.days) {
    checks.push({
      id: "audit-retention",
      label: "Denetim saklama politikası",
      level: process.env.NODE_ENV === "production" ? "uyari" : "bilgi",
      value: "tanımsız",
      hint: "AUDIT_RETENTION_DAYS tanımlayın; şifreli arşiv + imzalı manifesto Yönetim → Denetim ekranından çalıştırılır.",
      doc: "docs/YEDEK_VE_DR.md",
    });
  }

  // Kurum bütünlüğü şema durumu (reports.org + bileşik FK + trigger).
  // Değer canlı veritabanından okunur; okunamazsa "okunamadı" (uydurma yok).
  let tenantIntegrity: TenantIntegritySnapshot | null = null;
  if (process.env.DATABASE_URL) {
    try {
      const { tenantIntegrityState } = await import("@/lib/server/tenantIntegrity");
      tenantIntegrity = await tenantIntegrityState();
    } catch {
      tenantIntegrity = null;
    }
  }
  checks.push(tenantIntegrityCheck(tenantIntegrity));

  // Bağlantı düzeyi kapsam ölçümü (RLS hazırlığı): kaç sorgu kapsam bildirdi.
  let tenantScopeStats: TenantGucSnapshot | null = null;
  try {
    const { tenantGucStats } = await import("@/lib/server/tenantContext");
    const st = tenantGucStats();
    tenantScopeStats = { scoped: st.scoped, unscoped: st.unscoped, unscopedTenant: st.unscopedTenant, gucSets: st.gucSets };
  } catch {
    tenantScopeStats = null;
  }
  // Canlı sonda: kapsam gerçekten bağlantıya yazılıyor mu (uydurma "kurulu" yok).
  let gucProbe: { ok: boolean; value?: string; error?: string } = { ok: false };
  try {
    const { withTenantScope } = await import("@/lib/server/tenantContext");
    const { pool } = await import("@/db");
    const v = await withTenantScope({ mode: "org", org: "sonda-kurum", includeUnassigned: false }, async () =>
      (await pool.query("select current_setting('app.org', true) as v")).rows[0]?.v as string | undefined);
    gucProbe = v === "sonda-kurum" ? { ok: true, value: v } : { ok: false, value: String(v ?? "") };
  } catch (e) {
    gucProbe = { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  checks.push(tenantGucCheck(tenantScopeStats, gucProbe));

  // Satır düzeyi güvenlik (RLS): politika gerçekten var mı ve bağlantı rolüne
  // uygulanıyor mu. Panel "yok" ise "yok" der; varlık uydurulmaz.
  let tenantRls: TenantRlsSnapshot | null = null;
  if (process.env.DATABASE_URL) {
    try {
      const { tenantRlsState } = await import("@/lib/server/tenantRls");
      tenantRls = await tenantRlsState();
      // Çalışma anında oluşan tablolar politikasız kalabilir: panel açıldığında
      // eksik politikalar bir kez daha kurulur (DDL zaten idempotent).
      if (tenantRls.mode !== "kapali" && (tenantRls.missingTables?.length ?? 0) > 0) {
        try {
          const { ensureTenantRls } = await import("@/lib/server/tenantRls");
          await ensureTenantRls();
          tenantRls = await tenantRlsState();
        } catch { /* ölçüm yine de raporlanır */ }
      }
    } catch {
      tenantRls = null;
    }
  }
  checks.push(tenantRlsCheck(tenantRls));

  if (plan.warning) {
    checks.push({
      id: "rate-store",
      label: "Hız sınırı deposu (paylaşımlı)",
      level: plan.kind === "memory" ? "kritik" : "uyari",
      value: plan.kind === "redis" ? "redis" : "bellek",
      hint: plan.warning,
      doc: "docs/KURULUM_VE_KULLANIM.md §5b",
    });
  }
  // Günlük yapılandırması: seviye/biçim görünür olsun; tanınmayan değer
  // sessizce yutulmaz (uyarı olarak listelenir — g-metrics/G6).
  const logging = loggingInfo();
  if (logging.warning) {
    checks.push({
      id: "log-level",
      label: "Günlük seviyesi (LOG_LEVEL)",
      level: "uyari",
      value: String(process.env.LOG_LEVEL ?? "").slice(0, 20) || "tanımsız",
      hint: logging.warning,
      doc: "docs/KURULUM_VE_KULLANIM.md §5c",
    });
  }

  const summary = summarizeChecks(checks);

  // Metrikler: kendi ucumuzu HTTP üzerinden çağırmak yerine aynı süreçte
  // üretilen metni okuruz; METRICS_TOKEN yalnız dış erişimi sınırlar. (Ağ çağrısı
  // TLS sonlandıran vekil arkasında https'i kendi HTTP portunda arayıp düşüyordu.)
  let metrics: { ok: boolean; parsed: ReturnType<typeof parsePrometheus>; error?: string } = { ok: false, parsed: [] };
  try {
    const headers: Record<string, string> = {};
    if (process.env.METRICS_TOKEN) headers.authorization = `Bearer ${process.env.METRICS_TOKEN}`;
    const r = await metricsRoute(new NextRequest(new URL("/api/metrics", req.nextUrl), { headers }));
    if (r.ok) metrics = { ok: true, parsed: parsePrometheus(await r.text()) };
    else metrics = { ok: false, parsed: [], error: `metrik ucu HTTP ${r.status}` };
  } catch (e) {
    metrics = { ok: false, parsed: [], error: e instanceof Error ? e.message : "metrik okunamadı" };
  }

  // Sağlık uçları: readiness DB'ye bağlı; liveness süreçte.
  const health: { ready: boolean | null; live: boolean | null; error?: string } = { ready: null, live: null };
  try {
    const [ready, live] = await Promise.all([readyRoute(), liveRoute()]);
    health.ready = ready.ok;
    health.live = live.ok;
  } catch (e) {
    health.error = e instanceof Error ? e.message : "sağlık uçları okunamadı";
  }

  return NextResponse.json({
    generatedAt: new Date().toISOString(),
    env,
    checks,
    summary,
    health,
    metrics,
    rateStore,
    tenantScope: tenantScopeStats ? { ...tenantScopeStats, probe: gucProbe } : { probe: gucProbe },
    tenantRls,
    logging,
    archive,
    /** Panelin gösterdiği uyarı: veri yoksa \"sağlıklı\" denmez. */
    note: metrics.ok && health.ready !== null
      ? "Tüm değerler bu sunucudan okundu."
      : "Bazı değerler okunamadı — eksik alanlar 'bilinmiyor' olarak gösterilir, tahmin edilmez.",
  });
}
