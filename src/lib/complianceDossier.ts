/**
 * Uyum dosyası (t-mdr) — MDR/ISO 13485/62304/14971 için **makine tarafından
 * üretilebilen** kanıt özeti.
 *
 * Dürüstlük sınırı: bu dosya bir sertifika, beyan veya hukuki görüş değildir.
 * Ürettiği şey, kurumun kalite dosyasına girecek **izlenebilirlik tablosudur**:
 * amaçlanan kullanım, sınıflandırma durumu, kayıtlı test atıfları ve açık P0
 * maddeleri. Atıflar test çalıştırma veya gereksinim doğrulaması değildir.
 *
 * Kural: kanıt satırı yalnız gerçekten var olan bir komuta/dosyaya işaret eder;
 * "kurumsal" etiketli satırlar yazılımın kapatamayacağı süreçlerdir (sertifika,
 * klinik değerlendirme, hukuki danışmanlık) ve bunu açıkça yazar.
 */
import { INTENDED_USE, versionLine } from "./intendedUse";
import { riskDossierSummary } from "./mdrRisk";
import { RISK_REGISTER } from "./riskRegister";
import {
  REQUIREMENTS, traceabilityAudit, traceabilityLine, type TraceAudit,
} from "./softwareRequirements";

export const DOSSIER_SCHEMA = "atikviewer.compliance-dossier/2";

export const DOSSIER_DISCLAIMER =
  "Bu dosya otomatik üretilmiş bir kanıt özetidir; CE/FDA/MDR beyanı veya sertifika DEĞİLDİR, hukuki/regülasyon danışmanlığı yerine geçmez. " +
  "Testler bu dosya oluşturulurken çalıştırılmaz; kayıtlı atıflar, test sonucu veya doğrulama kanıtı değildir. Sınıflandırma ve klinik değerlendirme üretici/kurum sorumluluğundadır.";

export type EvidenceStatus = "test_atifli" | "kismi" | "kurumsal";

export interface EvidenceRow {
  id: string;
  /** ISO 13485/62304/14971 ya da MDR ekinde karşılık gelen gereksinim. */
  requirement: string;
  /** Kanıt: test paketi, doküman veya rapor. */
  evidence: string;
  /** Çalıştırılabilir komut (yoksa "—"). */
  command: string;
  status: EvidenceStatus;
  /** Neden bu durumda olduğunun tek cümlesi (özellikle "kısmi" için). */
  note: string;
}

/**
 * Doğrulama kanıtları. Satırlar projedeki gerçek test komutlarına işaret eder;
 * testin adı değişirse `tests/compliance-dossier.test.ts` package.json ile
 * karşılaştırıp kırılır (uydurma kanıt yok).
 */
