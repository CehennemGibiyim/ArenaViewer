/**
 * Kümülatif hasta dozu — saf kurallar.
 *
 * Neden: tek çalışmanın DLP'si «bu inceleme ne kadar doz aldı»yı söyler; asıl
 * klinik soru «**bu hasta** toplamda ne kadar aldı»dır. Bu modül çalışma başına
 * kaydedilen doz özetlerini hasta düzeyinde toplar ve **kurum politikası**
 * eşiklerine göre bilgi/uyarı üretir.
 *
 * Dürüst sınırlar (bilinçli):
 * - Eşikler **klinik sınır değildir**; kurumun kendi politikasıdır (varsayılan
 *   1000 / 3000 mGy·cm yalnızca makul bir başlangıçtır ve `dose.cumThresh` ile
 *   değiştirilir). Etkin doz (mSv) burada hesaplanmaz: bölge bilgisi çalışma
 *   başına değişir, toplamak yanıltıcı olur.
 * - Toplam yalnız **kaydedilmiş** çalışmaları içerir; hiç girilmemiş çalışmalar
 *   toplamda yoktur ve bu açıkça yazılır (`unknownStudies` alanı çağıranda).
 * - Hasta gruplaması `patientId` üzerinden yapılır; aynı hastanın farklı
 *   kimliklerle girildiği kurulumda toplam, kullanıcının **açıkça** yaptığı
 *   eşleştirmelerle (`patientIdentity.ts`) birleştirilir. Otomatik eşleştirme
 *   yoktur; eşleştirme yoksa toplam bölünür.
 */

export const CUM_THRESHOLD_DEFAULT = { infoDlp: 1000, warnDlp: 3000 } as const;
export const CUM_THRESHOLD_KEY = "dose.cumThresh";

/** Makul üst sınırlar: yazım hatasını (ör. 6 000 000) yakalar. */
export const DOSE_RECORD_MAX = { totalDlp: 200000, ctdiVol: 1000, eventCount: 10000 } as const;

export const DOSE_SOURCES = ["pacs", "dosya", "ornek"] as const;
export type DoseSource = (typeof DOSE_SOURCES)[number];

export interface DoseRecordInput {
  studyUid: string;
  totalDlp: number;
  meanCtdiVol?: number;
  maxCtdiVol?: number;
  eventCount: number;
  source: DoseSource;
}

const isUid = (s: string) => /^[0-9]+(\.[0-9]+)*$/.test(s) && s.length <= 64;

const num = (v: unknown): number | undefined | null => {
  if (v === undefined || v === null || v === "") return undefined;
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(String(v).replace(",", ".")) : NaN;
  return Number.isFinite(n) ? n : null;
};

export type DoseRecordParse =
  | { ok: true; record: DoseRecordInput }
  | { ok: false; error: string };

/**
 * İstemciden gelen çalışma dozu kaydını doğrular.
 *
 * - `studyUid` DICOM UID biçiminde olmalı (serbest metin kabul edilmez).
 * - `totalDlp` **pozitif** olmalı: DLP'si olmayan RDSR kümülatif toplama
 *   eklenemez (0 eklemek toplamı bozmaz ama kaydın var olduğu yanılgısını
 *   yaratır — bu yüzden açık hata).
 * - Diğer metrikler opsiyonel; verilirse aralık denetlenir.
 */
