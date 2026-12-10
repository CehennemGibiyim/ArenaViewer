/**
 * Yedekten geri yükleme sihirbazının **saf** çekirdeği (admin-backup-restore-ui).
 *
 * Neden ayrı modül: `/api/admin/backup` POST yalnız liste/plan üretir; arayüz
 * yoktu ve geri yükleme "tek düğme" gibi görünüyordu. Oysa DR'de sıra önemli:
 * yanlış manifestle yanlış depoya yazmak sessiz veri karışması üretir.
 *
 * Sihirbaz dört adımdır ve her adım **kanıt** üretir:
 *   1. `secim`  — manifest dosyası okunur, biçim doğrulanır (bozuk/elle düzenlenmiş reddedilir)
 *   2. `denetim`— sunucuda `verify` çağrılır; özet/boyut uyuşmazlığı yazılır
 *   3. `plan`   — `planRestore` ile yazılacak/atlanacak/fazla dosyalar ayrılır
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
 *  - **Silme yoktur**: fazla dosyalar `extra` olarak raporlanır, kaldırılmaz.
 *  - Veritabanı bu sihirbazın kapsamı **dışındadır** (`pg_dump`/`pg_restore`);
 *    ekran bunu yazar, "tam geri yükleme" demez.
 *  - `shaScope: "cipher"` girdilerde bütünlük denetlenir ama **içerik**
 *    doğrulanamaz (anahtar yoksa); bu ayrım raporda görünür.
 */

export type RestoreStep = "secim" | "denetim" | "plan" | "onay" | "bitti";

export const RESTORE_STEPS: { id: RestoreStep; label: string; hint: string }[] = [
  { id: "secim", label: "1 · Manifest seç", hint: "Yedek manifesti (JSON) seçilir; biçim ve sürüm doğrulanır." },
  { id: "denetim", label: "2 · Bütünlük denetimi", hint: "Sunucu depodaki dosyaları manifeste karşı doğrular." },
  { id: "plan", label: "3 · Plan", hint: "Yazılacak, atlanacak ve fazla dosyalar ayrılır. Hiçbir şey silinmez." },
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
      if (s.verified.errors.length > 0) {
        return { ok: false, reason: `Denetimde ${s.verified.errors.length} hata var; plan üretilmedi. Önce hataları giderin.` };
      }
      return { ok: true, reason: "" };
    case "onay":
      if (!s.planned) return { ok: false, reason: "Onay için önce plan gerekir." };
      return { ok: true, reason: "" };
    case "bitti":
      if (!s.acknowledged) return { ok: false, reason: "Rapor üretmeden önce kapsam onayı (kutucuk) gerekir." };
      if (!s.result) return { ok: false, reason: "Sonuç yok." };
      return { ok: true, reason: "" };
    default:
      return { ok: false, reason: "Bilinmeyen adım." };
  }
}

/**
 * Plan özetini insan okunur metne çevirir. Sayı **tek başına** verilmez:
 * "yazılacak / atlanacak / fazla / yazılamaz" ayrımı korunur, çünkü DR'de
 * "5 dosya yazıldı" cümlesi 3'ü zaten yerinde olsa da yanıltıcı olur.
 */
export function summarizePlan(plan: { write: string[]; skip: string[]; extra: string[] }, missing: string[] = []): string {
  const parts = [
    `${plan.write.length} dosya yazılacak`,
    `${plan.skip.length} dosya zaten aynı (atlanır)`,
  ];
  if (missing.length) parts.push(`${missing.length} dosya depoda YOK — geri yüklenemez`);
  parts.push(plan.extra.length ? `${plan.extra.length} fazla dosya korunur (silinmez)` : "fazla dosya yok");
  return parts.join(" · ");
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
 * taşımaz). Bu yüzden "geri yükleme tamamlandı" denmez; "şu kadar dosya
 * yazılabilir, şu kadar depoda yok" denir ve gerçek yazmanın kapsam dışı
 * olduğu açıkça yazılır.
 */
export function verdict(plan: { write: string[]; skip: string[]; extra: string[] }, missing: string[], serverOk = true): { level: "ok" | "uyari" | "hata"; text: string } {
  if (!serverOk) return { level: "hata", text: "Sunucu planı reddetti; rapor üretilemedi. Ayrıntı denetim kaydında." };
  const yazilabilir = plan.write.filter((k) => !missing.includes(k));
  const yazilamaz = plan.write.filter((k) => missing.includes(k));
  if (plan.write.length === 0 && plan.skip.length === 0) {
    return { level: "uyari", text: "Manifest boş: yazılacak dosya yok. Yedeğin gerçekten alındığını doğrulayın." };
  }
  if (yazilamaz.length > 0) {
    return {
      level: "uyari",
      text: `${yazilabilir.length} dosya yazılabilir, ${yazilamaz.length} dosya depoda olmadığı için YAZILAMAZ, ${plan.skip.length} dosya zaten aynı. Bayt yazma bu ekranın kapsamı dışındadır (manifest içerik taşımaz).`,
    };
  }
  return {
    level: "ok",
    text: `${yazilabilir.length} dosya yazılabilir, ${plan.skip.length} dosya zaten aynı, hiçbir dosya silinmez. Plan hazır; bayt yazma bu ekranın kapsamı dışındadır (manifest içerik taşımaz).`,
  };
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
 * Denetim kanıtı olarak saklanabilecek düz metin rapor. Hasta verisi içermez
 * (yalnız depo anahtarları/özetler); hekim adı yerine işlemi yapan kullanıcı yazılır.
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
    `Bütünlük denetimi: ${r.verified ? `${r.verified.checked} dosya, ${r.verified.ok ? "temiz" : `${r.verified.errors.length} hata`}` : "yapılmadı"}`,
    ...(r.verified?.errors.length ? r.verified.errors.map((e) => `  HATA: ${e}`) : []),
    "",
    `Plan: ${r.plan.write.length} yazılabilir · ${r.plan.skip.length} atlanır · ${r.plan.extra.length} fazla (silinmez)`,
    ...(r.plan.write.length ? ["Yazılabilir dosyalar:", ...r.plan.write.slice(0, 200).map((k) => `  ${k}`)] : []),
    ...(r.missing.length ? ["DEPODA OLMAYAN (bu manifestle yazılamaz):", ...r.missing.slice(0, 200).map((k) => `  ${k}`)] : []),
    ...(r.unverified.length ? ["YALNIZ ŞİFRELİ HÂLİ DOĞRULANAN (içerik doğrulanamadı):", ...r.unverified.slice(0, 200).map((k) => `  ${k}`)] : []),
    "",
    `Sonuç: ${v.text}`,
    "",
    "SINIRLAR: Bu rapor bir plan kanıtıdır; bayt yazma yapılmadı. Manifest dosya İÇERİĞİ taşımaz, bu yüzden",
    "depoda bulunmayan dosya geri yüklenemez. Veritabanı bu işin kapsamı dışındadır (pg_dump / pg_restore).",
    "Hiçbir dosya silinmez. Rapor hasta verisi içermez; depo anahtarları ve özet sayaçları içerir.",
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