export const EVIDENCE: readonly EvidenceRow[] = [
  {
    id: "EV-01",
    requirement: "Yazılım gereksinimleri ve izlenebilirlik (ISO 13485 §7.3)",
    evidence: "Kıyaslama tablosu (gapAnalysis) + satır kaynak denetimi",
    command: "npm run test:gap-sources && npm run test:gap-drift",
    status: "test_atifli",
    note: "Her kıyaslama satırı bir kaynağa ve dosya yoluna bağlıdır; yama taban metni budayamaz.",
  },
  {
    id: "EV-02",
    requirement: "Risk yönetimi dosyası (ISO 14971)",
    evidence: "docs/RISK_YONETIMI.md — tehlikeler, kontroller, kalan risk",
    command: "—",
    status: "kismi",
    note: "Dosya yazılımda tutulur; üretici onayı, izleme planı ve üretim sonrası gözetim kurumdadır.",
  },
  {
    id: "EV-03",
    requirement: "Klinik değerlendirme / doğrulama planı (MDR Ek XIV)",
    evidence: "docs/KLINIK_DOGRULAMA_PLANI.md",
    command: "—",
    status: "kismi",
    note: "Plan ve metrikler tanımlı; gerçek klinik veriyle değerlendirme ve etik kurul süreci kurumdadır.",
  },
  {
    id: "EV-04",
    requirement: "Yazılım doğrulaması: birim + entegrasyon testleri (IEC 62304 §5.5–5.7)",
    evidence: "Tam test paketi (saf çekirdek + PostgreSQL entegrasyonu)",
    command: "npm test",
    status: "test_atifli",
    note: "Testler davranışı sabitler; ancak klinik doğruluk iddiası üretmez.",
  },
  {
    id: "EV-05",
    requirement: "Veri güvenliği ve erişim kontrolü (MDR Ek I 17.2–17.4, KVKK)",
    evidence: "AES-256-GCM, TLS zorunluluğu/HSTS, RBAC + oturum iptali testleri",
    command: "npm run test:webhard && npm run test:privacy",
    status: "test_atifli",
    note: "Kurumsal anahtar yönetimi (KMS/HSM) ve TLS sonlandırma altyapıdadır.",
  },
  {
    id: "EV-06",
    requirement: "DICOM SR TID 1500 çıktısının yapısal doğrulaması",
    evidence: "Ölçüm SR testleri (TID 1500 ağacı + gönderim kapısı)",
    command: "npm run test:sr1500 && npm run test:sr1500-send",
    status: "test_atifli",
    note: "PACS uyumluluğu üreticiye göre değişir; kurum PACS'iyle kabul testi gerekir.",
  },
  {
    id: "EV-07",
    requirement: "Elektronik imza kaydı ve NES adaptörü (r-esign)",
    evidence: "Kanonik imza kaydı + adaptör hattı (sahte servis nitelikli imza üretmez)",
    command: "npm run test:esign && npm run test:integrations",
    status: "kismi",
    note: "Gerçek NES/mobil imza sağlayıcısı bağlanana dek kayıt nitelikli imza sayılmaz.",
  },
  {
    id: "EV-08",
    requirement: "Yapılandırma yönetimi ve tedarik zinciri (ISO 13485 §4.1.6)",
    evidence: "SBOM (CycloneDX) + SLSA kökeni + bağımsız doğrulayıcı",
    command: "npm run test:supplychain",
    status: "test_atifli",
    note: "Yayımlanan bir varlığın kimliği bu dosya üretilirken doğrulanmaz; anahtar yönetimi kurum sorumluluğundadır.",
  },
  {
    id: "EV-09",
    requirement: "Kullanım hatası ve kullanılabilirlik (IEC 62366)",
    evidence: "Arayüz uyarıları, amaçlanan kullanım metni, erişilebilirlik testleri",
    command: "npm run test:a11y && npm run test:intended-use",
    status: "kismi",
    note: "Biçimlendirici kullanılabilirlik çalışması ve kullanıcı temsilcisi testi kurumdadır.",
  },
  {
    id: "EV-10",
    requirement: "Üretim sonrası gözetim / olay bildirimi (MDR Madde 87–89)",
    evidence: "Denetim zinciri + erişim anomalisi + bildirim kanalları",
    command: "npm run test:audit-export && npm run test:access-anomaly",
    status: "kurumsal",
    note: "Yazılım kanıt üretir; bildirim yükümlülüğü ve takvimi üreticinin sürecidir.",
  },
];

export interface ClassificationBlock {
  euMdr: string;
  fda: string;
  iec62304: string;
  rationale: string[];
}

export const CLASSIFICATION: ClassificationBlock = {
  euMdr:
    "Sınıflandırma YAPILMADI. Ürün şu an tıbbi amaç beyan etmeyen demo/araştırma yazılımıdır. Klinik kullanım iddiası eklendiğinde MDR Ek VIII Rule 11 kapsamında en az **Sınıf IIa** değerlendirmesi gerekir (karar üreticinin).",
  fda:
    "510(k)/De Novo YOK. Klinik endikasyon eklenirse yazılım tıbbi cihaz adayı olur; sınıf ve yüklem (predicate) kurum/üretici tarafından belirlenmelidir.",
  iec62304:
    "Yazılım güvenlik sınıfı **atanmadı** (resmî atama üreticide). Risk dosyasındaki azaltıcı kontrollerden önceki şiddet incelendiğinde otomatik öneri **Sınıf C**'tür (ölüm/ciddi yaralanma olasılığı); §4'teki risk özeti bu öneriyi ve sınırını yazar.",
  rationale: [
    "Ürün tanı/tedavi iddiası taşımıyor; amaçlanan kullanım metni her ekranda bunu yazıyor.",
    "Yapay zeka çıktıları yalnız aday gösterir; hekim onayı olmadan rapora giremez.",
    "Ölçümler kalibrasyona bağlıdır; SUV/SUVlbm/SUVbsa hesaplanmış tahmindir.",
    "Bu dosya sınıflandırma kararı değildir; karar izlenebilirliği sağlar.",
  ],
};

