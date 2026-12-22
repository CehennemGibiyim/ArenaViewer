/**
 * Yedekten geri yükleme sihirbazının **saf** çekirdeği (admin-backup-restore-ui).
 *
 * Neden ayrı modül: `/api/admin/backup` POST yalnız liste/plan üretir; arayüz
 * yoktu ve geri yükleme "tek düğme" gibi görünüyordu. Oysa DR'de sıra önemli:
 * yanlış manifestle yanlış depoya yazmak sessiz veri karışması üretir.
 *
 * Sihirbaz dört adımda plan ve denetim gözlemleri sunar:
 *   1. `secim`  — manifest dosyası okunur, biçim doğrulanır (köken doğrulanmaz)
 *   2. `denetim`— sunucuda `verify` çağrılır; özet/boyut uyuşmazlığı yazılır
 *   3. `plan`   — manifest girdileri mevcut depoyla karşılaştırılır
 *   4. `onay`   — plan onaylanır ve **DR raporu** indirilir (kim/ne zaman/hangi manifest/hangi plan)
 *
 * Dürüstlük kuralları:
 *  - **Manifest yedek değildir**: yalnız "hangi dosya, hangi özet" listesidir.
 *    Depoda içeriği olmayan dosya **geri yüklenemez**; sihirbaz bunu `yazilamaz`
 *    olarak gösterir (uydurma başarı yok).
 *  - **Sihirbaz bayt yazmaz**: `/api/admin/backup` POST yalnız plan üretir
 *    (manifest içerik taşımadığı için depo tarafında içerik gerekir). Bu yüzden
 *    son adım "geri yükleme tamamlandı" demez; **planı ve denetim kanıtını
 *    içeren DR raporunu** üretir. Gerçek yazma, depo erişimiyle ayrı bir iş.
 *  - **Silme yoktur**: bu API manifest dışı nesneleri taramaz.
 *  - Veritabanı bu sihirbazın kapsamı **dışındadır** (`pg_dump`/`pg_restore`);
 *    ekran bunu yazar, "tam geri yükleme" demez.
 *  - `shaScope: "cipher"` girdilerde bütünlük denetlenir ama **içerik**
 *    doğrulanamaz (anahtar yoksa); bu ayrım raporda görünür.
 */

export type RestoreStep = "secim" | "denetim" | "plan" | "onay" | "bitti";

export const RESTORE_STEPS: { id: RestoreStep; label: string; hint: string }[] = [
  { id: "secim", label: "1 · Manifest seç", hint: "Yedek manifesti (JSON) seçilir; biçim ve sürüm doğrulanır." },
  { id: "denetim", label: "2 · Bütünlük denetimi", hint: "Sunucu depodaki dosyaları manifeste karşı doğrular." },
  { id: "plan", label: "3 · Plan", hint: "Manifest girdileri mevcut depo ile karşılaştırılır; kapsam dışı nesneler taranmaz." },
  { id: "onay", label: "4 · Onay ve rapor", hint: "Plan onaylanır ve denetim kanıtıyla birlikte DR raporu indirilir." },
];

/** Sihirbazın sunucudan aldığı doğrulama özeti (test edilebilir en küçük hâli). */
export interface VerifySummary {
  ok: boolean;
  checked: number;
  errors: string[];
  warnings: string[];
}

/** Sunucunun geri yükleme yanıtı (plan + eksikler). */
export interface RestoreResult {
  ok: boolean;
  plan: { write: string[]; skip: string[]; extra: string[] };
  missing: string[];
  /** API manifest dışı nesneleri taramaz; `extra` tam envanter değildir. */
  extraScope?: "not-enumerated";
}

export interface WizardState {
  step: RestoreStep;
  /** Seçilen dosya adı (yalnız denetim izi/ekran için). */
  fileName: string;
  verified: VerifySummary | null;
  planned: { write: string[]; skip: string[]; extra: string[] } | null;
  /** Onay kutusu: kullanıcı "silme yok, kapsam manifest" cümlesini kabul etti mi? */
  acknowledged: boolean;
  result: RestoreResult | null;
  /** Adım geçişini engelleyen açık gerekçe. */
  blocked: string;
}

export const initialWizardState: WizardState = {
  step: "secim",
  fileName: "",
  verified: null,
  planned: null,
  acknowledged: false,
  result: null,
  blocked: "",
};

