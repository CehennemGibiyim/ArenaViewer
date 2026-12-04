/**
 * Açılış rol denetimi — RLS'i **gerçekten** zorlayan bir bağlantı mı?
 *
 * Neden: `TENANT_RLS=force` politikayı kurar, ama bağlantı rolü süper kullanıcı
 * ya da `BYPASSRLS` ise Postgres politikayı **atlar** ve izolasyon sessizce
 * kaybolur. Panel bunu "uyarı" olarak gösteriyordu; üretimde bu bir *kabul
 * edilemez* durumdur.
 *
 * İki kademe:
 *  - Varsayılan: açılışta **kritik** günlük satırı yazılır (davranış değişmez).
 *  - `RLS_STRICT_START=1`: bu durumda süreç **başlamayı reddeder** (açılış
 *    hatası) — "sessizce korumasız çalışma" yerine açık hata.
 */
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { tenantRlsMode } from "@/lib/tenantRlsSql";

export interface AppRoleFacts {
  role: string;
  superuser: boolean;
  bypassRls: boolean;
  /** `studies`/`reports`/`study_state` tablolarının sahibi mi? */
  ownsTenantTables: boolean;
  /** Üç kurum tablosunda RLS hem açık hem `FORCE` mı? */
  rlsForced: boolean;
}

export type RoleLevel = "ok" | "bilgi" | "uyari" | "kritik";

export interface RoleVerdict {
  level: RoleLevel;
  /** Tek satır özet (günlük/panel). */
  summary: string;
  /** Ne yapılmalı. */
  hint: string;
  /** Bağlantı rolü politikayı fiilen atlıyor mu? */
  bypassed: boolean;
  /** `RLS_STRICT_START=1` iken açılış reddedilmeli mi? */
  refuseStart: boolean;
}

/**
 * Rol gerçeklerini okuyan **tek** SQL. Testler aynı metni sahip olmayan bir
 * rolle çalıştırır (SQL kopyası yok).
 */
export const APP_ROLE_SQL = `
  select current_user as role,
         (select rolsuper from pg_roles where rolname = current_user) as superuser,
         (select rolbypassrls from pg_roles where rolname = current_user) as bypass_rls,
         exists (
           select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public' and c.relname in ('studies','reports','study_state')
              and c.relowner = (select oid from pg_roles where rolname = current_user)
         ) as owns_tenant_tables,
         coalesce((
           select bool_and(c.relrowsecurity and c.relforcerowsecurity)
             from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public' and c.relname in ('studies','reports','study_state')
         ), false) as rls_forced`;

/** Veritabanından rol gerçeklerini okur (okunamazsa `null`). */
export async function inspectAppRole(
  run: (query: string) => Promise<unknown> = (query) => db.execute(sql.raw(query)),
): Promise<AppRoleFacts | null> {
  try {
    const res = (await run(APP_ROLE_SQL)) as { rows?: Record<string, unknown>[] };
    const row = (res.rows ?? [])[0];
    if (!row) return null;
    return {
      role: String(row.role ?? ""),
      superuser: row.superuser === true,
      bypassRls: row.bypass_rls === true,
      ownsTenantTables: row.owns_tenant_tables === true,
      rlsForced: row.rls_forced === true,
    };
  } catch {
    return null;
  }
}

/**
 * Gerçekleri yoruma çevirir (saf; test edilebilir).
 *
 * `FORCE` açıkken tablo sahibi **atlamaz** (Postgres kuralı); bu yüzden atlama
 * yalnız süper kullanıcı / `BYPASSRLS` ya da `FORCE` kapalıyken olur.
 */