export interface OpenItem {
  id: string;
  title: string;
  status: string;
  priority: string;
  action: string;
}

/** P0 ve henüz "var" olmayan kıyaslama maddeleri — dosyadaki açık kalemler. */
export function openComplianceItems(
  items: readonly { id: string; title: string; status: string; priority: string; action: string }[],
): OpenItem[] {
  return items
    .filter((i) => i.priority === "P0" && i.status !== "var")
    .map((i) => ({ id: i.id, title: i.title, status: i.status, priority: i.priority, action: i.action }));
}

export type DossierRisk = ReturnType<typeof riskDossierSummary>;

export interface Dossier {
  schema: string;
  generatedAt: string;
  product: string;
  version: string;
  intendedUse: typeof INTENDED_USE;
  classification: ClassificationBlock;
  evidence: EvidenceRow[];
  /** ISO 14971 risk kaydının otomatik özeti (kabul/ALARP sayıları, sınıf önerisi). */
  risk: DossierRisk;
  /**
   * IEC 62304 §5.1–5.8 izlenebilirlik matrisi (SRS → risk → test → kaynak).
   * Dosya üretilirken **her zaman** gerçek dosya sistemi ve `package.json`
   * üzerinden denetlenir; atıfsız satır sessizce geçmez.
   */
  traceability: TraceAudit;
  openItems: OpenItem[];
  summary: { evidence: number; testReferenced: number; partial: number; institutional: number; open: number };
  /** Üretici komutları çalıştırmaz veya CI sonuçlarını sorgulamaz. */
  testExecution: "not_run";
  disclaimer: string;
}

export interface BuildInput {
  items: readonly { id: string; title: string; status: string; priority: string; action: string }[];
  /** ISO zaman damgası; verilmezse şimdi. Testlerde sabitlenir. */
  generatedAt?: string;
  /**
   * İzlenebilirlik denetiminin ortamı: `scripts` = `package.json` betik adları,
   * `exists` = dosya sistemi sınaması. Verilmezse madde sayısı kadar boş bir
   * denetim yapılmaz — çağıran taraf gerçek ortamı geçmek zorundadır; testler
   * sabit ortam geçer.
   */
  traceEnv: { scripts: readonly string[]; exists: (p: string) => boolean };
}

export function buildDossier(input: BuildInput): Dossier {
  const evidence = [...EVIDENCE];
  const openItems = openComplianceItems(input.items);
  return {
    schema: DOSSIER_SCHEMA,
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    product: INTENDED_USE.product,
    version: versionLine(),
    intendedUse: INTENDED_USE,
    classification: CLASSIFICATION,
    evidence,
    risk: riskDossierSummary(RISK_REGISTER),
    traceability: traceabilityAudit(input.traceEnv, REQUIREMENTS),
    openItems,
    summary: {
      evidence: evidence.length,
      testReferenced: evidence.filter((e) => e.status === "test_atifli").length,
      partial: evidence.filter((e) => e.status === "kismi").length,
      institutional: evidence.filter((e) => e.status === "kurumsal").length,
      open: openItems.length,
    },
    testExecution: "not_run",
    disclaimer: DOSSIER_DISCLAIMER,
  };
}

const STATUS_TR: Record<EvidenceStatus, string> = {
  test_atifli: "test atfı kayıtlı (sonuç değil)",
  kismi: "kısmi (kurum onayı gerekir)",
  kurumsal: "kurumsal süreç",
};

