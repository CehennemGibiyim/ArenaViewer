/**
 * MDR / ISO 14971 risk dosyası motoru (t-mdr).
 *
 * `docs/RISK_YONETIMI.md` insan tarafından okunur; bu modül aynı tablonun
 * **makine tarafından denetlenebilir** hâlini üretir:
 *  - ÖKP = O × Ş aritmetiği, kalan risk (RR) ≤ başlangıç kuralı, kontrollerin
 *    boş olmaması, kimlik tekilliği ve belge ↔ kayıt uyumu,
 *  - ISO 14971 kabul düzeyleri (kabul edilebilir / ALARP / kabul edilemez),
 *  - IEC 62304 yazılım güvenlik sınıfı **önerisi** (azaltıcı kontrollerden ÖNCE
 *    şiddet: 3 → C, 2 → B, 1 → A).
 *
 * Sınır: sınıf **öneridir**; resmî atama ve risk kabulü üretici kurumundadır.
 * Modül yalnız okur/hesaplar; belgeyi değiştirmez.
 */

export type RiskLevel = "kabul-edilebilir" | "alarp" | "kabul-edilemez";

/** ISO 14971 için kullanılan basit matris: 1–3 olasılık × 1–3 şiddet. */
export const MAX_PROBABILITY = 3;
export const MAX_SEVERITY = 3;
/** Bu puandan itibaren risk kabul edilemez sayılır (dokümanla aynı eşik). */
export const UNACCEPTABLE_SCORE = 6;
/** Kalan riski kabul edilemez olan satır için gereken en kısa gerekçe. */
export const MIN_ACCEPTANCE_CHARS = 20;

export interface RiskRegisterRow {
  id: string;
  /** Belgedeki bölüm (Genel / CXR / BT toraks / BT beyin). */
  section: string;
  hazard: string;
  harm: string;
  probability: number;
  severity: number;
  /** Azaltıcı kontroller sonrası kalan risk puanı. */
  residual: number;
}

export interface ParsedRiskRow extends RiskRegisterRow {
  controls: string;
  /** Belgedeki sıra numarası (hata mesajlarında kullanılır). */
  line: number;
}

export type RiskIssueKind =
  | "sutun-sayisi"
  | "kimlik"
  | "sayisal"
  | "okp-uyusmuyor"
  | "rr-buyuk"
  | "kontrol-yok"
  | "hasar-yok"
  | "yinelenen-kimlik"
  | "kayit-uyusmuyor";

export interface RiskIssue {
  kind: RiskIssueKind;
  /** Sorunlu satırın kimliği (okunabildiyse). */
  id?: string;
  message: string;
}

export function riskScore(probability: number, severity: number): number {
  return probability * severity;
}

/** Puan → kabul düzeyi. Eşikler dokümanla aynıdır (≥6 kabul edilemez). */
export function acceptability(score: number): RiskLevel {
  if (!Number.isFinite(score) || score <= 0) return "kabul-edilemez"; // bilinmeyen puan güvenli tarafa yazılır
  if (score >= UNACCEPTABLE_SCORE) return "kabul-edilemez";
  if (score <= 2) return "kabul-edilebilir";
  return "alarp";
}

export const LEVEL_TR: Record<RiskLevel, string> = {
  "kabul-edilebilir": "kabul edilebilir",
  alarp: "ALARP (makul ölçüde düşük)",
  "kabul-edilemez": "kabul edilemez",
};

const intOf = (s: string): number | null => (/^\d+$/.test(s.trim()) ? Number(s.trim()) : null);

const cellsOf = (line: string): string[] =>
  line.replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());

const SEPARATOR = /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?$/;

/**
 * Markdown risk tablolarını ayrıştırır ve tutarlılık sorunlarını döndürür.
 * Bilinmeyen/yeni satır biçimleri sessizce yutulmaz: `sutun-sayisi` hatası verir.
 */
