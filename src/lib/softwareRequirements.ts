/**
 * IEC 62304 yazılım gereksinim kaydı ve **makine denetimli izlenebilirlik
 * matrisi** (t-mdr).
 *
 * Neden: uyum dosyası bugüne kadar "gereksinim → kanıt" satırlarını (EV-xx)
 * elle yazılmış bir listeyle taşıyordu; şartname tarafı (SRS) ve **hangi test
 * hangi gereksinime atıf yapıyor** bağı makinede yoktu. IEC 62304 §5.1–5.7 ile
 * ISO 13485 §7.3, her yazılım gereksiniminin doğrulama kanıtına ve risk
 * kontrolüne bağlanmasını ister. Bu modül o bağı **veri** olarak tutar ve
 * `traceabilityAudit()` ile denetler.
 *
 * Denetlenen kurallar (hepsi mekanik, hepsi testte sabit):
 *  1. Gereksinim kimlikleri tekil ve biçimli (`SR-xx-yy`).
 *  2. **Atıfsız gereksinim yok**: her satır gerçek bir test komutuna bağlı.
 *  3. Her `command` bu depodaki `package.json` betiklerinde **gerçekten** var.
 *  4. Her `source` dosyası diskte **gerçekten** var (boş/mevcut olmayan yol yok).
 *  5. Her `risk` kimliği ISO 14971 kaydında (`riskRegister.ts`) var.
 *  6. Riskli gereksinimler (şiddet 3) ya bir azaltıcı kontrolü adıyla anar ya da
 *     açıkça "kurumsal" işaretlidir — sessiz boşluk bırakılamaz.
 *  7. `test_ref` durumu yalnız test atfı olan satırda kullanılabilir; testi olmayan
 *     satır `kurumsal` (yazılımın kapatamayacağı süreç) olmak zorundadır.
 *
 * Dürüst sınır (değişmez): bu bir SRS onayı, mimari dosya (SDS) ya da
 * sertifika değildir. Gereksinimler bu depoda **yazılım davranışı** düzeyinde
 * tutulur; ürün seviyesi gereksinimler, kullanıcı gereksinimleri, mimari
 * ayrıştırma ve bağımsız doğrulama kurumun kalite sürecinindir. Bu denetim testleri çalıştırmaz veya test sonuçlarını okumaz; bir atfın
 * varlığı doğrulama sonucu ya da gereksinimin karşılandığının kanıtı değildir.
 */
import { RISK_REGISTER } from "./riskRegister";

export const TRACE_SCHEMA = "atikviewer/iec62304-trace/2";

export type RequirementStatus = "test_ref" | "partial" | "institutional";

export interface SoftwareRequirement {
  /** `SR-<alan>-<sıra>` — alan: AI, IMG, SEC, AUD, REP, PACS, OPS. */
  id: string;
  /** IEC 62304 §5.1–5.8 / ISO 13485 başlığı. */
  clause: string;
  /** SRS satırı: yazılımın **yapması gereken** şey, tek cümle. */
  requirement: string;
  /** ISO 14971 risk kimlikleri (bu gereksinim hangi tehlikeyi azaltıyor). */
  risks: readonly string[];
  /** Azaltıcı kontrolün adı (davranış düzeyinde, kodda karşılığı olan). */
  control: string;
  /** Gereksinimi uygulayan gerçek kaynak dosya/dizin. */
  source: string;
  /** Gereksinimle ilişkilendirilen test betiği adları (`package.json`); sonuç değildir. */
  commands: readonly string[];
  status: RequirementStatus;
  /** Durumun tek cümlelik gerekçesi; `partial`/`institutional` için zorunlu. */
  note: string;
}

