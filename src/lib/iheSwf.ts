/**
 * w-pacs — IHE **Scheduled Workflow (SWF)** profili uyum matrisi.
 *
 * ## Neden bu modül var
 *
 * Gap tablosundaki kalan işlerden biri «IHE SWF profili» idi. SWF, görüntüleme
 * departmanının iş akışını (hasta kaydı → istek → worklist → görüntüleme →
 * rapor → dağıtım) **aktörler ve işlemler** üzerinden tanımlar. «SWF uyumluyuz»
 * demek bir belge/iddia işidir; kodla **iddia etmek** kolay, **kanıtlamak** zor.
 *
 * Bu modül iddia etmez: her SWF işlemi için **bizde hangi yolla yapıldığını**,
 * **hangi kaynak dosyada** ve **hangi testle** doğrulandığını veri olarak tutar
 * ve mekanik olarak denetler (`swfAudit`). Kanıtsız satır «uyumlu» sayılmaz.
 *
 * ## Neden bu satırlar seçildi
 *
 * IHE SWF v1.0 (güncel: IHE Radiology Technical Framework) işlem listesinden
 * **bizde karşılığı olan** ve **olmayan** işlemler birlikte listelenir. Olmayan
 * işlemler `partial` veya `absent` olarak **açıkça** işaretlidir — «hepsi var»
 * demek yerine neyin eksik olduğunu göstermek amaçlanır.
 *
 * | SWF işlemi | Aktör | Bizde |
 * |---|---|---|
 * | RAD-1 Patient Registration | ADT | `partial` — HL7 ADT alımı var; demografik ana kaynak kurumda |
 * | RAD-2 Placer Order Management | Order Placer | `partial` — HBYS istek alımı (orders) var; yazma yönü yok |
 * | RAD-4 Procedure Scheduled | DSS/Order Filler | `absent` — MWL sunucusu bizde değil |
 * | RAD-5 Query Modality Worklist | Modality | `partial` — `mwl` ucu istemci tarafı; C-FIND MWL kullanılmıyor |
 * | RAD-8 Modality Images Stored | Image Archive | `full` — STOW-RS + C-STORE alımı |
 * | RAD-10 Images Availability Query | Image Archive | `full` — QIDO-RS + WADO-RS |
 * | RAD-11 Retrieve Images | Image Display | `full` — WADO-RS (çerçeve bazlı yedekli) |
 * | RAD-13 Evidence Document Stored | Report Manager | `full` — SR/KO/PR STOW-RS |
 * | RAD-16 Evidence Documents Availability | Report Manager | `partial` — QIDO ile erişim var; SR içeriği doğrulanmıyor |
 * | RAD-21 Report Issued | Report Manager | `full` — onay + e-imza + denetim |
 * | RAD-22 Report Submitted | Report Repository | `full` — PACS yapılandırılmışsa TID 1500 gönderimi varsayılan açık |
 * | RAD-23 Report Stored | Report Repository | `partial` — nesne iletimi var; kabul kaydı doğrulanıyor, sürüm/onay kurumda |
 * | RAD-45 Export Reconciliation | SWF | `absent` — mutabakat (reconciliation) raporu yok |
 *
 * ## Dürüst sınırlar
 *
 * - Bu matris **uyum kanıtı değildir**: IHE bağlantı testi (Connectathon)
 *   yapılmadı; `full` işaretleri *bizde çalışan bir yol olduğunu*, IHE'nin
 *   onayladığını değil söyler.
 * - Denetim yalnız **iç tutarlılığı** sınar (kaynak dosya/test/atıf var mı,
 *   `full` satırın testi var mı). Gerçek PACS ile uyum **kurumun** bağlantı
 *   testinde doğrulanır — bu modül onun yerine geçmez.
 * - İşlem numaraları IHE Radiology TF'ye göredir; sürümler arasında değişebilir.
 *   Burada **yalnız kodla ilişkilendirebildiğimiz** işlemler listelenir.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

/** Uyum düzeyi. `full` = bizde çalışan bir yol var; `partial` = kısmi/tek yön; `absent` = yok. */
export type SwfLevel = "full" | "partial" | "absent";

export interface SwfTransaction {
  /** IHE işlem kimliği (ör. RAD-8). */
  id: string;
  /** İşlem adı (IHE adıyla, kısaltılmış). */
  name: string;
  /** IHE aktörü. */
  actor: string;
  level: SwfLevel;
  /** Bizdeki yolun kısa açıklaması. */
  ours: string;
  /** Gerçek kaynak dosya (repo köküne göre). Kanıt için zorunlu (absent değilse). */
  source?: string;
  /** Gerçek test betiği adı (package.json'da olmalı). */
  test?: string;
  /** Eksik/kısmi olanın açık ifadesi. */
  gap?: string;
}

