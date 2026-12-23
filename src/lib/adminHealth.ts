/**
 * Yönetim → **Sistem sağlığı** ve **Yedekleme** sekmelerinin saf hesaplama katmanı.
 *
 * Neden ayrı dosya: bu mantık tarayıcıda (React) ve Node testlerinde aynı şekilde
 * çalışmalı. Sır değeri asla döndürülmez; yalnız \"tanımlı / tanımsız\" bilgisi ve
 * öneri metni üretilir. Sahte değer üretilmez: okunamayan metrik `null` olarak
 * işaretlenir, tahmin edilmez.
 */

// ───────────────────────── Ortam (env) denetimi ─────────────────────────

import { authPosture } from "@/lib/authPosture";

export type CheckLevel = "ok" | "uyari" | "kritik" | "bilgi";

export interface EnvCheck {
  id: string;
  label: string;
  level: CheckLevel;
  /** Kısa durum metni (değer değil, \"tanımlı\" gibi). */
  value: string;
  /** Ne yapmalı / neden önemli. */
  hint: string;
  /** Depoda karşılık gelen belge (varsa). */
  doc?: string;
}

/** Yönetim ekranının gördüğü ortam özeti (sunucuda `process.env`ten üretilir). */
/**
 * Kurum bütünlüğünün **şema** durumu (canlı veritabanından okunur).
 *
 * `null` = okunamadı (DB yok/erişilemiyor). Uydurma değer yazılmaz: panelde
 * "okunamadı" görünür, "kurulu" denmez.
 */
/** RLS teşhisi (canlı katalogdan; `tenantRls.ts` doldurur). */
export interface TenantRlsSnapshot {
  mode: "kapali" | "politika" | "zorla";
  currentUser: string;
  superuser: boolean;
  /** Rol düzeyinde `BYPASSRLS` (politika her zaman atlanır). */
  bypassRls?: boolean;
  tables: { table: string; enabled: boolean; forced: boolean; policy: boolean; owner: string }[];
  /** Henüz oluşmamış (çalışma anında açılan) kapsam tabloları. */
  missingTables?: string[];
  /** Kapsanan tablo sayısı / beklenen. */
  coverage?: { expected: number; present: number; covered: number };
  /** Bağlantı rolü politikayı fiilen atlıyor (süper kullanıcı ya da sahip+FORCE yok). */
  bypassed: boolean;
}

export interface TenantIntegritySnapshot {
  column: boolean;
  foreignKey: boolean;
  trigger: boolean;
  uniqueStudyIdx: boolean;
  /** `org` çalışmasıyla uyuşmayan rapor satırı sayısı (0 olmalı). */
  mismatched: number;
}

/**
 * Bağlantı düzeyinde kurum kapsamı ölçümü (RLS hazırlığı).
 *
 * `scoped`: kapsam bildirilerek çalışan sorgular, `unscoped`: kapsamsız
 * çalışanlar. RLS açıldığında kapsamsız sorgular **boş sonuç** döndürür; bu
 * yüzden sayı sıfıra inmeden RLS açılmamalı. Sayaçlar süreç ömrü boyuncadır.
 */
export interface TenantGucSnapshot {
  scoped: number;
  unscoped: number;
  /** Kapsamsız **kurum tablosu** (`studies`/`reports`) sorgusu — RLS için asıl ölçüt. */
  unscopedTenant: number;
  gucSets: number;
}

/** Canlı sonda sonucu: kapsam yazıldı mı ve bağlantıdan geri okunabildi mi. */
export interface TenantGucProbe {
  ok: boolean;
  value?: string;
  error?: string;
}