const mdCell = (s: string): string => s.replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");

/** İnsan tarafından okunabilir Markdown çıktısı (dosya adı çağıran tarafta). */
export function dossierMarkdown(d: Dossier): string {
  const lines: string[] = [];
  lines.push(`# ${d.product} — Uyum Dosyası (${d.version})`);
  lines.push("");
  lines.push(`> ${d.disclaimer}`);
  lines.push("");
  lines.push(`- Şema: \`${d.schema}\``);
  lines.push(`- Üretim zamanı: ${d.generatedAt}`);
  lines.push(`- Kanıt: ${d.summary.evidence} (test atfı kayıtlı ${d.summary.testReferenced}, kısmi ${d.summary.partial}, kurumsal ${d.summary.institutional}) · Açık P0: ${d.summary.open}`);
  lines.push("");
  lines.push("## 1. Amaçlanan kullanım ve sınırlar");
  lines.push("");
  lines.push(d.intendedUse.statement);
  lines.push("");
  lines.push("**Kullanıcılar:** " + d.intendedUse.users.join("; "));
  lines.push("");
  lines.push("**Amaçlanan kullanım:**");
  for (const i of d.intendedUse.indications) lines.push(`- ${i}`);
  lines.push("");
  lines.push("**Amaçlanmayan kullanım (yasak):**");
  for (const i of d.intendedUse.contraindications) lines.push(`- ${i}`);
  lines.push("");
  lines.push("**Bilinen sınırlar:**");
  for (const i of d.intendedUse.limits) lines.push(`- ${i}`);
  lines.push("");
  lines.push(`**Düzenleyici durum:** ${d.intendedUse.regulatory}`);
  lines.push("");
  lines.push("## 2. Sınıflandırma (karar değil, durum)");
  lines.push("");
  lines.push(`- **MDR:** ${d.classification.euMdr}`);
  lines.push(`- **FDA:** ${d.classification.fda}`);
  lines.push(`- **IEC 62304:** ${d.classification.iec62304}`);
  lines.push("");
  lines.push("Gerekçe:");
  for (const r of d.classification.rationale) lines.push(`- ${r}`);
  lines.push("");
  lines.push("## 3. Kayıtlı kanıt ve test atıfları");
  lines.push("");
  lines.push("Bu kayıt testleri çalıştırmaz veya sonuçlarını incelemez; komut atfı başarı, gereksinim doğrulaması ya da klinik kanıt değildir.");
  lines.push("");
  lines.push("| ID | Gereksinim | Kanıt | Komut | Durum | Not |");
  lines.push("|---|---|---|---|---|---|");
  for (const e of d.evidence) {
    lines.push(`| ${e.id} | ${mdCell(e.requirement)} | ${mdCell(e.evidence)} | ${mdCell(e.command)} | ${STATUS_TR[e.status]} | ${mdCell(e.note)} |`);
  }
  lines.push("");
  lines.push("## 4. Risk yönetimi özeti (ISO 14971)");
  lines.push("");
  lines.push(
    `${d.risk.total} risk · başlangıçta kabul edilemez ${d.risk.initialUnacceptable} · ` +
      `kalan: ${d.risk.residual["kabul-edilemez"]} kabul edilemez, ${d.risk.residual.alarp} ALARP, ${d.risk.residual["kabul-edilebilir"]} kabul edilebilir.`,
  );
  lines.push("");
  lines.push(`- **IEC 62304 sınıf önerisi:** Sınıf ${d.risk.safetyClass} — ${d.risk.safetyClassRationale}`);
  if (d.risk.unacceptableIds.length) {
    lines.push(`- **Kurumsal kabul gerekli (kalan risk ≥ 6):** ${d.risk.unacceptableIds.join(", ")} — \`docs/RISK_YONETIMI.md\` §6'daki yazılı gerekçe olmadan kullanılamaz.`);
  }
  lines.push(`- ${d.risk.note}`);
  lines.push("- Risk kabulü, sınıflandırma ve teknik dosya üretici sorumluluğundadır; bu özet karar değildir.");
  lines.push("");
  lines.push("## 5. Yazılım gereksinimleri ve izlenebilirlik (IEC 62304 §5.1–5.8)");
  lines.push("");
  lines.push(traceabilityLine(d.traceability));
  lines.push("İzlenebilirlik denetimi yalnız kayıt ve atıfları denetler; test çalıştırma sonucu veya gereksinim doğrulaması değildir.");
  lines.push("");
  lines.push("| Gereksinim | Madde | Riskler | Azaltıcı kontrol | Kaynak | Test | Durum |");
  lines.push("|---|---|---|---|---|---|---|");
  const TRACE_TR: Record<string, string> = { test_ref: "test atfı kayıtlı", partial: "kısmi", institutional: "kurumsal" };
  for (const r of REQUIREMENTS) {
    lines.push(
      `| ${r.id} — ${mdCell(r.requirement)} | ${mdCell(r.clause)} | ${r.risks.join(", ") || "—"} | ${mdCell(r.control)} | ` +
        `\`${mdCell(r.source)}\` | ${r.commands.length ? r.commands.map((c) => `\`npm run ${c}\``).join(" + ") : "—"} | ` +
        `${TRACE_TR[r.status]} |`,
    );
  }
  lines.push("");
  if (d.traceability.unmitigatedRisks.length) {
    lines.push(`- **Gereksinim bağı olmayan riskler:** ${d.traceability.unmitigatedRisks.join(", ")} — ISO 14971 §7.1 gereği her risk en az bir kontrole bağlanmalı; bağ kurulana kadar bu satırlar açık kalemdir.`);
  }
  if (!d.traceability.ok) {
    lines.push(`- **İzlenebilirlik denetimi BAŞARISIZ:** ${d.traceability.problems.length} sorun (${d.traceability.problems.map((p) => `${p.requirement}/${p.issue}`).join(", ")}). Dosya bu hâliyle kalite dosyasına kanıt olarak konmamalıdır.`);
  }
  lines.push("- Not: satırlar **yazılım davranışı** düzeyindedir; ürün/kullanıcı gereksinimleri, mimari ayrıştırma (SDS) ve bağımsız doğrulama kurumun kalite sürecindedir.");
  lines.push("");
  lines.push("## 6. Açık P0 kalemleri");
  lines.push("");
  if (d.openItems.length === 0) lines.push("Açık P0 maddesi yok.");
  else {
    lines.push("| ID | Başlık | Durum | Kalan iş |");
    lines.push("|---|---|---|---|");
    for (const o of d.openItems) lines.push(`| ${o.id} | ${mdCell(o.title)} | ${o.status} | ${mdCell(o.action)} |`);
  }
  lines.push("");
  lines.push("## 7. Kurumun tamamlaması gerekenler");
  lines.push("");
  for (const s of [
    "Kalite yönetim sistemi (ISO 13485) kapsamına alma ve süreç sahipliği.",
    "Yazılım güvenlik sınıfı (IEC 62304) ve yaşam döngüsü planının onaylanması.",
    "Risk yönetimi dosyasının (ISO 14971) üretici imzasıyla kapatılması.",
    "Klinik değerlendirme / doğrulama çalışması ve etik kurul onayı.",
    "Gerçek NES sağlayıcısı, LDAP/AD ve PACS üreticisiyle kabul testleri.",
    "Üretim sonrası gözetim ve olay bildirim süreci (MDR Madde 87–89).",
  ]) lines.push(`- ${s}`);
  lines.push("");
  lines.push("---");
  lines.push(`_${d.disclaimer}_`);
  lines.push("");
  return lines.join("\n");
}

/** Dosya adı: sürüm ve tarih taşır, kişi verisi içermez. */
export function dossierFileName(d: Dossier, ext: "md" | "json"): string {
  const date = d.generatedAt.slice(0, 10);
  const ver = (d.version.match(/[0-9][0-9A-Za-z.\-]*/) ?? ["surum"])[0];
  return `uyum-dosyasi-${ver}-${date}.${ext}`;
}