/**
 * Adım geçiş kuralı — **saf**. Arayüz bu fonksiyonu çağırmadan ilerlemez,
 * böylece "önce denetlemeden yaz" yoluna düşülemez.
 *
 * Dönen `blocked` boşsa geçiş serbest; değilse gerekçe ekranda görünür.
 */
export function canAdvance(s: WizardState, target: RestoreStep): { ok: boolean; reason: string } {
  switch (target) {
    case "secim":
      return s.step === "secim" ? { ok: true, reason: "" } : { ok: false, reason: "Manifest seçimi yalnız ilk adımdır." };
    case "denetim":
      if (!s.fileName) return { ok: false, reason: "Önce bir yedek manifesti seçin." };
      return { ok: true, reason: "" };
    case "plan":
      if (!s.verified) return { ok: false, reason: "Plan için önce bütünlük denetimi gerekir." };
      if (!s.verified.ok || s.verified.errors.length > 0) {
        return { ok: false, reason: `Denetim başarısız (${s.verified.errors.length} hata); plan üretilmedi. Önce sonucu inceleyin.` };
      }
      return { ok: true, reason: "" };
    case "onay":
      if (!s.verified?.ok || s.verified.errors.length > 0) return { ok: false, reason: "Önce başarılı bütünlük denetimi gerekir." };
      if (!s.planned) return { ok: false, reason: "Onay için önce plan gerekir." };
      return { ok: true, reason: "" };
    case "bitti":
      if (!s.verified?.ok || s.verified.errors.length > 0) return { ok: false, reason: "Önce başarılı bütünlük denetimi gerekir." };
      if (!s.planned) return { ok: false, reason: "Önce plan gerekir." };
      if (!s.acknowledged) return { ok: false, reason: "Rapor üretmeden önce kapsam onayı (kutucuk) gerekir." };
      if (!s.result?.ok || s.result.plan !== s.planned) return { ok: false, reason: "Güncel plan sonucu yok." };
      return { ok: true, reason: "" };
    default:
      return { ok: false, reason: "Bilinmeyen adım." };
  }
}

/** Yeniden denetimde önceki plan/onay/sonuç geçersizdir. */
export function beginRestoreVerification(s: WizardState): WizardState {
  return { ...s, step: "denetim", verified: null, planned: null, result: null, acknowledged: false, blocked: "" };
}

/** Sunucunun plan ve eksik listesini birlikte sakla; önceki onayı geçersizleştir. */
export function acceptRestorePlan(s: WizardState, result: RestoreResult): WizardState {
  if (!canAdvance(s, "plan").ok || !result.ok) throw new Error("Başarılı denetim ve geçerli plan gerekli.");
  return { ...s, planned: result.plan, result, acknowledged: false, step: "plan", blocked: "" };
}

/**
 * Manifest girdilerini karşılaştırmanın özetidir; geri yükleme kapasitesi
 * veya manifest dışı nesne envanteri olduğu iddia edilmez.
 */
export function summarizePlan(plan: { write: string[]; skip: string[]; extra: string[] }, missing: string[] = []): string {
  return `${plan.write.length} manifest girdisi farklı veya eksik · ${plan.skip.length} girdi aynı · ${missing.length} girdi depoda bulunamadı · manifest dışı nesneler taranmadı; bayt yazılmaz`;
}

/**
 * Manifest içeriğinden **yazılamayacak** girdileri ayıklar: içeriği depoda
 * olmayanlar (`missing`) ve yalnız şifreli baytı doğrulanabilenler
 * (`shaScope: "cipher"`). İkincisi yazılabilir olabilir ama **içerik**
 * doğrulanamaz; rapor bunu ayrı tutar.
 */
export function restoreLimits(entries: { key: string; shaScope: "plain" | "cipher" }[], missing: string[]): { missing: string[]; unverified: string[] } {
  const miss = new Set(missing);
  return {
    missing: entries.filter((e) => miss.has(e.key)).map((e) => e.key),
    unverified: entries.filter((e) => e.shaScope === "cipher").map((e) => e.key),
  };
}

/**
 * Planın **ne anlama geldiğini** abartısız söyler.
 *
 * Kritik dürüstlük noktası: bu sihirbaz bayt **yazmaz** (manifest içerik
 * taşımaz). Farklı/eksik girdiler belirtilir ve gerçek yazmanın kapsam dışı
 * olduğu açıkça yazılır; kurtarılabilirlik iddia edilmez.
 */