export const SWF_TRANSACTIONS: readonly SwfTransaction[] = [
  {
    id: "RAD-1", name: "Patient Registration", actor: "ADT", level: "partial",
    ours: "HL7 v2 ADT alımı (`/api/his/adt`) hasta/çalışma meta verisini günceller.",
    source: "src/app/api/his/adt/route.ts",
    test: "hl7-adt",
    gap: "Demografik ana kaynak (MPI) ve hasta birleştirme kurumda; bizde kimlik doğrulama yok.",
  },
  {
    id: "RAD-2", name: "Placer Order Management", actor: "Order Placer", level: "partial",
    ours: "HBYS istek alımı (`/api/his/orders`) — istekler okunur/kuyruğa alınır.",
    source: "src/app/api/his/orders/route.ts",
    test: "hl7",
    gap: "İstek **yazma** (iptal/değişiklik geri bildirimi) yok; tek yönlü alım.",
  },
  {
    id: "RAD-4", name: "Procedure Scheduled", actor: "DSS/Order Filler", level: "absent",
    ours: "Yok.",
    gap: "Modality Worklist sunucusu (DSS/Order Filler) bizde değil; MWL kurumun PACS/HIS tarafında.",
  },
  {
    id: "RAD-5", name: "Query Modality Worklist", actor: "Modality", level: "partial",
    ours: "`/api/his/mwl` worklist istemcisi; görüntüleyici MWL sorgusunu buradan okur.",
    source: "src/app/api/his/mwl/route.ts",
    test: "mwl",
    gap: "C-FIND MWL (DIMSE) kullanılmıyor; worklist HTTP üzerinden alınıyor.",
  },
  {
    id: "RAD-8", name: "Modality Images Stored", actor: "Image Archive", level: "full",
    ours: "STOW-RS (`/api/dicomweb/studies`) ve DIMSE C-STORE (`/api/pacs/cstore`).",
    source: "src/app/api/dicomweb/studies/route.ts",
    test: "stow",
  },
  {
    id: "RAD-10", name: "Images Availability Query", actor: "Image Archive", level: "full",
    ours: "QIDO-RS (`/api/pacs/studies`) + WADO-RS metadata; alan maskeleme sunucuda.",
    source: "src/app/api/pacs/[action]/route.ts",
    test: "pacs",
  },
  {
    id: "RAD-11", name: "Retrieve Images", actor: "Image Display", level: "full",
    ours: "WADO-RS çerçeve alımı, yedeğe düşen yol (`frameRetrieve`).",
    source: "src/lib/server/frameRetrieve.ts",
    test: "wado-frame-fallback",
  },
  {
    id: "RAD-13", name: "Evidence Document Stored", actor: "Report Manager", level: "full",
    ours: "SR / KO / PR nesneleri STOW-RS ile gönderilir (`kind` ayrımı).",
    source: "src/app/api/pacs/stow/route.ts",
    test: "sr1500-send",
  },
  {
    id: "RAD-16", name: "Evidence Documents Availability", actor: "Report Manager", level: "partial",
    ours: "QIDO ile SR/KO/PR nesneleri listelenebiliyor.",
    source: "src/lib/server/pacs.ts",
    test: "pacs",
    gap: "SR **içeriği** sunucuda doğrulanmıyor (TID 1500 yapısı istemcide üretiliyor).",
  },
  {
    id: "RAD-21", name: "Report Issued", actor: "Report Manager", level: "full",
    ours: "Rapor onayı + e-imza + denetim zinciri (`reports` onay kapısı).",
    source: "src/app/api/reports/route.ts",
    test: "esign",
  },
  {
    id: "RAD-22", name: "Report Submitted", actor: "Report Repository", level: "full",
    ours: "Onaylı rapordan TID 1500 SR üretilip PACS'e STOW-RS gönderilir — **varsayılan açık**, PACS yapılandırılmışsa (`/api/pacs/ready`); kullanıcı kutuyu kaldırabilir.",
    source: "src/components/ReportPrintModal.tsx",
    test: "ihe-swf",
  },
  {
    id: "RAD-23", name: "Report Stored", actor: "Report Repository", level: "partial",
    ours: "STOW yanıtı gönderilen SOP UID ile eşleşen kabul kaydı aranarak doğrulanır.",
    source: "src/app/api/pacs/stow/route.ts",
    test: "stow-response",
    gap: "Kabul kaydı eşleşmezse hata döner; repo tarafındaki sürüm/onay semantiği kurumda.",
  },
  {
    id: "RAD-45", name: "Export Reconciliation", actor: "SWF", level: "absent",
    ours: "Yok.",
    gap: "Gönderilen/gönderilemeyen nesnelerin mutabakat raporu üretilmez.",
  },
];

/** Düzey adları (UI/rapor). */
export const SWF_LEVEL_LABEL: Record<SwfLevel, string> = {
  full: "tam — bizde çalışan yol var",
  partial: "kısmi — tek yön / sınırlı",
  absent: "yok — kurumda",
};

export interface SwfRowProblem {
  id: string;
  problems: string[];
}

