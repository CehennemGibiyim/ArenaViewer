/**
 * Kurum izolasyonu — veri katmanı (f-kimlik-rbac devamı).
 *
 * `src/lib/tenant.ts` saf kararı verir; bu modül onu SQL koşuluna çevirir ve
 * `studies.org` sütununu çalışma anında garanti eder (`membershipRepo.ts`
 * deseniyle aynı: yükseltmede ayrı `drizzle-kit push` adımı gerekmez).
 *
 * Dürüst sınır: buradaki yardımcılar çağrıldıkça koruma sağlar; bir uç bunları
 * kullanmıyorsa izolasyon o uçta **yoktur**. Kapsanan uçlar README'de listeli.
 */
import { and, eq, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { notifications, reports, studies } from "@/db/schema";
import type { UserInfo } from "@/lib/types";
import { canAccessStudyLookup, canSeeStudyOrg, systemTenantScope, tenantConfig, tenantScope, type OrgLookup, type TenantScope } from "@/lib/tenant";
import { dbDownRecently, markDbDown } from "./dbGuard";
import { log } from "./log";
import { canRunDdl } from "./schemaDdl";
import { withTenantScope } from "./tenantContext";
import { ensureReportsTenantIntegrity } from "./tenantIntegrity";

let schemaReady = false;

/** `studies.org` sütunu + indeksi (yalnız başarı önbelleklenir). */
export async function ensureTenantSchema(): Promise<boolean> {
  if (schemaReady) return true;
  if (dbDownRecently()) return false;
  try {
    // ÖNCE ÖLÇ, SONRA DDL. Bulunan hata (RLS yazma ölçümü): uygulama tablo
    // sahibi olmayan rolle bağlanınca `ALTER TABLE ... IF NOT EXISTS` **yine de**
    // `42501` veriyor; bu da `ensureTenantSchema`yı "şema yok" saydırıp
    // `canAccessStudyUid`ı fail-closed 409'a, ardından gelen istekleri 401'e
    // düşürüyordu (markDbDown). Zaten kurulu şemada DDL hiç denenmemeli.
    const present = await tenantSchemaPresent();
    if (present === "tam") {
      schemaReady = true;
      return true;
    }
    if (!(await canRunDdl())) {
      // Bu rol şema kuramaz. Sorgular için sütunlar yeterlidir; eksik kalan
      // tetikleyici/anahtar yüzünden bütün çalışmaları "başka kurumda" saymayız.
      if (present === "yok") return false;
      schemaReady = true;
      log().warn("tenant", "kurum bütünlüğü eksik (reports.org tetikleyicisi/anahtarı); sahip rolle `npm run db:rls` çalıştırın");
      return true;
    }
    await db.execute(sql.raw(`ALTER TABLE studies ADD COLUMN IF NOT EXISTS org text NOT NULL DEFAULT ''`));
    await db.execute(sql.raw(`CREATE INDEX IF NOT EXISTS studies_org_idx ON studies (org)`));
    // Raporların kurumu çalışmadan türetilir ve bileşik FK ile sabitlenir.
    await ensureReportsTenantIntegrity();
    schemaReady = true;
    return true;
  } catch (e) {
    markDbDown(e);
    return false;
  }
}

/**
 * Şema gerçekten kurulu mu — **tek** katalog sorgusu (DDL denemeden).
 *
 * Uygulama rolü tablo sahibi olmadığında DDL `42501` verir; bu yüzden önce
 * "zaten var mı" sorusu yanıtlanır. Eksikse DDL sahibi rolle (açılış/migration)
 * yapılmalıdır; uygulama rolü şema kurmaz.
 *
 * `sutunlar`: sorguların gerektirdiği sütunlar var, bütünlük nesneleri eksik.
 */
async function tenantSchemaPresent(): Promise<"tam" | "sutunlar" | "yok"> {
  const res = await db.execute(sql`
    select
      exists (select 1 from information_schema.columns
               where table_name = 'studies' and column_name = 'org') as studies_org,
      exists (select 1 from pg_indexes where indexname = 'studies_org_idx') as studies_org_idx,
      exists (select 1 from information_schema.columns
               where table_name = 'reports' and column_name = 'org') as reports_org,
      exists (select 1 from pg_constraint where conname = 'reports_org_study_fk') as reports_fk,
      exists (select 1 from pg_trigger where tgname = 'reports_org_sync_trg' and not tgisinternal) as reports_trg,
      exists (select 1 from pg_indexes where indexname = 'studies_org_id_uq') as studies_uq`);
  const row = ((res as unknown as { rows?: Record<string, boolean>[] }).rows ?? [])[0] ?? {};
  if (row.studies_org !== true || row.reports_org !== true) return "yok";
  return row.studies_org_idx === true && row.reports_fk === true && row.reports_trg === true && row.studies_uq === true
    ? "tam"
    : "sutunlar";
}

/** Kullanıcının görünürlük kapsamı (oturumdaki etkin kurum + ortam yapılandırması). */
export function scopeForUser(user: Pick<UserInfo, "org"> | null | undefined): TenantScope {
  return tenantScope(user, tenantConfig());
}

/**
 * `studies` sorgusuna eklenecek kurum koşulu.
 *  - `undefined` → koşul yok (izolasyon kapalı)
 *  - `null` → **hiçbir satır** (izolasyon açık, etkin kurum yok)
 */
export function studyOrgCondition(scope: TenantScope): SQL | undefined {
  if (scope.mode === "tum") return undefined;
  if (scope.mode === "yok") return sql`false`;
  return scope.includeUnassigned
    ? // Atanmamış satırlar geçiş döneminde görünür kalır (TENANT_FALLBACK=atanmamis).
      sql`(${studies.org} = ${scope.org} or ${studies.org} = '')`
    : eq(studies.org, scope.org);
}

/**
 * UID ile çalışma seçme koşulu. Aynı `study_uid` birden çok kurumda bulunabilir;
 * yalnız UID ile seçilen satır başka kurumunki olabilir.
 */
export function studyUidCondition(studyUid: string, scope: TenantScope): SQL {
  return and(eq(studies.studyUid, studyUid), studyOrgCondition(scope))!;
}

/** Rapor listeleri gibi JOIN'li sorgular için aynı koşulun `studies` takma adıyla hâli. */
export function studyOrgConditionFor(scope: TenantScope, orgColumn: SQL | typeof studies.org): SQL | undefined {
  if (scope.mode === "tum") return undefined;
  if (scope.mode === "yok") return sql`false`;
  return scope.includeUnassigned
    ? sql`(${orgColumn} = ${scope.org} or ${orgColumn} = '')`
    : sql`${orgColumn} = ${scope.org}`;
}

/**
 * Kurum araması **sistem kapsamında** koşar. RLS altında isteğin kapsamıyla aransaydı
 * başka kurumun çalışması hiç görünmez, "satır yok" sayılır ve `canAccessStudyLookup`
 * izin verirdi; `notifications` gibi politikasız tablolar böyle açık kalıyordu. Sonuç
 * yalnız erişim kararı içindir, yanıta konmaz.
 */
const lookupOrg = <T,>(query: () => Promise<T>): Promise<T> => withTenantScope(systemTenantScope(), query);

/**
 * Çalışmanın kurumu — **durum ayrımlı**: `yok` (satır yok) ile `hata` (şema
 * açılamadı / sorgu düştü) karıştırılmaz. Erişim kararı `hata` durumunda
 * **fail-closed** (bkz. `canAccessStudyLookup`).
 */
export async function studyOrgLookupById(studyId: number): Promise<OrgLookup> {
  if (!(await ensureTenantSchema())) return { status: "hata" };
  try {
    const rows = await lookupOrg(() => db.select({ org: studies.org }).from(studies).where(eq(studies.id, studyId)).limit(1));
    return rows[0] ? { status: "ok", org: rows[0].org, orgs: [rows[0].org] } : { status: "yok" };
  } catch (e) {
    markDbDown(e);
    return { status: "hata" };
  }
}

export async function studyOrgLookupByUid(studyUid: string): Promise<OrgLookup> {
  if (!(await ensureTenantSchema())) return { status: "hata" };
  try {
    // `(org, study_uid)` benzersiz: aynı UID birden çok kurumda bulunabilir.
    // Erişim kararı "herhangi biri kapsamımda mı?" olmalı → tüm kurumlar döner.
    // Sınır konmaz: onuncudan sonraki kurumun kullanıcısı kendi çalışmasını açamazdı.
    const rows = await lookupOrg(() => db.selectDistinct({ org: studies.org }).from(studies).where(eq(studies.studyUid, studyUid)));
    if (rows.length === 0) return { status: "yok" };
    const orgs = rows.map((r) => r.org);
    return { status: "ok", org: orgs[0]!, orgs };
  } catch (e) {
    markDbDown(e);
    return { status: "hata" };
  }
}

/** Çalışmanın kurumu (id ile) — yoksa/okunamazsa `null`. Erişim kararı için KULLANMA. */
export async function studyOrgOf(studyId: number): Promise<string | null> {
  const l = await studyOrgLookupById(studyId);
  return l.status === "ok" ? l.org : null;
}

/** Çalışmanın kurumu (UID ile) — yoksa/okunamazsa `null`. Erişim kararı için KULLANMA. */
export async function studyOrgOfUid(studyUid: string): Promise<string | null> {
  const l = await studyOrgLookupByUid(studyUid);
  return l.status === "ok" ? l.org : null;
}

/**
 * `notifications` sorgusu için kapsam koşulu.
 *
 * Bildirimler kurum sütunu taşımaz; bağları `study_uid` üzerindendir. İzolasyon
 * açıkken yalnız erişilebilir çalışmaların bildirimleri döner. `study_uid` boş
 * olanlar sistem/genel bildirim sayılır (ör. "kanal gönderilemedi") ve görünür
 * kalır — içlerinde hasta kimliği yoktur.
 */
export function notificationScopeCondition(scope: TenantScope): SQL | undefined {
  if (scope.mode === "tum") return undefined;
  if (scope.mode === "yok") return sql`false`;
  const orgs = scope.includeUnassigned ? sql`(s.org = ${scope.org} or s.org = '')` : sql`s.org = ${scope.org}`;
  return sql`(${notifications.studyUid} = '' or exists (select 1 from studies s where s.study_uid = ${notifications.studyUid} and ${orgs}))`;
}

/**
 * Tek çalışmaya erişim kararı. İzolasyon kapalıyken **her zaman** `true`
 * (ek sorgu yapılmaz — tek kurumlu kurulumda maliyet sıfır).
 */
export async function canAccessStudyId(studyId: number, scope: TenantScope): Promise<boolean> {
  if (scope.mode === "tum") return true;
  return canAccessStudyLookup(scope, await studyOrgLookupById(studyId));
}

export async function canAccessStudyUid(studyUid: string, scope: TenantScope): Promise<boolean> {
  if (scope.mode === "tum") return true;
  return canAccessStudyLookup(scope, await studyOrgLookupByUid(studyUid));
}

/** Rapora erişim: raporun çalışması kapsamda mı? Rapor yoksa ya da okunamazsa `false`. */
export async function canAccessReportId(reportId: number, scope: TenantScope): Promise<boolean> {
  if (scope.mode === "tum") return true;
  if (scope.mode === "yok") return false;
  try {
    const rows = await db.select({ org: studies.org }).from(reports).innerJoin(studies, eq(reports.studyId, studies.id)).where(eq(reports.id, reportId)).limit(1);
    return rows.length > 0 && canSeeStudyOrg(scope, rows[0].org);
  } catch (e) {
    markDbDown(e);
    return false;
  }
}

/**
 * Çalışmaya kurum yazar. Yalnız **boş** kurumu doldurur (`adopt`): mevcut
 * kurumu sessizce değiştirmek yanlış kuruma taşımak olurdu. Yeniden atama
 * gerekirse açık bir yönetici işlemi olmalı (ayrı iş).
 */
export async function adoptStudyOrg(studyId: number, org: string): Promise<boolean> {
  if (!org) return false;
  if (!(await ensureTenantSchema())) return false;
  try {
    await db.execute(sql`update studies set org = ${org} where id = ${studyId} and org = ''`);
    return true;
  } catch (e) {
    markDbDown(e);
    return false;
  }
}

/** Test/kurulum: şema önbelleğini sıfırlar. */
export function resetTenantSchemaCache(): void {
  schemaReady = false;
}

/** Sağlık ekranı için: izolasyon açık mı, kaç atanmamış satır var? */
export async function tenantIsolationStatus(): Promise<{ enabled: boolean; fallback: string; unassigned: number | null }> {
  const cfg = tenantConfig();
  if (!(await ensureTenantSchema())) return { enabled: cfg.enabled, fallback: cfg.fallback, unassigned: null };
  try {
    const r = await db.execute<{ n: number }>(sql`select count(*)::int as n from studies where org = ''`);
    const rows = (Array.isArray(r) ? r : (r as { rows?: unknown[] }).rows ?? []) as { n?: number }[];
    return { enabled: cfg.enabled, fallback: cfg.fallback, unassigned: rows[0]?.n ?? 0 };
  } catch (e) {
    markDbDown(e);
    return { enabled: cfg.enabled, fallback: cfg.fallback, unassigned: null };
  }
}

