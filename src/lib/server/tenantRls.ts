/**
 * Satır düzeyi güvenlik (RLS) — 3. adım (f-kimlik-rbac devamı).
 *
 * Neden bu modül var: 2. adımda tüm okuma/yazma uçları kapsamı **bağlantıya**
 * bildirir oldu (`app.org` / `app.mode` / `app.include_unassigned`). Ama
 * garanti hâlâ uygulama katmanındaydı: filtreyi unutan bir `SELECT` başka
 * kurumun satırlarını görürdü. RLS bu garantiyi veritabanına taşır.
 *
 * Politika (fail-closed — **kapsam yazılmadıysa hiçbir satır görünmez**):
 *
 *   current_setting('app.mode', true) = 'tum'
 *   OR (current_setting('app.mode', true) = 'org'
 *       AND (org = current_setting('app.org', true)
 *            OR (current_setting('app.include_unassigned', true) = 'on' AND org = '')))
 *
 * `WITH CHECK` aynı koşuldur: kapsamsız ya da başka kurum adına **yazma** da
 * reddedilir.
 *
 * Dürüst sınırlar (panelde yazılır, gizlenmez):
 *  - `postgres` süper kullanıcısı RLS'i **atlar**; tablo sahibi de FORCE
 *    olmadan atlar. Bu yüzden uygulama ayrı, sahip olmayan bir rolle
 *    bağlanmalıdır (`DATABASE_URL`). Modül bunu ölçer ve söyler.
 *  - `TENANT_RLS` varsayılan olarak **kapalı**dır: politikayı açmak, kapsamı
 *    bildirmeyen tüm yolları (arka plan işleri, teşhis uçları) boş sonuca
 *    çevirir. Açmadan önce `unscopedTenant` sayacı sıfır olmalı ve
 *    `TENANT_RLS=on` ile birkaç gün gözlenmelidir.
 */
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { withTenantScope } from "./tenantContext";

export type TenantRlsMode = "kapali" | "politika" | "zorla";

export const RLS_TABLES = ["studies", "reports"] as const;
/** Politika adı iki tabloda da aynıdır (teşhis sorgusu tek ad arar). */
export const RLS_POLICY_NAME = "arena_tenant_scope";

/** `TENANT_RLS` ortam bayrağını okur (bilinmeyen değer = kapalı). */
export function tenantRlsMode(env: NodeJS.ProcessEnv = process.env): TenantRlsMode {
  const v = (env.TENANT_RLS ?? "").trim().toLowerCase();
  if (["force", "zorla", "2"].includes(v)) return "zorla";
  if (["1", "on", "acik", "policy", "politika"].includes(v)) return "politika";
  return "kapali";
}

/**
 * Politika koşulu (tek kaynak). Testler **bu** metni kullanır; böylece
 * kanıtlanan SQL, üretimde kurulan SQL'in kendisidir.
 */
export function rlsPredicate(): string {
  return [
    "current_setting('app.mode', true) = 'tum'",
    "OR (current_setting('app.mode', true) = 'org' AND (",
    "  org = current_setting('app.org', true)",
    "  OR (current_setting('app.include_unassigned', true) = 'on' AND org = '')",
    "))",
  ].join(" ");
}

/** Politika DDL'i (idempotent: her açılışta sadeleşir). */
export function rlsDdl(table: (typeof RLS_TABLES)[number], mode: TenantRlsMode): string[] {
  const pred = rlsPredicate();
  const stmts = [
    `DROP POLICY IF EXISTS ${RLS_POLICY_NAME} ON ${table}`,
    `CREATE POLICY ${RLS_POLICY_NAME} ON ${table} FOR ALL USING (${pred}) WITH CHECK (${pred})`,
    `ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`,
  ];
  if (mode === "zorla") stmts.push(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`);
  return stmts;
}

let ready = false;
/** Testler/ölçüm için önbelleği sıfırlar (aynı süreçte tekrar denenebilsin). */
export function resetTenantRlsCache(): void {
  ready = false;
}

export interface TenantRlsResult {
  mode: TenantRlsMode;
  /** DDL uygulandı mı (kapalı bayrakta false). */
  applied: boolean;
  error?: string;
}

/**
 * Politikayı kurar. `TENANT_RLS` kapalıyken **hiçbir şey yapmaz** (var olan
 * politikayı silmez: yarı yolda geri almak veriyi görünmez kılabilir).
 */
export async function ensureTenantRls(env: NodeJS.ProcessEnv = process.env): Promise<TenantRlsResult> {
  const mode = tenantRlsMode(env);
  if (mode === "kapali") return { mode, applied: false };
  if (ready) return { mode, applied: true };
  // DDL sistem genelidir; kapsam açıkça global bildirilir (kapsamsız değil).
  return withTenantScope({ mode: "tum" }, async () => {
    try {
      for (const t of RLS_TABLES) {
        for (const stmt of rlsDdl(t, mode)) await db.execute(sql.raw(stmt));
      }
      ready = true;
      return { mode, applied: true };
    } catch (e) {
      // Yetki hatasını "veritabanı erişilemiyor" diye yazmak yanıltıcı olur:
      // politika DDL'i tablo sahibi (ya da süper kullanıcı) ister.
      const code = (e as { cause?: { code?: string } }).cause?.code ?? (e as { code?: string }).code;
      const base = e instanceof Error ? e.message : String(e);
      const msg = code === "42501"
        ? `yetersiz yetki (42501): politika DDL'i tablo sahibi rolle bir kez kurulmalı — uygulama rolu sahip olmamalı`
        : base;
      return { mode, applied: false, error: msg };
    }
  });
}

export interface TenantRlsTableState {
  table: string;
  enabled: boolean;
  forced: boolean;
  policy: boolean;
  owner: string;
}

export interface TenantRlsState {
  mode: TenantRlsMode;
  currentUser: string;
  superuser: boolean;
  tables: TenantRlsTableState[];
  /** Bağlantı rolü politikayı fiilen atlıyor mu (süper kullanıcı ya da sahip+FORCE yok). */
  bypassed: boolean;
}

/** Teşhis: politika gerçekten var mı ve bağlantı rolüne uygulanıyor mu. */
export async function tenantRlsState(env: NodeJS.ProcessEnv = process.env): Promise<TenantRlsState> {
  return withTenantScope({ mode: "tum" }, async () => {
    const who = await db.execute(sql.raw(
      `SELECT current_user AS u, (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS s`));
    const me = ((who as unknown as { rows?: { u: string; s: boolean }[] }).rows ?? [])[0] ?? { u: "?", s: false };
    const res = await db.execute(sql.raw(`
      SELECT c.relname AS table_name,
             c.relrowsecurity AS enabled,
             c.relforcerowsecurity AS forced,
             EXISTS (SELECT 1 FROM pg_policies p
                      WHERE p.schemaname = 'public' AND p.tablename = c.relname
                        AND p.policyname = '${RLS_POLICY_NAME}') AS policy,
             pg_get_userbyid(c.relowner) AS owner
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relname IN ('${RLS_TABLES.join("','")}')
       ORDER BY c.relname`));
    const rows = ((res as unknown as { rows?: Record<string, unknown>[] }).rows ?? []).map((r) => ({
      table: String(r.table_name),
      enabled: r.enabled === true,
      forced: r.forced === true,
      policy: r.policy === true,
      owner: String(r.owner),
    }));
    const bypassed = me.s || rows.some((t) => t.policy && t.enabled && t.owner === me.u && !t.forced);
    return { mode: tenantRlsMode(env), currentUser: me.u, superuser: me.s === true, tables: rows, bypassed };
  });
}