export function tenantGucCheck(s: TenantGucSnapshot | null, probe?: TenantGucProbe): EnvCheck {
  const doc = "docs/KURUM_IZOLASYONU.md";
  const id = "tenant-scope";
  const label = "Kurum kapsamı (bağlantı GUC'u)";
  if (probe && !probe.ok) {
    return {
      id, label, level: "uyari", value: "sonda başarısız",
      hint: `Kapsam yazıldı ama bağlantıdan geri okunamadı (${probe.error ?? `gelen: ${probe.value ?? "boş"}`}). Kanca kurulu değil ya da modül örnekleri paylaşmıyor.`,
      doc,
    };
  }
  if (!s) {
    return { id, label, level: "bilgi", value: "ölçüm yok", hint: "Bağlantı kancası kurulmadı; kapsam ölçülemiyor.", doc };
  }
  if (s.scoped + s.unscoped === 0) {
    return { id, label, level: "bilgi", value: "henüz sorgu yok", hint: "Bu süreçte ölçülecek sorgu çalışmadı; sayı süreç ömrü boyunca birikir.", doc };
  }
  if (s.unscopedTenant > 0) {
    return {
      id, label, level: "uyari",
      value: `${s.unscopedTenant} kurum tablosu sorgusu kapsamsız`,
      hint: `Toplam ${s.scoped} kapsamlı / ${s.unscoped} kapsamsız sorgu. Oturum açılışı (users/oturum/üyelik) kapsamdan önce çalışır ve kurumla sınırlanmaz; kurum tablolarına kapsamsız dokunan yol kaldıysa RLS açıldığında boş döner.`,
      doc,
    };
  }
  return {
    id, label, level: "ok", value: `${s.scoped} kapsamlı sorgu — kurum tablolarında kapsamsız yok`,
    hint: "Tüm kurum tablosu sorguları bağlantı kapsamıyla çalıştı; RLS politikaları açılabilir (kalan adımlar belgede).",
    doc,
  };
}

/**
 * Yönetim → Sistem sağlığı satırı: satır düzeyi güvenlik (RLS).
 *
 * Dürüstlük kuralı: politika **yoksa** "ok" denmez — "kapalı" denir ve garanti
 * hâlâ uygulama katmanında olduğu yazılır. Politika varsa ama bağlantı rolü
 * onu atlıyorsa (süper kullanıcı / FORCE'suz sahip) bu da açıkça uyarıdır.
 */
export function tenantRlsCheck(s: TenantRlsSnapshot | null): EnvCheck {
  const doc = "docs/KURUM_IZOLASYONU.md";
  const id = "tenant-rls";
  const label = "Satır düzeyi güvenlik (RLS)";
  if (!s) {
    return {
      id, label, level: "uyari", value: "okunamadı",
      hint: "Veritabanına erişilemedi; politika ve zorlama durumu doğrulanamadı.",
      doc,
    };
  }
  const anyOpen = s.tables.some((t) => t.policy || t.enabled);
  if (s.mode === "kapali") {
    if (anyOpen) {
      return {
        id, label, level: "uyari",
        value: `TENANT_RLS kapalı ama tabloda politika açık (${s.tables.filter((t) => t.enabled || t.policy).map((t) => t.table).join(", ")})`,
        hint: "Politika dışarıdan açılmış. Kapsamı bildirmeyen yollar bu durumda boş döner; bayrağı açın ya da politikayı bilinçli kaldırın.",
        doc,
      };
    }
    return {
      id, label, level: "bilgi", value: "kapalı — garanti uygulama katmanında",
      hint: "Kapsam tüm uçlarda bağlantıya bildiriliyor ama zorlayan politika yok — garanti uygulama katmanında. Açmak için TENANT_RLS=on (önce birkaç gün gözlem), zorlamak için TENANT_RLS=force.",
      doc,
    };
  }
  const missing = s.tables.filter((t) => !t.policy).map((t) => `${t.table} politikası`);
  const notEnabled = s.tables.filter((t) => t.policy && !t.enabled).map((t) => `${t.table} RLS kapalı`);
  // Tablo henüz oluşmadıysa politika da kurulamaz: bu "eksik" değil, "bekliyor".
  const pending = s.missingTables ?? [];
  if (missing.length || notEnabled.length) {
    return {
      id, label, level: "kritik",
      value: `eksik: ${[...missing, ...notEnabled].join(", ")}`,
      hint: "Açılışta otomatik kurulur; kalıcıysa veritabanı yetkilerini denetleyin (tablo sahibi olmayan rol gerekir).",
      doc,
    };
  }
  if (pending.length) {
    return {
      id, label, level: "uyari",
      value: `politika ${s.coverage?.covered ?? s.tables.length}/${s.coverage?.expected ?? s.tables.length} tabloda — ${pending.length} tablo henüz yok`,
      hint: `Çalışma anında oluşan tablolar (${pending.slice(0, 4).join(", ")}${pending.length > 4 ? "…" : ""}) ilk kullanımdan sonra politikasız kalır; açılışta/panelde yeniden kurulur (\`npm run db:rls\`).`,
      doc,
    };
  }
  if (s.bypassed) {
    // `FORCE` açıkken atlayan bir rol varsa bu bir **kritik** bulgudur: politika
    // kuruldu sanılır ama Postgres onu atlar (süper kullanıcı / BYPASSRLS).
    return {
      id, label, level: s.mode === "zorla" ? "kritik" : "uyari",
      value: `politika var ama bağlantı rolü atlıyor (${s.currentUser}${s.superuser ? ", süper kullanıcı" : s.bypassRls ? ", BYPASSRLS" : ""})`,
      hint: "Süper kullanıcı ve BYPASSRLS RLS'i her zaman atlar. Uygulama, tablo sahibi olmayan ayrı bir rolle bağlanmalı. Zorunlu kılmak için RLS_STRICT_START=1 (bu durumda açılış reddedilir).",
      doc,
    };
  }
  return {
    id, label, level: "ok",
    value: `etkin (${s.coverage ? `${s.coverage.covered}/${s.coverage.expected} tablo, ` : ""}${s.mode === "zorla" ? "FORCE" : "politika"}, rol: ${s.currentUser})`,
    hint: "Kapsam yazılmadığında kurum tabloları boş döner; başka kurum adına yazma da reddedilir. Eşleşmeyen her sorgu 4. adımdaki fail-closed testiyle kanıtlanır.",
    doc,
  };
}