export function parseRiskDoc(markdown: string): {
  rows: ParsedRiskRow[];
  issues: RiskIssue[];
  sections: string[];
} {
  const rows: ParsedRiskRow[] = [];
  const issues: RiskIssue[] = [];
  const sections: string[] = [];
  const seen = new Set<string>();
  let section = "";
  let lineNo = 0;

  for (const rawLine of String(markdown ?? "").split(/\r?\n/)) {
    lineNo++;
    const line = rawLine.trim();
    const heading = /^##\s+(.+)$/.exec(line);
    if (heading) {
      section = heading[1] ?? "";
      sections.push(section);
      continue;
    }
    if (!line.startsWith("|") || SEPARATOR.test(line)) continue;
    const cells = cellsOf(line);
    if (cells[0] === "#") continue; // başlık satırı
    if (cells.length < 8) {
      issues.push({ kind: "sutun-sayisi", message: `satır ${lineNo}: ${cells.length} sütun (8 beklenir)` });
      continue;
    }
    const [id, hazard, harm, oRaw, sRaw, okpRaw, controls, rrRaw] = cells;
    const rid = id ?? "";
    if (!/^[A-Z]\d+$/.test(rid)) {
      issues.push({ kind: "kimlik", message: `satır ${lineNo}: geçersiz risk kimliği "${rid}"` });
      continue;
    }
    if (seen.has(rid)) issues.push({ kind: "yinelenen-kimlik", id: rid, message: `yinelenen risk kimliği: ${rid}` });
    seen.add(rid);

    const p = intOf(oRaw ?? "");
    const s = intOf(sRaw ?? "");
    const okp = intOf(okpRaw ?? "");
    const rr = intOf(rrRaw ?? "");
    if (p === null || s === null || okp === null || rr === null) {
      issues.push({ kind: "sayisal", id: rid, message: `${rid}: O/Ş/ÖKP/RR sayı olmalı` });
      continue;
    }
    if (p < 1 || p > MAX_PROBABILITY || s < 1 || s > MAX_SEVERITY) {
      issues.push({ kind: "sayisal", id: rid, message: `${rid}: O ve Ş 1–3 aralığında olmalı` });
      continue;
    }
    if (okp !== riskScore(p, s)) {
      issues.push({ kind: "okp-uyusmuyor", id: rid, message: `${rid}: ÖKP ${okp} ≠ ${p}×${s}=${riskScore(p, s)}` });
    }
    if (rr < 1 || rr > 9) {
      issues.push({ kind: "sayisal", id: rid, message: `${rid}: RR 1–9 aralığında olmalı` });
    } else if (rr > okp) {
      issues.push({ kind: "rr-buyuk", id: rid, message: `${rid}: kalan risk (${rr}) başlangıç riskinden (${okp}) büyük` });
    }
    if (!controls || controls === "—" || controls === "-") {
      issues.push({ kind: "kontrol-yok", id: rid, message: `${rid}: azaltıcı kontrol boş` });
    }
    if (!harm || harm.length < 3) {
      issues.push({ kind: "hasar-yok", id: rid, message: `${rid}: olası hasar yazılmamış` });
    }
    if (!hazard || hazard.length < 3) {
      issues.push({ kind: "hasar-yok", id: rid, message: `${rid}: tehlike tanımı yazılmamış` });
    }
    rows.push({ id: rid, section, hazard, harm, probability: p, severity: s, residual: rr, controls, line: lineNo });
  }
  return { rows, issues, sections };
}

/** Belgede `- T1: gerekçe` biçimindeki kabul gerekçelerini okur. */
export function parseAcceptances(markdown: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const rawLine of String(markdown ?? "").split(/\r?\n/)) {
    // `- T1: ...` ve kalın yazım `- **T1**: ...` aynı kabul edilir.
    const m = /^\s*[-*]\s+\*{0,2}([A-Z]\d+)\*{0,2}\s*:\s*(.+)$/.exec(rawLine.trim());
    const id = m?.[1];
    const text = (m?.[2] ?? "").trim();
    if (id && text) out.set(id, text);
  }
  return out;
}

export interface AssessedRisk extends RiskRegisterRow {
  score: number;
  initialLevel: RiskLevel;
  residualLevel: RiskLevel;
  /** Kalan risk başlangıçtan yüksek — kontrol işe yaramamış demektir. */
  worsened: boolean;
  /** Kalan risk kabul edilemez: kurumsal kabul gerekçesi zorunlu. */
  needsAcceptance: boolean;
}

export interface RiskAssessment {
  rows: AssessedRisk[];
  counts: {
    total: number;
    initialUnacceptable: number;
    residual: Record<RiskLevel, number>;
  };
  unacceptableIds: string[];
  alarpIds: string[];
  worsenedIds: string[];
  maxSeverity: number;
}

export function assessRiskRegister(rows: readonly RiskRegisterRow[]): RiskAssessment {
  const assessed: AssessedRisk[] = rows.map((r) => {
    const score = riskScore(r.probability, r.severity);
    const residualLevel = acceptability(r.residual);
    return {
      ...r,
      score,
      initialLevel: acceptability(score),
      residualLevel,
      worsened: r.residual > score,
      needsAcceptance: residualLevel === "kabul-edilemez",
    };
  });
  const residual: Record<RiskLevel, number> = { "kabul-edilebilir": 0, alarp: 0, "kabul-edilemez": 0 };
  for (const r of assessed) residual[r.residualLevel]++;
  return {
    rows: assessed,
    counts: {
      total: assessed.length,
      initialUnacceptable: assessed.filter((r) => r.initialLevel === "kabul-edilemez").length,
      residual,
    },
    unacceptableIds: assessed.filter((r) => r.residualLevel === "kabul-edilemez").map((r) => r.id),
    alarpIds: assessed.filter((r) => r.residualLevel === "alarp").map((r) => r.id),
    worsenedIds: assessed.filter((r) => r.worsened).map((r) => r.id),
    maxSeverity: assessed.reduce((m, r) => Math.max(m, r.severity), 0),
  };
}

export interface SoftwareClassProposal {
  class: "A" | "B" | "C" | "bilinmiyor";
  /** Sınıfı belirleyen satırlar (en yüksek şiddet). */
  drivers: string[];
  rationale: string;
  /** Sınıf yalnız öneridir; resmî atama üreticide. */
  note: string;
}

