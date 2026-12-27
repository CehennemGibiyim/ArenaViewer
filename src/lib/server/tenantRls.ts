/**
 * Satır düzeyi güvenlik (RLS) — kurum izolasyonunun **veritabanı** garantisi.
 *
 * Neden bu modül var: 2. adımda tüm okuma/yazma uçları kapsamı **bağlantıya**
 * bildirir oldu (`app.org` / `app.mode` / `app.include_unassigned`). Ama garanti
 * hâlâ uygulama katmanındaydı: filtreyi unutan bir `SELECT` başka kurumun
 * satırlarını görürdü. RLS bu garantiyi veritabanına taşır.
 *
 * Kapsam (`src/lib/tenantRlsSql.ts` — tek kaynak):
 *  - `RLS_ORG_TABLES`: kendi `org` sütunu olan 13 tablo (cohorts, dose_*,
 *    lesion_registry, model_change_requests, org_preference_policies,
 *    patient_aliases, peer_conferences, reports, studies,
 *    study_label_vocabulary, study_state, triage_decisions).
 *  - `RLS_CHILD_TABLES`: ebeveyn kimliğiyle bağlı 6 tablo (report_versions,
 *    report_addenda, peer_reviews, peer_assignments, stored_files,
 *    study_label_events) — `EXISTS` ile ebeveyn kurumuna bakılır.
 *  - `RLS_EXCLUSIONS`: politika kurulmayan tablolar ve **gerekçeleri**.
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
 *  - Bazı tablolar **çalışma anında** (lazy) oluşturulur. Açılışta henüz yoksa
 *    politika kurulamaz; durum `missing` olarak raporlanır ve sonraki denetimde
 *    (panel / `db:rls`) kurulur. Sessizce "kapsandı" denmez.
 */
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { withTenantScope } from "./tenantContext";
import { RLS_POLICY_NAME, RLS_TABLES, rlsDdl, tenantRlsMode, type TenantRlsMode } from "../tenantRlsSql";

// Politika metni/SQL'i tek kaynaktan gelir (betik ve testler de aynı dosyayı kullanır).
export {
  RLS_CHILD_TABLES,
  RLS_EXCLUSIONS,
  RLS_ORG_TABLES,
  RLS_POLICY_NAME,
  RLS_TABLES,
  rlsChildPredicate,
  rlsDdl,
  rlsPredicate,
  rlsPredicateFor,
  tenantRlsMode,
} from "../tenantRlsSql";
export type { RlsChildTable, TenantRlsMode } from "../tenantRlsSql";

let ready = false;
/** Son kurulumda henüz var olmayan (çalışma anında açılan) tablolar. */
let lastMissing: string[] = [];

/** Testler/ölçüm için önbelleği sıfırlar (aynı süreçte tekrar denenebilsin). */
export function resetTenantRlsCache(): void {
  ready = false;
  lastMissing = [];
}

export interface TenantRlsResult {
  mode: TenantRlsMode;
  /** DDL uygulandı mı (kapalı bayrakta false). */
  applied: boolean;
  /** Politikası bu çağrıda kurulan tablolar. */
  tables: string[];
  /** Henüz var olmayan tablolar (politika kurulamadı). */
  missing: string[];
  error?: string;
}

/** Veritabanında gerçekten var olan kapsam tabloları. */
async function presentTables(): Promise<Set<string>> {
  const res = await db.execute(sql.raw(`
    SELECT c.relname AS t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
       AND c.relname IN ('${RLS_TABLES.join("','")}')`));
  const rows = (res as unknown as { rows?: { t: string }[] }).rows ?? [];
  return new Set(rows.map((r) => String(r.t)));
}

/**
 * Politikayı kurar. `TENANT_RLS` kapalıyken **hiçbir şey yapmaz** (var olan
 * politikayı silmez: yarı yolda geri almak veriyi görünmez kılabilir).
 * Var olmayan tablolar atlanır ve `missing` ile raporlanır.
 */
