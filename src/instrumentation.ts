/**
 * Süreç açılış kancası (Next.js `instrumentation`).
 *
 * g-webhard: paylaşılan hız sınırı deposunu **açılışta** kurar. Edge çalışma
 * zamanında `node:net` yok; orada kurulum atlanır ve proxy bellek yolunu
 * kullanır (bkz. `src/lib/webSecurity.ts` → `rateHit`).
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { installRateStore } = await import("./lib/rateStoreRuntime");
  const result = installRateStore();
  const { log } = await import("./lib/server/log");
  if (result.warning) log().warn("rate-store", result.warning);
  log().info("rate-store", `${result.kind}: ${result.detail}`);

  // Kurum bütünlüğü (reports.org + bileşik FK + trigger): `drizzle-kit push`
  // şemada tanımlı olmayan kısıtları düşürebildiği için açılışta geri kurulur.
  if (process.env.DATABASE_URL) {
    try {
      const { ensureTenantSchema } = await import("./lib/server/tenantRepo");
      const okSchema = await ensureTenantSchema();
      log().info("tenant", okSchema
        ? "kurum şeması hazır (reports.org + bileşik FK + trigger)"
        : "kurum şeması kurulamadı (erişim ya da yetki?)");

      // RLS (3. adım): TENANT_RLS kapalıysa hiçbir şey yapılmaz — varsayılan
      // bilinçli olarak kapalı, çünkü kapsamı bildirmeyen yollar boş döner.
      // r-link: `reports.finding_links` sütunu — eski kurulumlarda `drizzle push`
      // çalıştırılmadan rapor okuma düşmesin diye açılışta hazırlanır.
      const { ensureReportLinksColumn } = await import("./lib/server/reportLinksRepo");
      await ensureReportLinksColumn();

      // f-prefs: kurum düzeyi tercih politikası tablosu (yönetici varsayılanları).
      const { ensureOrgPolicyTable } = await import("./lib/server/orgPolicyRepo");
      await ensureOrgPolicyTable();

      const { ensureTenantRls } = await import("./lib/server/tenantRls");
      const rls = await ensureTenantRls();
      if (rls.applied) {
        const missing = rls.missing.length ? `; henüz yok: ${rls.missing.length} tablo` : "";
        log().info("tenant", `RLS politikası kuruldu (${rls.mode}: ${rls.tables.length} tablo${missing})`);
      }
      else if (rls.error) log().warn("tenant", `RLS politikası kurulamadı: ${rls.error}`);
      else log().info("tenant", "RLS kapalı (TENANT_RLS boş) — garanti uygulama katmanında");
    } catch (e) {
      log().warn("tenant", `kurum şeması kurulumu atlandı: ${e instanceof Error ? e.message : String(e)}`);
    }
  } else {
    log().info("tenant", "DATABASE_URL yok — kurum şeması kurulumu atlandı");
  }

  // RLS'i **gerçekten** zorlayan bir bağlantı mı? Süper kullanıcı/BYPASSRLS
  // politikayı atlar; `RLS_STRICT_START=1` ise bu durumda açılış reddedilir.
  if (process.env.DATABASE_URL) {
    try {
      const { enforceAppRole } = await import("./lib/server/startupGuard");
      const verdict = await enforceAppRole();
      log().info("db-role", verdict.summary);
    } catch (e) {
      // Katı kip bilinçli olarak açılışı durdurur; diğer hatalar yalnız uyarıdır.
      if (process.env.RLS_STRICT_START) throw e;
      log().warn("db-role", `rol denetimi atlandı: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // g-kms: harici KMS varsa halka **sarmalanmış** anahtarlardan kurulur (KEK
  // uygulamaya gelmez). Çözme/imza hatası sessiz kalmaz; `KMS_STRICT_START=1`
  // ise açılış durur (yanlış anahtarla şifreleme veri kaybı riskidir).
  try {
    const { kmsConfig, initKeyringFromKms } = await import("./lib/server/kmsKeyring");
    if (kmsConfig()) {
      const r = await initKeyringFromKms();
      if (r.ok) log().info("kms", `anahtar halkası harici KMS'ten kuruldu (${r.provider}, ${r.kids.length} anahtar)`);
      else {
        const msg = `KMS anahtar sarmalama çözülemedi: ${r.error ?? "bilinmeyen hata"}`;
        if (process.env.KMS_STRICT_START === "1") throw new Error(msg);
        log().error("kms", `${msg}. Şifreli kayıtlar okunamaz ve yazılamaz; 30 sn'de bir yeniden denenecek.`);
        // KMS uygulamadan sonra açılmış olabilir: halka kurulana kadar denenir.
        const retry = setInterval(async () => {
          const again = await initKeyringFromKms().catch(() => null);
          if (!again?.ok) return;
          clearInterval(retry);
          log().info("kms", `anahtar halkası harici KMS'ten kuruldu (${again.provider}, ${again.kids.length} anahtar)`);
        }, 30_000);
        retry.unref();
      }
    }
  } catch (e) {
    if (process.env.KMS_STRICT_START === "1") throw e;
    log().warn("kms", `KMS kurulumu atlandı: ${e instanceof Error ? e.message : String(e)}`);
  }

  // w-audit: SIEM kuyruğu yönetici düğmesini beklemeden boşalır.
  if (process.env.DATABASE_URL && (process.env.AUDIT_SIEM_URL ?? "").trim()) {
    const { startDeliveryTimer } = await import("./lib/server/auditDeliveryRepo");
    startDeliveryTimer();
    log().info("audit", "SIEM teslimatı etkin: kuyruk 30 sn'de bir gönderilir");
  }

  // w-audit: üretimde demo modu sessiz kalmamalı. Davranış değişmez, uyarı yazılır.
  const { authPosture } = await import("./lib/authPosture");
  const posture = authPosture(process.env);
  if (posture.level === "kritik") {
    log().warn("auth-posture", posture.summary + " " + posture.hint);
  } else if (posture.level === "uyari") {
    log().info("auth-posture", posture.summary);
  }
}