export function parseDoseRecordInput(raw: unknown): DoseRecordParse {
  if (!raw || typeof raw !== "object") return { ok: false, error: "Gövde nesne olmalı" };
  const r = raw as Record<string, unknown>;
  const studyUid = typeof r.studyUid === "string" ? r.studyUid.trim() : "";
  if (!isUid(studyUid)) return { ok: false, error: "Geçersiz StudyInstanceUID" };

  const totalDlp = num(r.totalDlp);
  if (totalDlp === undefined) return { ok: false, error: "totalDlp gerekli" };
  if (totalDlp === null) return { ok: false, error: "totalDlp sayı değil" };
  if (totalDlp <= 0) return { ok: false, error: "totalDlp pozitif olmalı (DLP'si olmayan rapor toplama eklenemez)" };
  if (totalDlp > DOSE_RECORD_MAX.totalDlp) return { ok: false, error: `totalDlp en çok ${DOSE_RECORD_MAX.totalDlp} mGy·cm olabilir` };

  const meanCtdiVol = num(r.meanCtdiVol);
  const maxCtdiVol = num(r.maxCtdiVol);
  if (meanCtdiVol === null) return { ok: false, error: "meanCtdiVol sayı değil" };
  if (maxCtdiVol === null) return { ok: false, error: "maxCtdiVol sayı değil" };
  for (const [name, v] of [["meanCtdiVol", meanCtdiVol] as const, ["maxCtdiVol", maxCtdiVol] as const]) {
    if (v !== undefined && (v < 0 || v > DOSE_RECORD_MAX.ctdiVol)) {
      return { ok: false, error: `${name} 0–${DOSE_RECORD_MAX.ctdiVol} mGy aralığında olmalı` };
    }
  }
  if (meanCtdiVol !== undefined && maxCtdiVol !== undefined && meanCtdiVol > maxCtdiVol + 1e-9) {
    return { ok: false, error: "ortalama CTDIvol en yüksek değerden büyük olamaz" };
  }

  const eventCount = num(r.eventCount);
  if (eventCount === null || (eventCount !== undefined && (!Number.isInteger(eventCount) || eventCount < 0 || eventCount > DOSE_RECORD_MAX.eventCount))) {
    return { ok: false, error: `eventCount 0–${DOSE_RECORD_MAX.eventCount} arasında tam sayı olmalı` };
  }

  const source = DOSE_SOURCES.includes(r.source as DoseSource) ? (r.source as DoseSource) : "dosya";
  return {
    ok: true,
    record: {
      studyUid,
      totalDlp,
      ...(meanCtdiVol === undefined ? {} : { meanCtdiVol }),
      ...(maxCtdiVol === undefined ? {} : { maxCtdiVol }),
      eventCount: eventCount ?? 0,
      source,
    },
  };
}

export interface CumThresholds { infoDlp: number; warnDlp: number }

/**
 * Kurum eşiklerini ayardan okur; bozuk/eksik kayıtta **varsayılana döner**
 * (eşik yüzünden panelin çalışmaması anlamsız olur) ve `warnDlp < infoDlp`
 * gibi tutarsızlıkları düzeltir.
 */
export function parseCumThresholds(raw: string | null | undefined): CumThresholds {
  const fallback: CumThresholds = { ...CUM_THRESHOLD_DEFAULT };
  const text = (raw ?? "").trim();
  if (!text) return fallback;
  try {
    const obj = JSON.parse(text) as { infoDlp?: unknown; warnDlp?: unknown };
    const info = num(obj.infoDlp);
    const warn = num(obj.warnDlp);
    const infoDlp = info && info > 0 && info <= DOSE_RECORD_MAX.totalDlp ? info : fallback.infoDlp;
    const warnDlp = warn && warn > 0 && warn <= DOSE_RECORD_MAX.totalDlp ? warn : fallback.warnDlp;
    return { infoDlp, warnDlp: Math.max(warnDlp, infoDlp) };
  } catch {
    return fallback;
  }
}

export interface CumStudy {
  studyUid: string;
  totalDlp: number;
  capturedAt?: string;
  source?: string;
}

export type CumLevel = "normal" | "bilgi" | "uyari";

export interface CumSummary {
  totalDlp: number;
  studyCount: number;
  level: CumLevel;
  /** Bir sonraki eşiğe kalan DLP (yoksa `undefined`). */
  remainingToNext?: number;
  /** Toplama katılmayan (geçersiz) kayıt sayısı — sessiz yutulmaz. */
  ignored: number;
  note: string;
}