export const REQUIREMENTS: readonly SoftwareRequirement[] = [
  {
    id: "SR-AI-01",
    clause: "IEC 62304 §5.1 — tıbbi cihaz yazılımı gereksinimi",
    requirement:
      "Yapay zeka çıktısı hekim onayı olmadan rapora yazılmamalı; aday bulgu her zaman kaynağı, modeli ve güven düzeyiyle etiketlenmelidir.",
    risks: ["G1", "G3"],
    control: "Aday bulgu ayrı katmanda tutulur; rapora aktarma açık kullanıcı eylemidir ve denetime yazılır.",
    source: "src/lib/ai/engine.ts",
    commands: ["test:consistency", "test:finding-review"],
    status: "test_ref",
    note: "Otomasyon yanlılığını tamamen kaldırmaz; bunun için eğitim ve kullanılabilirlik çalışması gerekir.",
  },
  {
    id: "SR-AI-02",
    clause: "IEC 62304 §5.5 — birim doğrulama",
    requirement:
      "Bir modelin çıktısı, kalibre edilmemiş güven skoruyla kesin karar gibi sunulmamalı; belirsizlik sınıfı ve kalibrasyon durumu görünmelidir.",
    risks: ["G1", "C1"],
    control: "Belirsizlik sınıflandırıcısı ve kalibrasyon paneli; skor 'kesin' dilde gösterilmez.",
    source: "src/lib/uncertainty.ts",
    commands: ["test:uncert", "test:calibration"],
    status: "test_ref",
    note: "Kalibrasyon yalnız raporlanan güveni düzeltir; modelin klinik doğruluğunu değiştirmez.",
  },
  {
    id: "SR-IMG-01",
    clause: "IEC 62304 §5.2 — yazılım mimarisi",
    requirement:
      "Ölçüm değerleri (mm/HU/SUV) yalnız doğrulanmış kalibrasyonla üretilmeli; kalibrasyon yoksa ölçüm sonucu geçersiz sayılmalıdır.",
    risks: ["G4"],
    control: "Kalibrasyon ön koşulu ve birim dönüşümü tek modülde; geçersiz durumda ölçüm reddedilir.",
    source: "src/lib/calibration.ts",
    commands: ["test:measure-table", "test:suv-variants"],
    status: "test_ref",
    note: "Kalibrasyon fiziksel fantom ölçümüne dayanır; yazılım bunu doğrulamaz.",
  },
  {
    id: "SR-IMG-02",
    clause: "IEC 62304 §5.3 — mimari ayrıştırma",
    requirement:
      "Görüntüleme sıkıştırma/çözme hataları bozuk görüntüyü sessizce göstermemeli; çözülemeyen kare açık hata vermelidir.",
    risks: ["G4"],
    control: "Kodek katmanı çözme hatasını yukarı taşır; boş/beyaz kare sentezlenmez.",
    source: "src/lib/codecs.ts",
    commands: ["test:codecs", "test:codec-worker"],
    status: "test_ref",
    note: "Desteklenmeyen sıkıştırma biçimleri reddedilir; bu bir kapsam sınırıdır.",
  },
  {
    id: "SR-SEC-01",
    clause: "IEC 62304 §5.8 + ISO 13485 §4.2.5",
    requirement:
      "Hasta verisine erişim kimlik doğrulaması, rol denetimi ve kurum kapsamı olmadan mümkün olmamalıdır.",
    risks: ["G5"],
    control: "Oturum + rol denetimi + kurum kapsamı (RLS/uygulama katmanı); kapsamsız okuma fail-closed.",
    source: "src/lib/server/tenantContext.ts",
    commands: ["test:rbac", "test:tenant-rls", "test:tenant-scope-routes"],
    status: "test_ref",
    note: "Aynı veritabanına doğrudan bağlanan bir süper kullanıcı bu kuralı atlar; altyapı denetimi kurumdadır.",
  },
  {
    id: "SR-SEC-02",
    clause: "IEC 62304 §5.8 — güvenlik önlemleri",
    requirement:
      "Kimlik taşıyan serbest metin (rapor gövdesi, dikte sözlüğü) denetim kaydına kopyalanmamalı; denetime yalnız sayaç/kapsam yazılmalıdır.",
    risks: ["G5"],
    control: "Denetim çağrıları meta veri yazar; metin alanları denetim gövdesine konmaz (testle sabit).",
    source: "src/lib/server/audit.ts",
    commands: ["test:identity-leak", "test:privacy-tenant-measure"],
    status: "test_ref",
    note: "Hasta adı bazı tablolarda (ör. ölçüm geçmişi `patientName`) düz metindir; alan düzeyi şifreleme yoktur.",
  },
  {
    id: "SR-AUD-01",
    clause: "IEC 62304 §5.7 + ISO 13485 §4.2.4",
    requirement:
      "Her klinik anlamlı eylem geri dönüşsüz, sıralı ve doğrulanabilir bir denetim zincirine yazılmalıdır.",
    risks: ["G6"],
    control: "Hash zincirli denetim kaydı + zincir doğrulama ucu; kırık halka raporlanır.",
    source: "src/lib/auditVerify.ts",
    commands: ["test:audit-verify", "test:audit-archive"],
    status: "test_ref",
    note: "WORM depolama ve KMS yönetimi kurum altyapısındadır; uygulama yalnız yazma/doğrulama yapar.",
  },
  {
    id: "SR-AUD-02",
    clause: "IEC 62304 §5.6 — entegrasyon testi",
    requirement:
      "Rapor imzası içerik mühürüyle bağlanmalı; mühür sonradan değişen rapor için imza geçersiz sayılmalıdır.",
    risks: ["G6"],
    control: "SHA-256 içerik mühürü + imza makbuzu doğrulaması; mühür uyuşmazlığında 409.",
    source: "src/lib/esignReceipt.ts",
    commands: ["test:esign", "test:esign-receipt", "test:report-hash"],
    status: "test_ref",
    note: "Nitelikli elektronik imza (NES) değildir; iptal (OCSP/CRL) çevrimiçi sorgulanmaz.",
  },
  {
    id: "SR-REP-01",
    clause: "IEC 62304 §5.2 — mimari",
    requirement:
      "Rapor şablonu ve yapılandırılmış içerik (TID 1500) kod uydurmadan üretilmeli; çevrilemeyen terim özel şemada kalmalıdır.",
    risks: ["G2"],
    control: "Kod eşleme katmanı yalnız kurum/CDE eşlemesiyle değiştirir; standart kod ezilmez.",
    source: "src/lib/sr1500.ts",
    commands: ["test:sr1500", "test:code-mapping"],
    status: "test_ref",
    note: "RadLex/SNOMED CT sözlüğü kurum lisansıyla sağlanır; kapsam %100 olmayabilir.",
  },
  {
    id: "SR-PACS-01",
    clause: "IEC 62304 §5.6 — entegrasyon",
    requirement:
      "PACS'a gönderim başarısız olduğunda nesne sessizce kaybolmamalı; yeniden denenmeli ya da kullanıcıya görünür kalmalıdır.",
    risks: ["G6"],
    control: "Kuyruk + politika (retry/give-up); vazgeçilen öge silinmez ve listede kalır.",
    source: "src/lib/queueRunner.ts",
    commands: ["test:queue-runner", "test:stow-queue"],
    status: "test_ref",
    note: "Otomatik ölçekleme (KEDA/HPA) kurum altyapısındadır.",
  },
  {
    id: "SR-OPS-01",
    clause: "ISO 13485 §7.5.6 — izlenebilirlik",
    requirement:
      "Üretim yapılandırması (SBOM, derleme kökeni, imza) yayınlanan varlığa bağlanmalı ve bağımsız doğrulanabilmelidir.",
    risks: ["G6"],
    control: "CycloneDX SBOM + SLSA kökeni + Ed25519 varlık imzası; doğrulayıcı betik.",
    source: "scripts/supplychain.mjs",
    commands: ["test:supplychain", "test:compose-posture"],
    status: "partial",
    note: "İmza anahtarı HSM/KMS'te değil; lisans politikası `--strict` kapısına alınmadı (hukuk onayı bekliyor).",
  },
  {
    id: "SR-OPS-02",
    clause: "IEC 62304 §5.7 — kullanıcıya yayın",
    requirement:
      "Amaçlanan kullanım, kalan riskler ve bilinen sınırlar her oturumda kullanıcıya görünür olmalıdır.",
    risks: ["G3", "G5"],
    control: "Amaçlanan kullanım metni + üst çubuk şeridi + /yardim SSS + uyum dosyası.",
    source: "src/lib/intendedUse.ts",
    commands: ["test:intended-use", "test:help-faq"],
    status: "test_ref",
    note: "Metnin okunması zorunlu kılınmaz (tıklamalı onay yok); bu bir kullanılabilirlik kararıdır.",
  },
  {
    id: "SR-QMS-01",
    clause: "ISO 13485 §4.2.2 — kalite dosyası",
    requirement:
      "Ürün gereksinimleri, risk kaydı, doğrulama kanıtı ve açık kalemler tek dosyada toplanmalı ve indirilebilmelidir.",
    risks: [],
    control: "Uyum dosyası üreteci (`buildDossier`) + yönetici indirme ucu; izlenebilirlik bu kayıttan türetilir.",
    source: "src/lib/complianceDossier.ts",
    commands: ["test:compliance-dossier", "test:traceability"],
    status: "test_ref",
    note: "Dosya bir beyan/sertifika değildir; onay imzası ve kalite sorumlusu kurumdadır.",
  },
  {
    id: "SR-QMS-02",
    clause: "ISO 13485 §4.2.5 — kayıtların denetimi",
    requirement:
      "Tıbbi cihaz yazılımı süreçleri (sınıflandırma kararı, klinik değerlendirme, sertifikasyon) kurumun kalite sisteminde yürütülmelidir.",
    risks: ["G1"],
    control: "—",
    source: "docs/RISK_YONETIMI.md",
    commands: [],
    status: "institutional",
    note: "Yazılım bu süreçleri yapamaz; uyum dosyası yalnız durumu ve açık kalemleri raporlar.",
  },
];

