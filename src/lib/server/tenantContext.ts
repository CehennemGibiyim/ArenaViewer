/**
 * Kurum kapsamı — bağlantı düzeyi GUC'u (RLS hazırlığı, 1. adım).
 *
 * Neden: RLS politikaları ancak her sorgunun **kapsamı bildiği** bir bağlantıda
 * çalışabilir. Bu modül kapsamı `AsyncLocalStorage` ile taşır ve her bağlantı
 * havuzdan alınırken Postgres oturum değişkenlerini (`app.org`, `app.mode`,
 * `app.include_unassigned`) **o istek için** kurar. Bağlantı havuza dönerken
 * değişkenler temizlenir: havuzdan kiralanan bir bağlantı bir önceki isteğin
 * kurumunu **taşımaz**.
 *
 * Ölçüm: `pool.query` sarmalanır; kapsam içinde mi dışında mı çalıştığı sayılır.
 * Amaç, RLS'i açmadan önce **hangi yolların kapsamsız kaldığını görmek**. Bugün
 * (bu dilimde) politikalar YOK — yani kapsamsız sorgu bir güvenlik açığı değil,
 * RLS geçişinde kapatılacak bir borçtur; panel bunu olduğu gibi gösterir.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { Pool } from "pg";
import type { TenantScope } from "@/lib/tenant";

/** Bağlantıya yazılan kapsam (saf karar; test edilebilir). */
export interface TenantGuc {
  /** `tum` = izolasyon kapalı (politika ileride her satıra izin verir). */
  mode: "tum" | "org" | "yok";
  /** Normalize edilmiş kurum kodu; `tum`/`yok` için boş. */
  org: string;
  /** Geçiş döneminde `org = ''` satırları da görünür mü. */
  includeUnassigned: boolean;
}

export function tenantGuc(scope: TenantScope): TenantGuc {
  if (scope.mode === "tum") return { mode: "tum", org: "", includeUnassigned: false };
  if (scope.mode === "yok") return { mode: "yok", org: "", includeUnassigned: false };
  return { mode: "org", org: scope.org, includeUnassigned: scope.includeUnassigned };
}

/** Denetim/günlük için kısa etiket: `global` | `org:<kod>[+atanmamis]` | `kapsam-yok`. */
export function tenantGucLabel(g: TenantGuc): string {
  if (g.mode === "tum") return "global";
  if (g.mode === "yok") return "kapsam-yok";
  return `org:${g.org}${g.includeUnassigned ? "+atanmamis" : ""}`;
}

/**
 * Paylaşılan durum **`globalThis` üzerinde** tutulur.
 *
 * Neden: Next.js/Turbopack her rota demeti için modülü ayrı örnekleyebiliyor;
 * örnek başına `AsyncLocalStorage`/sayaç tutulursa kapsam bir demette yazılıp
 * başka demette okunamaz (havuz kancası bir örnekte, `withTenantScope` diğerinde
 * kalır — canlı sunucuda ölçtük). Havuzun kendisi de bu desenle paylaşılıyor
 * (`src/db/index.ts` → `globalForDb`).
 */
interface TenantCtxGlobal {
  als: AsyncLocalStorage<TenantGuc>;
  stats: TenantGucStats;
  installed: WeakSet<Pool>;
}

const G = globalThis as typeof globalThis & { __avTenantCtx?: TenantCtxGlobal };
if (!G.__avTenantCtx) {
  G.__avTenantCtx = { als: new AsyncLocalStorage<TenantGuc>(), stats: { scoped: 0, unscoped: 0, gucSets: 0, gucErrors: 0 }, installed: new WeakSet<Pool>() };
}
const ctx = G.__avTenantCtx;
const als = ctx.als;

/** Verilen kapsamı bu asenkron çağrı ağacı için etkinleştirir (iç içe geçebilir). */
export function withTenantScope<T>(scope: TenantScope, fn: () => Promise<T>): Promise<T> {
  return als.run(tenantGuc(scope), fn);
}

/** Şu anki kapsam; kapsam dışında `undefined` (RLS sonrası bu "hiç satır" demek olacak). */
export function currentTenantGuc(): TenantGuc | undefined {
  return als.getStore();
}

export interface TenantGucStats {
  /** Kapsam içinde çalışan sorgu sayısı. */
  scoped: number;
  /** Kapsam bildirilmeden çalışan sorgu sayısı (RLS sonrası bunlar boş dönerdi). */
  unscoped: number;
  /** Bağlantıya yazılan kapsam sayısı (havuzdan alım). */
  gucSets: number;
  /** Kapsam yazılamayan bağlantı sayısı (bağlantı düşmüş olabilir). */
  gucErrors: number;
}

const stats: TenantGucStats = ctx.stats;

export function tenantGucStats(): Readonly<TenantGucStats> {
  return { ...stats };
}

/** Yalnız testler/ölçüm için. */
export function resetTenantGucStats(): void {
  stats.scoped = 0;
  stats.unscoped = 0;
  stats.gucSets = 0;
  stats.gucErrors = 0;
}

const SQL_SET = `select set_config('app.org', $1, false) as org,
                        set_config('app.mode', $2, false) as mode,
                        set_config('app.include_unassigned', $3, false) as inc`;

const installed = ctx.installed;

/**
 * Havuz kancalarını kurar (idempotent).
 *
 * Yaklaşım: her bağlantının `query` metodu bir kez sarmalanır. Sorgudan önce
 * kapsam GUC'u **sırayla** yazılır (aynı bağlantıda kuyruk çakışması olmaz);
 * kapsam bir önceki sorguyla aynıysa tekrar yazılmaz. Kapsam boşsa boş yazılır,
 * böylece havuza dönen bağlantı eski kurumu taşımaz.
 */
export function installTenantGucHooks(pool: Pool): void {
  if (installed.has(pool)) return;
  installed.add(pool);

  pool.on("connect", (client) => {
    const original = client.query.bind(client) as (...args: unknown[]) => unknown;
    let lastKey: string | null = null;

    const writeGuc = (): Promise<unknown> => {
      const g = als.getStore();
      lastKey = g ? `${g.mode}|${g.org}|${g.includeUnassigned ? "1" : "0"}` : "";
      return (original(SQL_SET, [g?.org ?? "", g?.mode ?? "", g?.includeUnassigned ? "1" : ""]) as Promise<unknown>).then(
        () => { stats.gucSets++; },
        () => { /* bağlantı düşmüşse sorgu yolu zaten hata verir */ },
      );
    };

    (client as unknown as { query: (...args: unknown[]) => unknown }).query = (...args: unknown[]) => {
      const g = als.getStore();
      const key = g ? `${g.mode}|${g.org}|${g.includeUnassigned ? "1" : "0"}` : "";
      if (key === lastKey) return original(...args);
      const cb = typeof args[args.length - 1] === "function" ? (args[args.length - 1] as (e: unknown, r?: unknown) => void) : null;
      const chain = writeGuc().then(() => original(...args));
      if (cb) {
        chain.then(() => { /* geri çağrı `original` içinde çalıştı */ }, (e) => cb(e));
        return undefined;
      }
      return chain;
    };
  });

  const originalPoolQuery = pool.query.bind(pool) as (...args: unknown[]) => unknown;
  (pool as unknown as { query: (...args: unknown[]) => unknown }).query = (...args: unknown[]) => {
    if (als.getStore()) stats.scoped++;
    else stats.unscoped++;
    return originalPoolQuery(...args);
  };
}

/** Testlerde kancaların takılı olup olmadığını anlamak için. */
export function tenantGucHooksInstalled(pool: Pool): boolean {
  return installed.has(pool);
}