export async function ensureTenantRls(env: NodeJS.ProcessEnv = process.env): Promise<TenantRlsResult> {
  const mode = tenantRlsMode(env);
  if (mode === "kapali") return { mode, applied: false, tables: [], missing: [] };
  if (ready && lastMissing.length === 0) return { mode, applied: true, tables: [...RLS_TABLES], missing: [] };
  // DDL sistem genelidir; kapsam açıkça global bildirilir (kapsamsız değil).
  return withTenantScope({ mode: "tum" }, async () => {
    try {
      const present = await presentTables();
      const applied: string[] = [];
      const missing: string[] = [];
      for (const t of RLS_TABLES) {
        if (!present.has(t)) {
          missing.push(t);
          continue;
        }
        for (const stmt of rlsDdl(t, mode)) await db.execute(sql.raw(stmt));
        applied.push(t);
      }
      ready = true;
      lastMissing = missing;
      return { mode, applied: true, tables: applied, missing };
    } catch (e) {
      // Yetki hatasını "veritabanı erişilemiyor" diye yazmak yanıltıcı olur:
      // politika DDL'i tablo sahibi (ya da süper kullanıcı) ister.
      const code = (e as { cause?: { code?: string } }).cause?.code ?? (e as { code?: string }).code;
      const base = e instanceof Error ? e.message : String(e);
      const msg = code === "42501"
        ? `yetersiz yetki (42501): politika DDL'i tablo sahibi rolle bir kez kurulmalı — uygulama rolu sahip olmamalı`
        : base;
      return { mode, applied: false, tables: [], missing: lastMissing, error: msg };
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
  /** Rol düzeyinde `BYPASSRLS` yetkisi (politikayı her zaman atlar). */
  bypassRls: boolean;
  tables: TenantRlsTableState[];
  /** Henüz oluşmamış (politikası kurulamayan) kapsam tabloları. */
  missingTables: string[];
  /** Kapsanan tablo sayısı / beklenen (RLS_TABLES). */
  coverage: { expected: number; present: number; covered: number };
  /** Bağlantı rolü politikayı fiilen atlıyor mu (süper kullanıcı ya da sahip+FORCE yok). */
  bypassed: boolean;
}

/** Teşhis: politika gerçekten var mı ve bağlantı rolüne uygulanıyor mu. */
export async function tenantRlsState(env: NodeJS.ProcessEnv = process.env): Promise<TenantRlsState> {
  return withTenantScope({ mode: "tum" }, async () => {
    const who = await db.execute(sql.raw(
      `SELECT current_user AS u,
              (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS s,
              (SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user) AS b`));
    const me = ((who as unknown as { rows?: { u: string; s: boolean; b: boolean }[] }).rows ?? [])[0]
      ?? { u: "?", s: false, b: false };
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
       WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
         AND c.relname IN ('${RLS_TABLES.join("','")}')
       ORDER BY c.relname`));
    const rows = ((res as unknown as { rows?: Record<string, unknown>[] }).rows ?? []).map((r) => ({
      table: String(r.table_name),
      enabled: r.enabled === true,
      forced: r.forced === true,
      policy: r.policy === true,
      owner: String(r.owner),
    }));
    const missingTables = RLS_TABLES.filter((t) => !rows.some((r) => r.table === t));
    // Rol düzeyi `BYPASSRLS` de politikayı her zaman atlar — panelde görünmeli.
    const bypassed = me.s || me.b === true
      || rows.some((t) => t.policy && t.enabled && t.owner === me.u && !t.forced);
    return {
      mode: tenantRlsMode(env), currentUser: me.u, superuser: me.s === true,
      bypassRls: me.b === true, tables: rows, missingTables,
      coverage: {
        expected: RLS_TABLES.length,
        present: rows.length,
        covered: rows.filter((r) => r.policy && r.enabled).length,
      },
      bypassed,
    };
  });
}