export interface TraceProblem {
  requirement: string;
  issue: "atifsiz" | "komut-yok" | "dosya-yok" | "risk-yok" | "kontrol-bos" | "durum-tutarsiz" | "kimlik-tekil-degil";
  detail: string;
}

export interface TraceCoverage {
  total: number;
  /** Kayıtta test atfı kategorisindeki satır sayısı; test sonucu değildir. */
  testReferenced: number;
  partial: number;
  institutional: number;
  /** Test komutu bağlı gereksinim sayısı. */
  withCommand: number;
  /** Risk kaydına bağlı gereksinim sayısı. */
  withRisk: number;
  /** Kaynak dosya mevcut olan gereksinim sayısı. */
  withSource: number;
}

export interface TraceAudit {
  schema: string;
  /** Atıf denetimi test çalıştırmaz veya sonuçlarını incelemez. */
  testExecution: "not_run";
  ok: boolean;
  coverage: TraceCoverage;
  problems: TraceProblem[];
  /** Gereksinim → risk matrisi (risk kimliği → gereksinimler). */
  riskMatrix: Record<string, string[]>;
  /** Hiçbir gereksinime bağlanmayan riskler; bağlantı olması riskin azaltıldığını kanıtlamaz. */
  unmitigatedRisks: string[];
}