/**
 * Çalışma dozlarını hasta düzeyinde toplar.
 *
 * - Aynı `studyUid` birden çok kez gelirse **en yeni kayıt** geçerlidir
 *   (yeniden çekilen RDSR eskisini düzeltir).
 * - Geçersiz DLP (negatif/NaN) toplama girmez, `ignored` sayılır.
 * - Sıralama: en yüksek DLP önce (panelde ilk bakışta görünsün).
 */
export function cumulativeSummary(studies: readonly CumStudy[], thresholds: CumThresholds): CumSummary {
  const byUid = new Map<string, CumStudy>();
  let ignored = 0;
  for (const s of studies) {
    if (!s || !isUid(String(s.studyUid ?? ""))) { ignored++; continue; }
    if (!Number.isFinite(s.totalDlp) || s.totalDlp <= 0) { ignored++; continue; }
    const prev = byUid.get(s.studyUid);
    if (prev) {
      const a = prev.capturedAt ? Date.parse(prev.capturedAt) : 0;
      const b = s.capturedAt ? Date.parse(s.capturedAt) : 0;
      if (b >= a) byUid.set(s.studyUid, s);
      continue;
    }
    byUid.set(s.studyUid, s);
  }
  const list = [...byUid.values()].sort((a, b) => b.totalDlp - a.totalDlp);
  const totalDlp = list.reduce((sum, s) => sum + s.totalDlp, 0);
  const level: CumLevel = totalDlp >= thresholds.warnDlp ? "uyari" : totalDlp >= thresholds.infoDlp ? "bilgi" : "normal";
  const next = level === "normal" ? thresholds.infoDlp : level === "bilgi" ? thresholds.warnDlp : undefined;
  return {
    totalDlp: Math.round(totalDlp * 10) / 10,
    studyCount: list.length,
    level,
    remainingToNext: next === undefined ? undefined : Math.round((next - totalDlp) * 10) / 10,
    ignored,
    note:
      level === "normal"
        ? `Kurum bilgi eşiğinin (${thresholds.infoDlp} mGy·cm) altında.`
        : level === "bilgi"
          ? `Kurum bilgi eşiğini (${thresholds.infoDlp} mGy·cm) aştı; uyarı eşiği ${thresholds.warnDlp} mGy·cm.`
          : `Kurum uyarı eşiğini (${thresholds.warnDlp} mGy·cm) aştı — doz kaydı gözden geçirilmeli.`,
  };
}

export const CUM_LEVEL_LABEL: Record<CumLevel, string> = {
  normal: "Eşik altında",
  bilgi: "Bilgi eşiği aşıldı",
  uyari: "Uyarı eşiği aşıldı",
};

/** Panoya/rapora yapıştırılabilir düz metin (klinik karar aracı değildir). */
export function cumulativeText(summary: CumSummary, thresholds: CumThresholds, studies: readonly CumStudy[] = []): string {
  const lines = [
    `KÜMÜLATİF HASTA DOZU (kayıtlı çalışmalar) — ${summary.studyCount} çalışma`,
    `Toplam DLP: ${summary.totalDlp.toFixed(1)} mGy·cm`,
    `Durum: ${CUM_LEVEL_LABEL[summary.level]} (bilgi ${thresholds.infoDlp} / uyarı ${thresholds.warnDlp} mGy·cm, kurum politikası)`,
  ];
  if (summary.remainingToNext !== undefined) lines.push(`Sonraki eşiğe kalan: ${summary.remainingToNext.toFixed(1)} mGy·cm`);
  if (summary.ignored) lines.push(`Toplama katılmayan kayıt: ${summary.ignored}`);
  for (const s of [...studies].sort((a, b) => b.totalDlp - a.totalDlp)) {
    lines.push(`  • ${s.studyUid} — ${s.totalDlp.toFixed(1)} mGy·cm${s.capturedAt ? ` (${s.capturedAt.slice(0, 10)})` : ""}`);
  }
  lines.push("NOT: Eşikler kurum politikasıdır, klinik sınır değildir; yalnız kaydedilmiş doz raporları toplanır.");
  return lines.join("\n");
}