export interface SwfAudit {
  total: number;
  full: number;
  partial: number;
  absent: number;
  /** Satır bazlı sorunlar (boş = iç tutarlı). */
  problems: SwfRowProblem[];
  /** Kimlik benzersiz mi, biçim doğru mu. */
  duplicateIds: string[];
  badIdFormat: string[];
  /** Özet metin. */
  summary: string;
  /** Bir satır «uyumlu» sayılabilir mi (kanıtlı full). */
  claimable: number;
}

const ID_RE = /^RAD-\d{1,3}$/;

/**
 * Matrisin **iç tutarlılığını** mekanik denetler:
 *  - kimlik biçimi ve tekilliği,
 *  - `full`/`partial` satırda gerçekten var olan kaynak dosya,
 *  - `full` satırda **gerçekten package.json'da olan** test betiği,
 *  - `absent` satırda kaynak/test iddiası olmaması,
 *  - `absent` satırda `gap` açıklaması bulunması.
 *
 * Bu, IHE uyumu **değildir**; «kanıtsız satır uyumlu sayılmaz» kuralının
 * makineyle uygulanmasıdır.
 */
export function swfAudit(root: string, rows: readonly SwfTransaction[] = SWF_TRANSACTIONS): SwfAudit {
  const pkgPath = path.join(root, "package.json");
  const scripts: Record<string, string> = existsSync(pkgPath)
    ? (JSON.parse(readFileSync(pkgPath, "utf8")) as { scripts?: Record<string, string> }).scripts ?? {}
    : {};

  const seen = new Set<string>();
  const duplicateIds: string[] = [];
  const badIdFormat: string[] = [];
  const problems: SwfRowProblem[] = [];

  for (const r of rows) {
    const p: string[] = [];
    if (!ID_RE.test(r.id)) badIdFormat.push(r.id);
    if (seen.has(r.id)) duplicateIds.push(r.id);
    seen.add(r.id);

    if (r.level === "absent") {
      if (r.source) p.push("`absent` satırda kaynak dosya iddiası var");
      if (r.test) p.push("`absent` satırda test iddiası var");
      if (!r.gap || r.gap.trim().length < 10) p.push("`absent` satırda açıklayıcı `gap` yok");
    } else {
      if (!r.source) p.push("kaynak dosya yok");
      else if (!existsSync(path.join(root, r.source))) p.push(`kaynak dosya diskte yok: ${r.source}`);
      if (r.level === "full") {
        if (!r.test) p.push("`full` satırın test betiği yok");
        else if (!scripts[`test:${r.test}`]) p.push(`package.json'da test:${r.test} betiği yok`);
      }
      if (r.level === "partial" && !r.gap) p.push("`partial` satırda eksik açıklaması yok");
    }
    if (p.length) problems.push({ id: r.id, problems: p });
  }

  const full = rows.filter((r) => r.level === "full").length;
  const partial = rows.filter((r) => r.level === "partial").length;
  const absent = rows.filter((r) => r.level === "absent").length;
  // «İddia edilebilir» = kanıtlı full (kaynak var + test betiği var + sorun yok).
  const claimable = rows.filter((r) => r.level === "full" && !problems.some((x) => x.id === r.id)).length;

  const summary =
    `${rows.length} SWF işlemi: ${full} tam, ${partial} kısmi, ${absent} yok. ` +
    `Kanıtlı iddia edilebilir: ${claimable}/${full} tam satır. ` +
    (problems.length === 0 ? "İç tutarlılık: sorun yok." : `İç tutarlılık: ${problems.length} satırda sorun.`);

  return { total: rows.length, full, partial, absent, problems, duplicateIds, badIdFormat, summary, claimable };
}

/** Rapor metni (indirilebilir belge / SSS için). Metin iddia etmez, ölçer. */
export function swfReportLines(a: SwfAudit, rows: readonly SwfTransaction[] = SWF_TRANSACTIONS): string[] {
  return [
    "IHE SWF — uyum matrisi (kanıt bağlı, iddia değil)",
    "",
    "Bu belge IHE bağlantı testi (Connectathon) sonucu DEĞİLDİR. Her satır bizde",
    "çalışan bir yolu, kaynak dosyasını ve testini gösterir; «tam» yalnız bu üçü",
    "birlikte doğrulandığında kullanılır.",
    "",
    ...rows.map((r) => {
      const t = r.test ? ` · test: ${r.test}` : "";
      const s = r.source ? ` · kaynak: ${r.source}` : "";
      const g = r.gap ? `\n    eksik: ${r.gap}` : "";
      return `${r.id} ${r.name} (${r.actor}) — ${SWF_LEVEL_LABEL[r.level]}${s}${t}\n    bizde: ${r.ours}${g}`;
    }),
    "",
    a.summary,
    "",
    "Sınır: IHE uyumluluğu kurumun bağlantı testinde doğrulanır; bu matris onun yerine geçmez.",
  ];
}