/** Yönetim → Sistem sağlığı satırı: kurum bütünlüğü (saf, test edilebilir). */
export function tenantIntegrityCheck(t: TenantIntegritySnapshot | null): EnvCheck {
  const doc = "docs/KURUM_IZOLASYONU.md";
  if (!t) {
    return {
      id: "tenant-integrity", label: "Kurum bütünlüğü (şema)", level: "uyari", value: "okunamadı",
      hint: "Veritabanına erişilemedi; bileşik yabancı anahtar ve trigger doğrulanamadı.",
      doc,
    };
  }
  const missing = [
    !t.column && "reports.org sütunu",
    !t.foreignKey && "bileşik FK (org, study_id)",
    !t.trigger && "org trigger",
    !t.uniqueStudyIdx && "studies(org, id) benzersiz indeksi",
  ].filter(Boolean) as string[];
  if (missing.length) {
    return {
      id: "tenant-integrity", label: "Kurum bütünlüğü (şema)", level: "kritik",
      value: `eksik: ${missing.join(", ")}`,
      hint: "Açılışta otomatik kurulur; kalıcıysa veritabanı yetkilerini denetleyin (`drizzle-kit push` sonrası açılış gerekir).",
      doc,
    };
  }
  if (t.mismatched > 0) {
    return {
      id: "tenant-integrity", label: "Kurum bütünlüğü (şema)", level: "kritik",
      value: `${t.mismatched} rapor kurumuyla uyuşmuyor`,
      hint: "Backfill çalıştırılmalı (`ensureReportsTenantIntegrity`); veri bütünlüğü riski.",
      doc,
    };
  }
  return {
    id: "tenant-integrity", label: "Kurum bütünlüğü (şema)", level: "ok",
    value: "kurulu (org + bileşik FK + trigger)",
    hint: "Rapor kurumu çalışmadan türetilir, başka kurumun çalışmasına bağlanamaz. Şema bütünlüğü uygulama katmanında; satır düzeyi güvenlik ayrı satırda raporlanır ('Satır düzeyi güvenlik (RLS)') — etkinse veritabanı da zorlar.",
    doc,
  };
}

export interface EnvSnapshot {
  authMode: string;
  /** `REQUIRE_ACCOUNT_AUTH` (w-audit): anonim oturumu kapatır. */
  requireAccountAuth?: string;
  requireTls: string;
  hstsMaxAge: string;
  keySource: string;
  keyCount: number;
  databaseUrl: boolean;
  llmConfigured: boolean;
  metricsToken: boolean;
  auditSiemUrl: boolean;
  auditSyslogHost: boolean;
  storage: string;
  nodeEnv: string;
  appVersion: string;
  ingestApiKey: boolean;
  hisApiKey: boolean;
  requireTotpRoles: string;
  /** Kurumsal dizin (LDAP/AD): tanımlı mı, TLS zorunlu mu, şablon mu arama mı. */
  ldap?: { enabled: boolean; mode: "arama" | "sablon" | "yok"; tls: boolean; autoProvision: boolean };
  /** E-postayla parola sıfırlama: SMTP ve bağlantının yazılacağı dış adres (`APP_URL`). */
  resetMail?: { smtp: boolean; appUrl: boolean };
}