/**
 * IEC 62304 §4.3 sınıf önerisi: sınıf, **azaltıcı kontrollerden önceki** olası
 * hasarın şiddetine göre belirlenir. Kayıt boşsa sınıf uydurulmaz.
 */
export function proposeSoftwareClass(rows: readonly RiskRegisterRow[]): SoftwareClassProposal {
  const note = "Öneridir; yazılım güvenlik sınıfının resmî ataması ve gerekçesi üretici kurumdadır (IEC 62304 §4.3).";
  if (rows.length === 0) {
    return { class: "bilinmiyor", drivers: [], rationale: "Risk kaydı boş; sınıf önerilemez.", note };
  }
  const max = rows.reduce((m, r) => Math.max(m, r.severity), 0);
  const drivers = rows.filter((r) => r.severity === max).map((r) => r.id);
  const cls: SoftwareClassProposal["class"] = max >= 3 ? "C" : max === 2 ? "B" : "A";
  const why =
    max >= 3
      ? "en az bir tehlikede ölüm/ciddi yaralanma olası (şiddet 3)"
      : max === 2
        ? "en yüksek şiddet 2: ciddi olmayan yaralanma olası"
        : "şiddet 1: yaralanma olası değil";
  return { class: cls, drivers, rationale: `${why}.`, note };
}

/** Uyum dosyası ve panel için kısa, kimliksiz özet. */
export function riskDossierSummary(rows: readonly RiskRegisterRow[]) {
  const a = assessRiskRegister(rows);
  const cls = proposeSoftwareClass(rows);
  return {
    total: a.counts.total,
    initialUnacceptable: a.counts.initialUnacceptable,
    residual: a.counts.residual,
    unacceptableIds: a.unacceptableIds,
    alarpIds: a.alarpIds,
    worsenedIds: a.worsenedIds,
    safetyClass: cls.class,
    safetyClassRationale: cls.rationale,
    note:
      a.counts.total === 0
        ? "Risk kaydı boş; risk yönetimi özeti üretilemedi."
        : a.unacceptableIds.length
          ? `Kalan riski kabul edilemez ${a.unacceptableIds.length} satır için kurumsal kabul gerekçesi zorunlu.`
          : "Kalan riskler kabul edilebilir/ALARP düzeyinde; yine de üretici onayı gerekir.",
  };
}

export interface RiskDocVerification {
  assessment: RiskAssessment;
  safetyClass: SoftwareClassProposal;
  issues: RiskIssue[];
  /** Kalan riski kabul edilemez olup belgede gerekçesi olmayan satırlar. */
  missingAcceptance: string[];
  /** Gerekçe metni kısa olan satırlar. */
  weakAcceptance: string[];
  /** Belge ile tipli kayıt arasındaki farklar. */
  drift: string[];
  consistent: boolean;
}

/** Tipli risk kaydı ile markdown belgesini karşılaştırır. */
export function verifyRiskDoc(markdown: string, register: readonly RiskRegisterRow[]): RiskDocVerification {
  const { rows, issues } = parseRiskDoc(markdown);
  const acceptances = parseAcceptances(markdown);
  const assessment = assessRiskRegister(rows);
  const safetyClass = proposeSoftwareClass(rows);
  const missingAcceptance = assessment.unacceptableIds.filter((id) => !acceptances.has(id));
  const weakAcceptance = assessment.unacceptableIds.filter((id) => {
    const t = acceptances.get(id) ?? "";
    return !!t && t.length < MIN_ACCEPTANCE_CHARS;
  });

  const drift: string[] = [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const reg of register) {
    const doc = byId.get(reg.id);
    if (!doc) { drift.push(`${reg.id}: belgede yok`); continue; }
    if (doc.probability !== reg.probability || doc.severity !== reg.severity || doc.residual !== reg.residual) {
      drift.push(
        `${reg.id}: kayıt O${reg.probability}/Ş${reg.severity}/RR${reg.residual} ≠ belge O${doc.probability}/Ş${doc.severity}/RR${doc.residual}`,
      );
    }
  }
  const registerIds = new Set(register.map((r) => r.id));
  for (const doc of rows) if (!registerIds.has(doc.id)) drift.push(`${doc.id}: tipli kayıtta yok`);

  return {
    assessment,
    safetyClass,
    issues,
    missingAcceptance,
    weakAcceptance,
    drift,
    consistent: issues.length === 0 && missingAcceptance.length === 0 && weakAcceptance.length === 0 && drift.length === 0,
  };
}

/** İnsan okunur tek paragraf (panel/CLI). Kimlik veya hasta verisi içermez. */
export function riskReportLine(v: RiskDocVerification): string {
  const s = v.assessment.counts;
  return (
    `${s.total} risk · başlangıçta kabul edilemez ${s.initialUnacceptable} · ` +
    `kalan: ${s.residual["kabul-edilemez"]} kabul edilemez, ${s.residual.alarp} ALARP, ${s.residual["kabul-edilebilir"]} kabul edilebilir · ` +
    `IEC 62304 önerisi: Sınıf ${v.safetyClass.class}`
  );
}
