/**
 * Şema-DDL disiplini — "istek yolunda DDL" borcunu **görünür** tutar.
 *
 * Neden: birçok modül `ensure*()` içinde `CREATE TABLE IF NOT EXISTS`,
 * `ALTER TABLE ... IF NOT EXISTS`, `CREATE OR REPLACE FUNCTION` çalıştırıyor.
 * Postgres bu DDL'ler için **tablo sahibi** ister; nesne var olsa bile
 * `IF NOT EXISTS` yetki denetiminden geçmez ve `42501` döner.
 *
 * Ölçülen sonuç (RLS yazma testi): sahip olmayan uygulama rolu ile
 * `ensureTenantSchema` "şema yok" sanılıyor → çalışma yazımı 409, sonraki istek
 * 401; `ensureMembershipSchema` etkin kurumu boşaltıyordu; `audit` trigger'ı
 * her kayıt denemesinde patlıyordu.
 *
 * Kural: DDL **migration/sahip rolün** işidir. Bir modül istek yolunda DDL
 * çalıştırıyorsa ya
 *   (a) önce `canRunDdl()` ile yetkiyi sorar (ve daima kurulu şemayı varsayar), ya
 *   (b) `to_regclass` / `information_schema` / `pg_constraint` ile **önce ölçer**,
 *   (c) ya da aşağıdaki `BILINEN_BORC` listesinde **açıkça** yer alır.
 *
 * (c) listesi dürüstlük içindir: bu modüller TENANT_RLS=force açılmadan önce
 * düzeltilmeli. Yeni bir modül sessizce eklenemez — test kırmızı olur.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};

const DDL = /CREATE\s+(TABLE|INDEX|OR REPLACE FUNCTION|TRIGGER)|ALTER\s+TABLE\s+\S+\s+(ADD COLUMN|ENABLE|FORCE|NO FORCE|DISABLE)/i;
const GUARD = /canRunDdl\(|to_regclass|information_schema|pg_constraint|pg_trigger/;

/** Henüz guard'lanmamış modüller (RLS=force öncesi düzeltilecek). */
const BILINEN_BORC = new Set([
  "adtRepo.ts",
  "auditDeliveryRepo.ts",
  "batchImportRepo.ts",
  "cstoreRepo.ts",
  "dimseRepo.ts",
  "emailIdentityRepo.ts",
  "erasureSchema.ts",
  "ldapSchema.ts",
  "resultRepo.ts",
  "ssoSchema.ts",
  "stowQueueRepo.ts",
]);

// Yalnız istek yolundaki sunucu modülleri. `src/lib/tenantRlsSql.ts` politikayı
// **tanımlar** (DDL metni oradadır) ama çalıştırmaz: `db:rls` ve `tenantRls.ts`
// uygular — bu yüzden kapsam dışıdır.
const dirs = [join(process.cwd(), "src/lib/server")];
const files = new Set<string>();
for (const d of dirs) {
  for (const f of readdirSync(d)) if (f.endsWith(".ts")) files.add(join(d, f));
}

const unprotected: string[] = [];
const debt = new Set<string>();
for (const path of files) {
  const base = path.split("/").pop()!;
  const src = readFileSync(path, "utf8");
  if (!DDL.test(src)) continue;
  if (GUARD.test(src)) continue;
  if (BILINEN_BORC.has(base)) { debt.add(base); continue; }
  unprotected.push(base);
}

ok(unprotected.length === 0, `istek yolunda DDL çalıştıran her modül korumalı ya da bilinen borçta (korumasız: ${unprotected.join(", ") || "yok"})`);
ok(debt.size > 0, `bilinen borç listesi hâlâ kullanılıyor (${debt.size} modül) — düzeltildikçe listeden düşürün`);
// Liste bayatlamasın: borç sayılan bir modül artık guard'lıysa listeden çıkarılmalı.
const stale = [...BILINEN_BORC].filter((b) => !debt.has(b) && !files.has(join(process.cwd(), "src/lib/server", b)));
ok(stale.length === 0, `borç listesinde var olmayan dosya yok (${stale.join(", ") || "yok"})`);

// Kritik iki modül guard'lı olmalı: klinik yazma yolu ve denetim kaydı.
for (const [file, why] of [
  ["tenantRepo.ts", "çalışma/rapor şeması (yazma yolunun ilk adımı)"],
  ["audit.ts", "audit_logs append-only trigger'ı"],
] as const) {
  const src = readFileSync(join(process.cwd(), "src/lib/server", file), "utf8");
  ok(GUARD.test(src), `${file}: ${why} için önce ölçüm/guard var`);
}

if (failed > 0) { console.error(`\n${failed} test başarısız`); process.exit(1); }
console.log("\nŞema-DDL disiplini testleri geçti");
process.exit(0);