const yes = (v: boolean) => (v ? "tanımlı" : "tanımsız");

/**
 * Ortamı kural tabanlı değerlendirir. Hiçbir sır değeri okunmaz/yazılmaz.
 * `uyari` = çalışır ama üretimde açık; `kritik` = üretimde veri/kimlik riski.
 */
export function evaluateEnv(env: EnvSnapshot): EnvCheck[] {
  const prod = env.nodeEnv === "production";
  const tls = env.requireTls.trim().toLowerCase();
  const tlsOn = tls === "1" || tls === "true" || tls === "forward" || tls === "direct";
  const out: EnvCheck[] = [];

  // Kimlik duruşu tek kaynaktan (w-audit): mod, zorlama ve yazım hatası birlikte.
  const posture = authPosture({
    NODE_ENV: env.nodeEnv, AUTH_MODE: env.authMode, REQUIRE_ACCOUNT_AUTH: env.requireAccountAuth,
  });
  out.push({
    id: "auth-mode",
    label: "Kimlik modu (AUTH_MODE)",
    level: posture.level,
    value: posture.configError
      ? `${env.authMode || "demo"} (tanınmayan değer)`
      : posture.mode === "hesap"
        ? "hesap (oturum zorunlu)"
        : posture.enforced
          ? "demo + anonim oturum kapalı (REQUIRE_ACCOUNT_AUTH=1)"
          : `${env.authMode || "demo"} (kimlik sorulmaz)`,
    hint: posture.summary + " " + posture.hint,
    doc: "docs/KURULUM_VE_KULLANIM.md",
  });

  out.push({
    id: "tls",
    label: "TLS zorunluluğu (REQUIRE_TLS)",
    level: tlsOn ? "ok" : prod ? "kritik" : "uyari",
    value: tlsOn ? `${tls} (HSTS ${env.hstsMaxAge || "varsayılan"} sn)` : "kapalı",
    hint: tlsOn
      ? "TLS'siz API istekleri 426 ile reddedilir; HSTS başlığı yazılır."
      : "Kurumda TLS sonlandırıp REQUIRE_TLS=1 verin; aksi hâlde oturum çerezi açık ağda taşınır.",
  });

  out.push({
    id: "key-source",
    label: "Şifreleme anahtarı kaynağı",
    level: env.keyCount === 0 ? "kritik" : env.keySource === "env" || env.keySource === "kms" ? "ok" : prod ? "kritik" : "uyari",
    value: env.keyCount === 0
      ? "halka kurulamadı"
      : env.keySource === "env"
        ? `ortam değişkeni (${env.keyCount} anahtar)`
        : env.keySource === "kms" ? `harici KMS (${env.keyCount} anahtar)` : "sunucu dosyası (.data/enc.key)",
    hint: env.keyCount === 0
      ? "Şifreli kayıtlar okunamaz ve yazılamaz. KMS_* / DATA_ENCRYPTION_KEYS değerlerini ve sunucu günlüğünü denetleyin."
      : env.keySource === "env"
        ? "Anahtar halkası ortamdan okunuyor; rotasyon Yönetim → Güvenlik sekmesinden yapılır."
        : env.keySource === "kms"
          ? "Anahtarlar KMS'te sarmalı, yalnız bellekte çözülü durur; rotasyon Yönetim → Güvenlik sekmesinden yapılır."
          : "Üretimde anahtarı KMS/gizli yönetimden DATA_ENCRYPTION_KEYS ile verin. Anahtar kaybolursa veri açılamaz.",
    doc: "docs/YEDEK_VE_DR.md",
  });

  out.push({
    id: "database",
    label: "Veritabanı (DATABASE_URL)",
    level: env.databaseUrl ? "ok" : "kritik",
    value: yes(env.databaseUrl),
    hint: env.databaseUrl
      ? "Çalışma listesi, rapor, denetim zinciri ve paylaşım bağlantıları kalıcı."
      : "DB olmadan yalnız tarayıcı içi görüntüleme çalışır; kalıcı özellikler kapalı.",
  });

  out.push({
    id: "storage",
    label: "Görüntü deposu",
    level: env.storage.startsWith("S3") ? "ok" : prod ? "uyari" : "bilgi",
    value: env.storage || "bilinmiyor",
    hint: env.storage.startsWith("S3")
      ? "Nesne depolama etkin: yedek manifesti bu depodan üretilir."
      : "Yerel disk. Çok örnekli/ölçekli kurulumda S3/MinIO adaptörü önerilir.",
    doc: "docs/YEDEK_VE_DR.md",
  });

  out.push({
    id: "metrics-token",
    label: "Metrik ucu koruması (METRICS_TOKEN)",
    level: env.metricsToken ? "ok" : "uyari",
    value: yes(env.metricsToken),
    hint: env.metricsToken
      ? "/api/metrics Bearer jetonu ister."
      : "/api/metrics kimlik sormaz (yalnız toplu sayımlar). Ağ güvenlik duvarıyla sınırlayın veya jeton tanımlayın.",
  });

  out.push({
    id: "audit-export",
    label: "Denetim dışa aktarımı (SIEM / syslog)",
    level: env.auditSiemUrl || env.auditSyslogHost ? "ok" : "uyari",
    value: [
      env.auditSiemUrl ? "imzalı HTTP (AUDIT_SIEM_URL)" : "",
      env.auditSyslogHost ? "UDP CEF (AUDIT_SYSLOG_HOST)" : "",
    ].filter(Boolean).join(" · ") || "yapılandırılmadı",
    hint: env.auditSiemUrl
      ? "Olaylar kuyruktan 30 sn'de bir gönderilir, teslim edilemeyen silinmez; durum Denetim sekmesinde."
      : env.auditSyslogHost
      ? "Her olay UDP ile bir kez gönderilir; ulaştığı doğrulanmaz. Teslim kanıtı için AUDIT_SIEM_URL kullanın."
      : "Olaylar yalnız yerel zincirde. Kurumsal SIEM için AUDIT_SIEM_URL tanımlayın.",
    doc: "docs/YEDEK_VE_DR.md",
  });

  out.push({
    id: "llm",
    label: "Üretken AI (taslak izlenim)",
    level: env.llmConfigured ? "ok" : "bilgi",
    value: yes(env.llmConfigured),
    hint: env.llmConfigured
      ? "Yalnız hekimin doğruladığı bulgu metni gönderilir; hasta kimliği gönderilmez."
      : "Tanımsızken kural tabanlı yedek çalışır (özellik kapanmaz).",
  });

  out.push({
    id: "ingest",
    label: "DICOM kabul anahtarı (INGEST_API_KEY)",
    level: env.ingestApiKey ? "ok" : "uyari",
    value: yes(env.ingestApiKey),
    hint: env.ingestApiKey
      ? "Modalite/geçit STOW-RS ile görüntü gönderebilir (x-api-key)."
      : "Canlı XA/US akışı ve STOW-RS kabulü kapalı.",
  });

  out.push({
    id: "his",
    label: "HBYS/RIS istem alımı (HIS_API_KEY)",
    level: env.hisApiKey ? "ok" : "bilgi",
    value: yes(env.hisApiKey),
    hint: env.hisApiKey ? "POST /api/his/orders açık." : "Kurum entegrasyonu açılınca tanımlanır.",
  });

  out.push({
    id: "totp",
    label: "MFA zorunluluğu (REQUIRE_TOTP_FOR_ROLES)",
    level: env.requireTotpRoles.includes("yonetici") ? "ok" : "uyari",
    value: env.requireTotpRoles || "tanımsız",
    hint: "Yönetici rolü için TOTP zorunlu olmalı; aksi hâlde hesap çalınmasında yetki devralınır.",
  });

  out.push({
    id: "version",
    label: "Sürüm / derleme",
    level: "bilgi",
    value: `${env.appVersion}${prod ? " · production" : ` · ${env.nodeEnv || "development"}`}`,
    hint: "Sürüm üç yerde aynı olmalı: src/lib/version.ts, package.json, git etiketi.",
  });

  // Kurumsal dizin (LDAP/AD) — parola artık dizinde; yanlış yapılandırma
  // kullanıcıyı "parolanız hatalı" sanısına düşürür, bu yüzden görünür olmalı.
  if (env.ldap?.enabled) {
    const modeText = env.ldap.mode === "arama" ? "arama (servis hesabı)" : "DN şablonu";
    const plain = !env.ldap.tls;
    out.push({
      id: "ldap",
      label: "Kurumsal dizin (LDAP/AD)",
      level: plain && prod ? "kritik" : plain ? "uyari" : "ok",
      value: `${modeText}${env.ldap.autoProvision ? " · otomatik hesap" : " · yalnız tanımlı hesaplar"}`,
      hint: plain
        ? "ldap:// şifresizdir: kullanıcı parolası ağda açık gider. Üretimde ldaps:// (636) kullanın."
        : "Giriş önce yerel hesabı dener, sonra dizini; parola yalnız dizinde doğrulanır ve saklanmaz.",
      doc: "docs/LDAP.md",
    });
  }

  // SMTP tanımlı olduğu hâlde bağlantının adresi bilinmiyorsa sıfırlama e-postası gitmez.
  if (env.resetMail?.smtp) {
    const ready = env.resetMail.appUrl || !prod;
    out.push({
      id: "reset-mail",
      label: "E-postayla parola sıfırlama (APP_URL)",
      level: ready ? "ok" : "uyari",
      value: ready ? "açık" : "kapalı: APP_URL tanımsız",
      hint: ready
        ? "Bağlantı APP_URL adresiyle yazılır; istek başlığındaki adrese güvenilmez."
        : "SMTP tanımlı ama bağlantının açılacağı adres bilinmiyor. APP_URL'e uygulamanın dış adresini yazın (ör. https://pacs.hastane.local).",
    });
  }

  return out;
}