export function assessAppRole(
  facts: AppRoleFacts | null,
  env: NodeJS.ProcessEnv = process.env,
): RoleVerdict {
  const strict = ["1", "true", "evet", "acik"].includes((env.RLS_STRICT_START ?? "").trim().toLowerCase());
  const mode = tenantRlsMode(env);

  if (!facts) {
    return {
      level: "uyari",
      summary: "bağlantı rolü okunamadı",
      hint: "Veritabanına erişilemedi; RLS'in zorlandığı doğrulanamadı.",
      bypassed: false,
      refuseStart: strict,
    };
  }

  if (mode !== "zorla") {
    const why =
      mode === "politika"
        ? "RLS politikası var ama FORCE yok: tablo sahibi rol politikayı atlar."
        : "TENANT_RLS kapalı: satır düzeyi garanti yok, izolasyon uygulama katmanında.";
    const risky = mode === "politika" && facts.ownsTenantTables;
    return {
      level: risky ? "uyari" : "bilgi",
      summary: `${facts.role}: ${why}`,
      hint: "Üretimde TENANT_RLS=force + tablo sahibi olmayan rol (ya da BYPASSRLS'siz rol) kullanın.",
      bypassed: risky || facts.superuser,
      // Katı kip "zorlanmış RLS" ister: kapalıysa yine de başlamayı reddet.
      refuseStart: strict,
    };
  }

  // Postgres kuralı: FORCE **yalnız tablo sahibi** için gereklidir. Sahip olmayan
  // ve BYPASSRLS'siz bir rol FORCE olmadan da politikaya tabidir. Bu yüzden
  // "FORCE yok" tek başına izolasyon kaybı DEĞİLDİR; sahiplikle birlikte olmalı.
  // (Bu ayrım olmadan `db:rls:check` "etkin" derken açılış denetimi "kritik"
  // diyordu — ölçüldü, tutarsızlık kapatıldı.)
  const bypassed = facts.superuser || facts.bypassRls || (facts.ownsTenantTables && !facts.rlsForced);
  if (bypassed) {
    const cause = facts.superuser
      ? "süper kullanıcı (RLS her zaman atlanır)"
      : facts.bypassRls
        ? "BYPASSRLS yetkisi (RLS her zaman atlanır)"
        : "tablo sahibisiniz ve FORCE yok (sahip politikayı atlar)";
    return {
      level: "kritik",
      summary: `${facts.role}: ${cause} — RLS zorlanmıyor`,
      hint: "Uygulama bağlantısını tablo sahibi olmayan, BYPASSRLS'siz rolle yapın (docs/KURUM_IZOLASYONU.md §6). Zorunlu kılmak için RLS_STRICT_START=1.",
      bypassed: true,
      refuseStart: strict,
    };
  }

  return {
    level: "ok",
    summary: facts.rlsForced
      ? `${facts.role}: RLS zorlanıyor (FORCE, atlayan yetki yok)`
      : `${facts.role}: RLS uygulanıyor (sahip değil; FORCE kapalı — önerilir)`,
    hint: facts.rlsForced
      ? "Kapsam yazılmadığında kurum tabloları boş döner; başka kurum adına yazma reddedilir."
      : "Tablo sahibi olmadığınız için politika yine uygulanır; rol bir gün sahip olursa FORCE şart — `TENANT_RLS=force npm run db:rls` ile kurun.",
    bypassed: false,
    refuseStart: false,
  };
}

/**
 * Açılışta çağrılır: günlüğe yazar, `RLS_STRICT_START=1` ise hata fırlatır
 * (süreç başlamaz).
 */
export async function enforceAppRole(env: NodeJS.ProcessEnv = process.env): Promise<RoleVerdict> {
  const verdict = assessAppRole(await inspectAppRole(), env);
  if (verdict.level === "kritik") {
    const { log } = await import("@/lib/server/log");
    log().error("db-role", `${verdict.summary}. ${verdict.hint}`);
  }
  if (verdict.refuseStart && verdict.level !== "ok") {
    throw new Error(
      `RLS_STRICT_START=1: ${verdict.summary}. ${verdict.hint} ` +
        "(Bu koruma bilinçli: korumasız başlamak yerine açık hata.)",
    );
  }
  return verdict;
}