export function verdict(plan: { write: string[]; skip: string[]; extra: string[] }, missing: string[], serverOk = true): { level: "ok" | "uyari" | "hata"; text: string } {
  if (!serverOk) return { level: "hata", text: "Sunucu planı reddetti; rapor üretilemedi." };
  if (plan.write.length === 0 && plan.skip.length === 0) {
    return { level: "uyari", text: "Manifest boş: yedeğin gerçekten alındığını doğrulayın; bayt yazılmaz." };
  }
  const text = `${plan.write.length} girdi farklı veya eksik, ${plan.skip.length} girdi aynı, ${missing.length} girdi depoda bulunamadı. Manifest dışı nesneler taranmadı. Bayt yazma ve veritabanı bu ekranın kapsamı dışındadır; bu plan kurtarılabilirlik kanıtı değildir.`;
  return { level: missing.length || plan.write.length ? "uyari" : "ok", text };
}

/** DR raporu — indirilebilir metin; kim/ne zaman/hangi manifest/hangi plan. */
export interface ReportInput {
  at: string;
  by: string;
  fileName: string;
  manifest: { appVersion: string; source: string; createdAt: string; entries: number; totalBytes: number };
  verified: VerifySummary | null;
  plan: { write: string[]; skip: string[]; extra: string[] };
  missing: string[];
  unverified: string[];
}

/**
 * Planın ve denetim gözlemlerinin raporu. Serbest metin, dosya adları ve depo
 * anahtarları kişisel/hassas bilgi içerebilir; yetkili ortamda korunmalıdır.
 */
export function buildRestoreReport(r: ReportInput): string {
  const v = verdict(r.plan, r.missing);
  const lines = [
    "ATIKVIEWER — YEDEKTEN GERİ YÜKLEME PLAN RAPORU",
    `Tarih: ${r.at}`,
    `İşlemi yapan: ${r.by || "(bilinmiyor)"}`,
    `Manifest: ${r.fileName} (uygulama sürümü ${r.manifest.appVersion}, ${r.manifest.entries} girdi, ${r.manifest.totalBytes} bayt)`,
    `Manifest oluşturma: ${r.manifest.createdAt} · kaynak depo: ${r.manifest.source}`,
    "",
    `Bütünlük denetimi: ${r.verified ? `${r.verified.checked} dosya, ${r.verified.ok ? "özetler eşleşti" : `başarısız (${r.verified.errors.length} hata)`}` : "yapılmadı"}`,
    ...(r.verified?.errors.length ? r.verified.errors.map((e) => `  HATA: ${e}`) : []),
    ...(r.verified?.warnings.length ? r.verified.warnings.map((e) => `  UYARI: ${e}`) : []),
    "",
    `Plan: ${r.plan.write.length} farklı veya eksik · ${r.plan.skip.length} aynı · manifest dışı nesneler taranmadı`,
    ...(r.plan.write.length ? ["Farklı veya eksik manifest girdileri:", ...r.plan.write.slice(0, 200).map((k) => `  ${k}`)] : []),
    ...(r.missing.length ? ["DEPODA OLMAYAN (bu manifestle yazılamaz):", ...r.missing.slice(0, 200).map((k) => `  ${k}`)] : []),
    ...(r.unverified.length ? ["YALNIZ DEPO BAYTI ÖZETİ DENETLENEN (açık içerik doğrulanmadı):", ...r.unverified.slice(0, 200).map((k) => `  ${k}`)] : []),
    "",
    `Sonuç: ${v.text}`,
    "",
    "SINIRLAR: Bu rapor bir plan kanıtıdır; bayt yazma yapılmadı. Manifest dosya İÇERİĞİ taşımaz, bu yüzden",
    "depoda bulunmayan dosya geri yüklenemez. Veritabanı bu işin kapsamı dışındadır (pg_dump / pg_restore).",
    "Hiçbir dosya silinmez. Rapor kişisel veya hassas bilgi içerebilir; kurum politikasına göre koruyun.",
  ];
  return lines.join("\n") + "\n";
}

/**
 * Sihirbazın adım listesini (ekran için) üretir: hangi adım tamam, hangisi açık.
 * Saf; arayüz yalnız render eder.
 */
export function stepStates(s: WizardState): { id: RestoreStep; label: string; state: "tamam" | "acik" | "kilitli" }[] {
  const order: RestoreStep[] = ["secim", "denetim", "plan", "onay"];
  const cur = s.step === "bitti" ? order.length : order.indexOf(s.step);
  return RESTORE_STEPS.map((st, i) => ({
    id: st.id,
    label: st.label,
    state: i < cur || s.step === "bitti" ? "tamam" : i === cur ? "acik" : "kilitli",
  }));
}
