/**
 * Kimlik duruşu testi (w-audit).
 *
 * Neden: `AUTH_MODE` tanımsızken uygulama **demo** modundadır ve oturumsuz
 * herkes yönetici yetkisiyle çalışır. Üretimde bu durum sessiz kalmamalı.
 * Testler kararı (mod, zorlama, risk düzeyi, yazım hatası) doğrular.
 */
import { authPosture, envFlag, parseAuthMode } from "../src/lib/authPosture";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};
const eq = (a: unknown, b: unknown, msg: string) => ok(JSON.stringify(a) === JSON.stringify(b), `${msg} (gelen ${JSON.stringify(a)})`);

// ── AUTH_MODE okuma ────────────────────────────────────────────────────────
{
  eq(parseAuthMode({}).mode, "demo", "tanımsız AUTH_MODE → demo");
  eq(parseAuthMode({ AUTH_MODE: "hesap" }).mode, "hesap", "AUTH_MODE=hesap → hesap");
  eq(parseAuthMode({ AUTH_MODE: " Hesap " }).mode, "hesap", "büyük harf/boşluk normalize edilir (önce sessizce demo'ya düşüyordu)");
  eq(parseAuthMode({ AUTH_MODE: "HESAP" }).mode, "hesap", "HESAP → hesap");
  eq(parseAuthMode({ AUTH_MODE: "hesapp" }).configError !== null, true, "yazım hatası configError olarak raporlanır");
  eq(parseAuthMode({ AUTH_MODE: "hesapp" }).mode, "demo", "tanınmayan değer demo sayılır (davranış değişmez, görünür olur)");
  eq(parseAuthMode({ AUTH_MODE: "demo" }).configError, null, "açık 'demo' hata değil");
}

// ── Bayrak okuma ───────────────────────────────────────────────────────────
{
  for (const v of ["1", "true", "on", "evet", "açık"]) ok(envFlag(v), `REQUIRE_ACCOUNT_AUTH=${v} açık sayılır`);
  for (const v of ["", "0", "false", "hayir"]) ok(!envFlag(v), `REQUIRE_ACCOUNT_AUTH=${JSON.stringify(v)} kapalı`);
}

// ── Duruş: geliştirme ─────────────────────────────────────────────────────
{
  const p = authPosture({ NODE_ENV: "development" });
  eq(p.level, "uyari", "geliştirmede demo → uyari (kritik değil)");
  eq(p.requiresSession, false, "geliştirmede oturum zorunlu değil (demo akışı korunur)");
  ok(p.anonymousAllowed, "geliştirmede anonim kullanım açık");
  ok(p.hint.includes("AUTH_MODE=hesap"), "öneri AUTH_MODE=hesap veriyor");
}

// ── Duruş: üretim ─────────────────────────────────────────────────────────
{
  const demo = authPosture({ NODE_ENV: "production" });
  eq(demo.level, "kritik", "üretimde demo → kritik (sağlık ekranında görünür)");
  eq(demo.summary.includes("ÜRETİMDE DEMO"), true, "özet riski açıkça söyler");
  eq(demo.requiresSession, false, "üretimde demo tek başına davranışı DEĞİŞTİRMEZ (kurulum kilitlenmez)");

  const enforced = authPosture({ NODE_ENV: "production", REQUIRE_ACCOUNT_AUTH: "1" });
  eq(enforced.requiresSession, true, "REQUIRE_ACCOUNT_AUTH=1 anonim oturumu kapatır");
  eq(enforced.anonymousAllowed, false, "anonim kullanım kapalı");
  eq(enforced.level, "kritik", "zorlama modu demo olduğu için yine kritik: politika AUTH_MODE ile belirtilmeli");

  const account = authPosture({ NODE_ENV: "production", AUTH_MODE: "hesap" });
  eq(account.level, "ok", "üretimde hesap modu → ok");
  eq(account.requiresSession, true, "hesap modunda oturum zorunlu");

  const typo = authPosture({ NODE_ENV: "production", AUTH_MODE: "hesapp" });
  eq(typo.level, "kritik", "yazım hatası kritik");
  ok(typo.configError?.includes("hesapp") === true, "hata mesajı ham değeri taşır");
}

// ── Duruş: hesap + zorlama birlikte ───────────────────────────────────────
{
  const p = authPosture({ AUTH_MODE: "hesap", REQUIRE_ACCOUNT_AUTH: "true" });
  eq(p.level, "ok", "hesap modu + zorlama → ok");
  eq(p.mode, "hesap", "mod hesap");
  eq(p.enforced, true, "zorlama işaretli");
}

// ── Sınır: modül üretimde demo'yu zorla kapatmaz ──────────────────────────
{
  // Bu bilinçli bir karardır: davranışı değiştirmek mevcut kurulumları kilitler;
  // görünürlük + REQUIRE_ACCOUNT_AUTH ile isteğe bağlı sertleştirme sunulur.
  const p = authPosture({ NODE_ENV: "production" });
  eq(p.level, "kritik", "risk görünür");
  eq(p.requiresSession, false, "ama varsayılan davranış korunur");
}

if (failed > 0) {
  console.error(`\n${failed} kimlik duruşu testi başarısız`);
  process.exit(1);
}
console.log("\nKimlik duruşu (w-audit) testleri geçti");