export function summarizeChecks(checks: readonly EnvCheck[]) {
  const counts = { ok: 0, uyari: 0, kritik: 0, bilgi: 0 };
  for (const c of checks) counts[c.level]++;
  return { ...counts, total: checks.length };
}

// ───────────────────────── Prometheus metni (görüntüleme) ─────────────────────────

export interface ParsedMetricPoint { labels: Record<string, string>; value: number }
export interface ParsedMetric { name: string; help: string; type: string; points: ParsedMetricPoint[] }

/** `key="value"` çiftlerini ayırır (kaçışları çözer). */
function parseLabels(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*"((?:[^"\\]|\\.)*)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) {
    out[m[1]] = m[2].replace(/\\n/g, "\n").replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  }
  return out;
}

/**
 * Prometheus metin formatını (0.0.4) ayrıştırır. Bozuk satır atlanır — ekran
 * metrik ucu bozulduğunda çökmemeli. Aynı ad+etiket tekrarında son değer geçerlidir.
 */
export function parsePrometheus(text: string): ParsedMetric[] {
  const byName = new Map<string, ParsedMetric>();
  for (const line of String(text).split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) {
      const help = /^#\s*HELP\s+(\S+)\s+(.*)$/.exec(t);
      if (help) {
        const cur = byName.get(help[1]) ?? { name: help[1], help: "", type: "gauge", points: [] };
        cur.help = help[2];
        byName.set(help[1], cur);
      }
      const type = /^#\s*TYPE\s+(\S+)\s+(\S+)$/.exec(t);
      if (type) {
        const cur = byName.get(type[1]) ?? { name: type[1], help: "", type: type[2], points: [] };
        cur.type = type[2];
        byName.set(type[1], cur);
      }
      continue;
    }
    // ad{etiketler} değer [zaman]
    const m = /^([a-zA-Z_:][a-zA-Z0-9_:]*)(\{(?:[^}]|\\.)*\})?\s+([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?|NaN|[+-]Inf)\s*(?:\d+)?$/.exec(t);
    if (!m) continue;
    const value = Number(m[3]);
    if (!Number.isFinite(value) && m[3] !== "NaN") continue;
    const cur = byName.get(m[1]) ?? { name: m[1], help: "", type: "gauge", points: [] };
    cur.points.push({ labels: m[2] ? parseLabels(m[2]) : {}, value });
    byName.set(m[1], cur);
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Ekranda gösterilecek kısa değer: 1234 → "1.234", büyük sayılar kısaltılır. */
export function formatMetricValue(v: number): string {
  if (!Number.isFinite(v)) return "—";
  if (Number.isInteger(v)) return v.toLocaleString("tr-TR");
  return v.toLocaleString("tr-TR", { maximumFractionDigits: 3 });
}

// ───────────────────────── Yedek manifesti görünümü ─────────────────────────

export interface BackupManifestLike {
  createdAt: string;
  appVersion: string;
  source: string;
  totalBytes: number;
  entries: { key: string; size: number; sha256: string; shaScope: "plain" | "cipher" }[];
}

export interface VerifyLike { ok: boolean; checked: number; errors: string[]; warnings: string[] }

/** İnsan okunur boyut (bytes). */
export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

/**
 * Yedeğin yaşı. DR tatbikatı için kritik: 7 günden eski yedek uyarı, 30 günden
 * eski yedek \"yok sayılır\" (kritik). Saat dilimi farkı yaşı etkilemesin diye UTC.
 */
export function backupAge(createdAt: string, now = new Date()) {
  const t = new Date(createdAt).getTime();
  if (!Number.isFinite(t)) return { days: null as number | null, level: "bilgi" as CheckLevel, text: "tarih okunamadı" };
  const ms = Math.max(0, now.getTime() - t);
  const days = Math.floor(ms / 86_400_000);
  const hours = Math.floor(ms / 3_600_000);
  const text = days >= 1 ? `${days} gün önce` : hours >= 1 ? `${hours} saat önce` : "az önce";
  const level: CheckLevel = days > 30 ? "kritik" : days > 7 ? "uyari" : "ok";
  return { days, level, text };
}

/**
 * Doğrulama sonucunu tek satırlık duruma çevirir. `verify` yoksa \"doğrulanmadı\"
 * denir — varsayılmaz (dürüstlük kuralı).
 */
export function backupState(m: BackupManifestLike, verify?: VerifyLike | null) {
  const missing = verify ? verify.errors.filter((e) => e.startsWith("Eksik")).length : null;
  return {
    files: m.entries.length,
    bytes: formatBytes(m.totalBytes),
    cipherOnly: m.entries.filter((e) => e.shaScope === "cipher").length,
    verified: !!verify,
    verifyOk: verify ? verify.ok : null,
    missing,
    label: !verify
      ? "doğrulanmadı"
      : verify.ok
        ? missing ? `sağlam · ${missing} eksik` : "sağlam"
        : "HATALI",
    level: (!verify ? "bilgi" : verify.ok ? "ok" : "kritik") as CheckLevel,
  };
}

// ───────────────────────── Paylaşım bağlantısı görünümü ─────────────────────────

/** Token asla tam gösterilmez; ilk 8 karakter yeterlidir (denetim kaydıyla aynı). */
export function maskShareToken(token: string): string {
  const t = String(token ?? "");
  if (t.length <= 10) return t ? "…" : "";
  return `${t.slice(0, 8)}…${t.slice(-4)}`;
}

/** Paylaşım bağlantısı için kalan süre metni ve düzey. */
export function shareRemaining(expiresAt: string | Date, revokedAt: string | Date | null, now = new Date()) {
  if (revokedAt) return { text: "kapatıldı", level: "bilgi" as CheckLevel, hours: null as number | null };
  const ms = new Date(expiresAt).getTime() - now.getTime();
  if (!Number.isFinite(ms)) return { text: "tarih okunamadı", level: "bilgi" as CheckLevel, hours: null };
  if (ms <= 0) return { text: "süresi doldu", level: "bilgi" as CheckLevel, hours: 0 };
  const hours = Math.round(ms / 3_600_000);
  const text = hours >= 48 ? `${Math.floor(hours / 24)} gün kaldı` : hours >= 1 ? `${hours} saat kaldı` : "1 saatten az";
  return { text, level: (hours < 24 ? "uyari" : "ok") as CheckLevel, hours };
}

/** Gölge mod özet satırlarını panelde gösterilecek biçime çevirir (boş → sıfır). */
export function shadowRows(rows: readonly { engine: string; model: string; count: number; findings: number; lastAt: string | null }[]) {
  const totalRecords = rows.reduce((n, r) => n + r.count, 0);
  const totalFindings = rows.reduce((n, r) => n + r.findings, 0);
  const last = rows.reduce<string | null>((acc, r) => (!r.lastAt ? acc : !acc || r.lastAt > acc ? r.lastAt : acc), null);
  return { rows, totalRecords, totalFindings, lastAt: last, empty: rows.length === 0 };
}
