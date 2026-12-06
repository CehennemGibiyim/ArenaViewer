/**
 * Kurum doz kalitesi deposu — kayıtlı çalışma dozlarını DRL ile karşılaştırır.
 *
 * Sınır: karar vermez — eşleme/oran kuralları `src/lib/doseQuality.ts`.
 * Şema yoksa `null` döner (uç 503): pano «0 aşım» gösterip sessizce yanlış
 * güven vermez.
 */
import { and, eq, gte } from "drizzle-orm";
import { db } from "@/db";
import { doseRecords, studies } from "@/db/schema";
import { dbDownRecently } from "./dbGuard";
import { loadApprovalMode, loadDrl, loadDrlHistory } from "./doseDrlRepo";
import { drlReviewSummary } from "@/lib/doseDrl";
import { loadRegionMap } from "./regionMapRepo";
import { ensureDoseRecordSchema } from "./doseRecordRepo";
import { doseQuality, QUALITY_MAX_RECORDS, type DoseQuality, type QualityStudyInput } from "@/lib/doseQuality";

/**
 * Kurumun son `days` günündeki kayıtlı dozlarından kalite özeti.
 *
 * Kurum kapsamı: `dose_records.org` **ve** `studies.org` eşit — aynı UID iki
 * kurumda bulunabilir; kurum eşitliği olmadan gövde bölümü başka kurumdan
 * okunabilirdi (çalışma satırı da oradan gelir).
 */
export async function loadDoseQuality(p: { org?: string | null; days: number }): Promise<
  (DoseQuality & { drlReview: ReturnType<typeof drlReviewSummary> & { mode: "izin" | "zorunlu" } }) | null
> {
  if (dbDownRecently()) return null;
  if (!(await ensureDoseRecordSchema())) return null;
  const org = (p.org ?? "").trim();
  const since = new Date(Date.now() - p.days * 86_400_000);

  try {
    const rows = await db
      .select({
        studyUid: doseRecords.studyUid,
        totalDlp: doseRecords.totalDlp,
        maxCtdiVol: doseRecords.maxCtdiVol,
        capturedAt: doseRecords.capturedAt,
        stationName: doseRecords.stationName,
        protocolName: doseRecords.protocolName,
        studyStation: studies.stationName,
        studyProtocol: studies.protocolName,
        modality: studies.modality,
        bodyPart: studies.bodyPart,
        seriesDescription: studies.seriesDescription,
      })
      .from(doseRecords)
      .leftJoin(studies, and(eq(studies.studyUid, doseRecords.studyUid), eq(studies.org, doseRecords.org)))
      .where(and(eq(doseRecords.org, org), gte(doseRecords.capturedAt, since)))
      .limit(QUALITY_MAX_RECORDS);

    const records: QualityStudyInput[] = rows.map((r) => ({
      studyUid: r.studyUid,
      totalDlp: Number(r.totalDlp ?? 0),
      maxCtdiVol: Number(r.maxCtdiVol ?? 0),
      modality: r.modality ?? undefined,
      bodyPart: r.bodyPart ?? undefined,
      seriesDescription: r.seriesDescription ?? undefined,
      // Kayıttaki kopya esastır (çalışma sonradan değişse de tutarlı); boşsa
      // çalışma satırından okunur — eski kayıtlar cihaz kırılımına girsin.
      stationName: (r.stationName || r.studyStation || "").trim() || undefined,
      protocolName: (r.protocolName || r.studyProtocol || "").trim() || undefined,
      capturedAt: r.capturedAt ? new Date(r.capturedAt).toISOString() : "",
    }));

    const drl = await loadDrl(org);
    // Kurum eşlemeleri sözlükten önce denenir (radyolog yazımını sabitler).
    const map = await loadRegionMap(org);
    // Onay izi: kalite oranı **onaysız** DRL ile hesaplanıyor olabilir — söylenir.
    const hist = await loadDrlHistory({ org, limit: 50 });
    const drlReview = { ...drlReviewSummary(hist.rows), mode: await loadApprovalMode(org) };
    return { ...doseQuality({ records, drl: drl.entries, windowDays: p.days, regionMap: map.entries }), drlReview };
  } catch {
    return null;
  }
}