export interface AuditEnv {
  /** `package.json` betik adları (öneksiz, ör. `test:rbac`). */
  scripts: readonly string[];
  /** Diskte gerçekten var olan yollar (`existsSync` ile toplanır). */
  exists: (path: string) => boolean;
  /** Risk kaydı kimlikleri; verilmezse depodaki kayıt. */
  riskIds?: readonly string[];
}

const ID_RE = /^SR-[A-Z]{2,5}-\d{2}$/;

/**
 * İzlenebilirliği denetler. **Yan etkisiz ve saf**: dosya sistemi erişimi
 * çağıran tarafından `exists` ile verilir (testte sahte, CI'da `fs.existsSync`).
 */
export function traceabilityAudit(env: AuditEnv, reqs: readonly SoftwareRequirement[] = REQUIREMENTS): TraceAudit {
  const problems: TraceProblem[] = [];
  const scriptSet = new Set(env.scripts);
  const riskIds = new Set(env.riskIds ?? RISK_REGISTER.map((r) => r.id));
  const seen = new Set<string>();

  for (const r of reqs) {
    if (!ID_RE.test(r.id)) {
      problems.push({ requirement: r.id, issue: "kimlik-tekil-degil", detail: "kimlik biçimi SR-<alan>-<sıra> olmalı." });
    }
    if (seen.has(r.id)) {
      problems.push({ requirement: r.id, issue: "kimlik-tekil-degil", detail: "aynı gereksinim kimliği iki kez tanımlı." });
    }
    seen.add(r.id);

    if (r.commands.length === 0 && r.status !== "institutional") {
      problems.push({ requirement: r.id, issue: "atifsiz", detail: "test komutu yok; durum yalnız 'kurumsal' olabilir." });
    }
    for (const c of r.commands) {
      // Komut metni değil betik adı aranır: "npm run x && npm run y" ayrıştırması
      // testte kırılgan olurdu; kayıt betik adlarını tek tek taşır.
      if (!scriptSet.has(c)) {
        problems.push({ requirement: r.id, issue: "komut-yok", detail: `package.json içinde '${c}' betiği yok.` });
      }
    }
    if (!env.exists(r.source)) {
      problems.push({ requirement: r.id, issue: "dosya-yok", detail: `kaynak yol diskte yok: ${r.source}` });
    }
    for (const risk of r.risks) {
      if (!riskIds.has(risk)) {
        problems.push({ requirement: r.id, issue: "risk-yok", detail: `risk kaydında '${risk}' yok.` });
      }
    }
    if (r.control.trim() === "" && r.status !== "institutional") {
      problems.push({ requirement: r.id, issue: "kontrol-bos", detail: "azaltıcı kontrol adı boş." });
    }
    if (r.status === "test_ref" && r.commands.length === 0) {
      problems.push({ requirement: r.id, issue: "durum-tutarsiz", detail: "test atfı kategorisi için komut yok." });
    }
  }

  const riskMatrix: Record<string, string[]> = {};
  for (const id of riskIds) riskMatrix[id] = [];
  for (const r of reqs) {
    for (const risk of r.risks) if (riskMatrix[risk]) riskMatrix[risk].push(r.id);
  }
  // Şiddeti 3 olan ve hiçbir gereksinime bağlanmayan riskler en kritik
  // boşluktur; şiddeti düşük olanlar da raporlanır ama ayrı sayılmaz.
  const unmitigatedRisks = [...riskIds].filter((id) => riskMatrix[id].length === 0);

  const coverage: TraceCoverage = {
    total: reqs.length,
    testReferenced: reqs.filter((r) => r.status === "test_ref").length,
    partial: reqs.filter((r) => r.status === "partial").length,
    institutional: reqs.filter((r) => r.status === "institutional").length,
    withCommand: reqs.filter((r) => r.commands.length > 0).length,
    withRisk: reqs.filter((r) => r.risks.length > 0).length,
    withSource: reqs.filter((r) => env.exists(r.source)).length,
  };

  return {
    schema: TRACE_SCHEMA,
    testExecution: "not_run",
    ok: problems.length === 0,
    coverage,
    problems,
    riskMatrix,
    unmitigatedRisks,
  };
}

/** Uyum dosyası özeti: tek satırlık kapsam metni (uydurma yüzde yok). */
export function traceabilityLine(a: TraceAudit): string {
  const c = a.coverage;
  return (
    `${c.total} yazılım gereksinimi — ${c.testReferenced} test atfı kategorisinde, ${c.partial} kısmi, ${c.institutional} kurumsal; ` +
    `${c.withCommand} satır test betiği adına, ${c.withRisk} satır risk kimliği atfına, ${c.withSource} satır kaynak dosyaya bağlı; ` +
    `${a.unmitigatedRisks.length} risk kaydında gereksinim bağı yok.`
  );
}
