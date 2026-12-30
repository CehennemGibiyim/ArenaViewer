import { NextRequest, NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { reportVersions, reports, studies } from "@/db/schema";
import { audit } from "@/lib/server/audit";
import { authorize, sha256 } from "@/lib/server/auth";
import { createFollowupFromReport } from "@/lib/server/closeLoop";
import { authRequired } from "@/lib/server/auth";
import { reportAccessFor, visibleReportsFor } from "@/lib/server/privacyRepo";
import { encryptionRefusal, encryptText } from "@/lib/server/crypto";
import { missingReviewReasons, sanitizeReviewReasons, sanitizeReviewReasonClasses } from "@/lib/findingReview";
import { mapReport, StudyUidTakenError, upsertStudy, type StudyMeta } from "@/lib/server/studyRepo";
import { reportHistoryQueryLimit, selectReportHistory } from "@/lib/reportHistory";
import { measurementHash, srHashOf, type ReportHashInput } from "@/lib/reportHash";
import { evidenceAuditDetails, sanitizeEvidence } from "@/lib/dictationEvidence";
import { sanitizeReportLinks } from "@/lib/reportLinks";
import { ensureReportLinksColumn } from "@/lib/server/reportLinksRepo";
import { ensureReportReasonClassColumn } from "@/lib/server/reportReasonClassRepo";
import type { Finding, FindingApprovalStatus } from "@/lib/types";
import { log } from "@/lib/server/log";
import { scopeForUser, studyOrgLookupByUid } from "@/lib/server/tenantRepo";
import { canAccessStudyLookup, ingestOrg, tenantConfig } from "@/lib/tenant";
import { enterTenantScope } from "@/lib/server/tenantContext";

export const dynamic = "force-dynamic";
const err = (m: string, s = 400) => NextResponse.json({ error: m }, { status: s });

export async function GET(req: NextRequest) {
  const a = await authorize(req);
  if ("error" in a) return a.error;
  await ensureReportLinksColumn();
  await ensureReportReasonClassColumn();
  enterTenantScope(scopeForUser(a.user)); // istek boyunca kapsam bağlantıya bildirilir (RLS hazırlığı)
  const sp = req.nextUrl.searchParams;
  const pid = sp.get("patientId");
  const uid = sp.get("studyUid");
  const filter = { patientId: pid, studyUid: uid };
  // Satır düzeyi erişim matrisi (t-privacy): kullanıcının görebileceği raporlar.
  const rows = await visibleReportsFor(a.user, uid ?? "");
  const limited = (() => {
    const limit = reportHistoryQueryLimit(filter);
    return limit === null ? rows : rows.slice(-limit).reverse();
  })();
  const history = limited.map((x) => ({ ...mapReport(x.r, x.s), keyImageDataUrl: "" }));
  return NextResponse.json(selectReportHistory(history, filter));
}

interface SaveBody {
  reportId?: number;
  action?: "save" | "approve";
  study: StudyMeta;
  report: {
    mode: string; clinicalInfo: string; technique: string; findingsText: string; impression: string; recommendation: string;
    findingsJson: Finding[]; findingsApproval: Record<string, FindingApprovalStatus>;
    findingsReason?: Record<string, string>;
    /** Gerekçe sınıfları (bulgu id → sınıf); sunucu doğrular (r-review). */
    findingsReasonClass?: Record<string, unknown>;
    triageLevel: string; triageScore: number; aiModel: string; engine: string; modelCard: string;
    keyImageDataUrl: string; institution?: string;
    /** Cümle → bulgu bağları (r-link); sunucu doğrular ve raporda saklar. */
    findingLinks?: unknown;
    /** Ekran ölçümleri metni (snapshot'ta ölçüm hash'i için ayrı gönderilir) */
    measurementsText?: string;
    /**
     * r-dictate: dikte delili (istemci beyanı). Yalnız onayda kabul edilir;
     * metin/hash taşımaz — alan ölçüleri, düzeltme sayısı ve gözden geçirme
     * cevabı denetime yazılır. Şema dışı gövde sessizce düşürülür.
     */
    dictation?: unknown;
  };
}

export async function POST(req: NextRequest) {
  const a = await authorize(req, ["radyolog", "yonetici"]);
  if ("error" in a) return a.error;
  await ensureReportLinksColumn();
  await ensureReportReasonClassColumn();
  enterTenantScope(scopeForUser(a.user)); // istek boyunca kapsam bağlantıya bildirilir (RLS hazırlığı)
  const { user } = a;
  const body = (await req.json().catch(() => null)) as SaveBody | null;
  if (!body?.study?.studyUid || !body.report) return err("Eksik veri");
  const r = body.report;
  const findings = Array.isArray(r.findingsJson) ? r.findingsJson : [];
  const approvals = r.findingsApproval ?? {};
  // Gerekçe yalnız reddedilen/düzenlenen bulgular için ve yalnız temizlenmiş hâlde saklanır.
  const reasons = sanitizeReviewReasons(r.findingsReason, approvals);
  const reasonClasses = sanitizeReviewReasonClasses(r.findingsReasonClass, approvals, reasons);
  // Cümle → bulgu bağları: yalnız raporda gerçekten var olan bulgular hedef olabilir.
  const findingLinks = sanitizeReportLinks(r.findingLinks, { findingIds: new Set(findings.map((f) => f.id)) });
  const linkSummary = {
    total: findingLinks.length,
    linked: findingLinks.filter((l) => l.findingId).length,
    manual: findingLinks.filter((l) => l.manual).length,
  };
  const approve = body.action === "approve";

  // Rapor yazan kullanıcının kurumu: satır baştan o kurumla doğar (RLS WITH CHECK).
  const reportOrg = ingestOrg({ userOrg: user.org, envOrg: process.env.INGEST_ORG, cfg: tenantConfig() });
  // Kurum bilgisi okunamıyorsa **körlemesine yazmayız** (fail-closed).
  // Not: aynı `study_uid` başka kurumda bulunabilir (benzersizlik `(org, uid)`);
  // bu yüzden "başka kurumda var" artık ret nedeni değil — `upsertStudy` zaten
  // **kendi kurumumda** arar/yazar, başka kurumun satırına dokunmaz.
  if (reportOrg) {
    const look = await studyOrgLookupByUid(body.study.studyUid);
    if (look.status === "hata") return err("Kurum bilgisi okunamadı (geçici hata)", 503);
  }
  // Var olan rapor, **çalışma yazılmadan önce** denetlenir: göremediği raporu
  // (başka hekimin ya da başka kurumun) kimliğini bilen biri üzerine yazamaz.
  let current: typeof reports.$inferSelect | undefined;
  if (body.reportId) {
    const acc = await reportAccessFor(user, Number(body.reportId));
    if (!acc.ok) return err("Rapor bulunamadı", 404);
    current = acc.row.r;
    if (current.status === "onaylandi") return err("Onaylı rapor değiştirilemez. Düzeltme için addendum ekleyin.", 409);
    if (acc.row.s.studyUid !== body.study.studyUid) return err("Rapor başka bir çalışmaya ait; bu çalışmaya taşınamaz.", 409);
  }
  let studyId: number;
  let sealed: { clinicalInfo: string; keyImageDataUrl: string };
  try {
    // Şifreleme reddi hiçbir kayıt yazılmadan anlaşılır.
    sealed = { clinicalInfo: encryptText(r.clinicalInfo ?? ""), keyImageDataUrl: encryptText(r.keyImageDataUrl ?? "") };
    ({ id: studyId } = await upsertStudy(body.study, "yerel", reportOrg));
  } catch (e) {
    const refusal = encryptionRefusal(e);
    if (refusal) return err(refusal.error, refusal.status);
    if (e instanceof StudyUidTakenError) return err("Bu StudyInstanceUID bu kurumda zaten kayıtlı", 409);
    throw e;
  }

  let approvedAt: Date | null = null;
  if (approve) {
    // AUTH_MODE=hesap ise onay sahibi oturumdan gelir (gerçek hesap); demo modunda
    // tek operatör profili kullanılır. İki durumda da onay için tüm bulguların
    // gözden geçirilmesi aranır.
    if (!user.fullName.trim()) return err("Onay için Yönetim → Hekim profili bölümünde ad soyad tanımlı olmalı.");
    const pending = findings.filter((f) => (approvals[f.id] ?? "bekliyor") === "bekliyor").length;
    if (pending > 0) return err(`${pending} bulgu henüz gözden geçirilmedi`);
    const missing = missingReviewReasons(findings, approvals, reasons);
    if (missing.length > 0) return err(`Reddedilen/düzenlenen ${missing.length} bulgu için gerekçe yazılmalı`);
    approvedAt = new Date();
  }

  // r-dictate: delil yalnız onayda anlamlıdır; taslak kaydında saklanmaz.
  const dictation = approve ? sanitizeEvidence(r.dictation) : null;

  const version = (current?.version ?? 0) + 1;
  let contentHash = "";
  let signatureMeta = "";
  if (approve && approvedAt) {
    contentHash = sha256(
      JSON.stringify({
        studyUid: body.study.studyUid, technique: r.technique, findingsText: r.findingsText, impression: r.impression,
        recommendation: r.recommendation, findings: findings.map((f) => ({ id: f.id, l: f.label, k: f.keySliceNumber, s: f.severity })),
        approvals, version, approver: { fullName: user.fullName, regNo: user.regNo }, approvedAt: approvedAt.toISOString(),
      })
    );
    signatureMeta = JSON.stringify({
      algo: "SHA-256",
      method: authRequired() ? "Oturum açma ile doğrulanmış kullanıcı onayı" : "Yerel onay — demo modu (oturum tanımlı değil)",
      signer: { fullName: user.fullName, title: user.title, regNo: user.regNo }, signedAt: approvedAt.toISOString(),
      note: "Bu onay, imza sahibinin kimliğini doğrulamaz ve 5070 sayılı Kanun kapsamındaki nitelikli elektronik imza (NES) değildir. Hash yalnızca içerik değişikliğini saptar.",
      // r-dictate: dikte delili imza bloğuna bağlanır — sonradan «dikte yoktu»
      // ya da «okumadan onayladım» iddiası bu kayıtla karşılaştırılır.
      ...(dictation ? { dictation } : {}),
    });
  }

  const values = {
    studyId, status: approve ? "onaylandi" : "taslak", version, mode: r.mode,
    clinicalInfo: sealed.clinicalInfo, technique: r.technique, findingsText: r.findingsText,
    impression: r.impression, recommendation: r.recommendation, findingsJson: findings, findingsApproval: approvals,
    findingsReason: reasons, findingsReasonClass: reasonClasses, findingLinks,
    triageLevel: r.triageLevel, triageScore: r.triageScore, aiModel: r.aiModel, engine: r.engine, modelCard: r.modelCard,
    approvedBy: approve ? user.fullName : "", doctorTitle: approve ? user.title : "", doctorRegNo: approve ? user.regNo : "",
    institution: r.institution ?? "", approvedAt, contentHash, signatureMeta,
    keyImageDataUrl: sealed.keyImageDataUrl, updatedAt: new Date(),
  };

  let reportId: number;
  if (current) {
    // Okuma ile yazma arasında başka bir istek raporu onaylamış/kaydetmiş olabilir.
    const saved = await db.update(reports).set(values)
      .where(and(eq(reports.id, current.id), eq(reports.version, current.version), eq(reports.status, current.status))).returning({ id: reports.id });
    if (!saved[0]) return err("Rapor bu sırada başka bir yerden kaydedildi. Raporu yeniden açıp değişikliği uygulayın.", 409);
    reportId = current.id;
  } else {
    reportId = (await db.insert(reports).values({ ...values, createdBy: user.id }).returning({ id: reports.id }))[0].id;
  }

  await db.insert(reportVersions).values({
    reportId, versionNo: version, action: approve ? "onay" : "kayıt", createdBy: user.id, createdByName: user.fullName,
    snapshot: JSON.stringify({
      status: values.status, technique: r.technique, findingsText: r.findingsText, impression: r.impression,
      recommendation: r.recommendation, findings: findings.map((f) => ({ id: f.id, label: f.label, slice: f.keySliceNumber, severity: f.severity })),
      approvals, reasons, reasonClasses, engine: r.engine, keyImageSha: sha256(r.keyImageDataUrl ?? ""),
      findingLinks,
      // v2: tam bulgu dizisi — eski sürüme geri yükleme bulgu tablosunu da kapsasın diye.
      findingsJson: findings,
      // r-version: ölçüm / SR hash'leri — snapshot kapsamına klinik ölçüm & SR içerikleri eklenir.
      measurementHash: measurementHash(r.measurementsText),
      srHash: srHashOf({
        clinicalInfo: r.clinicalInfo, technique: r.technique, findingsText: r.findingsText,
        impression: r.impression, recommendation: r.recommendation, srMeasurementsText: r.measurementsText,
      } as ReportHashInput),
    }),
  });
  await db.update(studies).set({
    workStatus: approve ? "onayli" : "taslak", triageLevel: r.triageLevel, triageScore: r.triageScore, aiEngine: r.engine, updatedAt: new Date(),
  }).where(eq(studies.id, studyId));
  await audit(user, approve ? "report.approve" : "report.save", "report", reportId, {
    version, studyId, links: linkSummary, ...(approve ? { contentHash } : {}),
    // Dikte kullanıldıysa yalnız sayılar (metin/hash denetime kopyalanmaz).
    ...evidenceAuditDetails(dictation),
  });

  // D2: onaylı rapordaki takip önerisi çalışma listesine yapılan bir görev olarak düşer.
  let followupId: number | null = null;
  if (approve) {
    try {
      followupId = await createFollowupFromReport({
        studyUid: body.study.studyUid,
        reportId,
        modality: body.study.modality ?? "",
        bodyPart: body.study.bodyPart ?? "",
        recommendation: r.recommendation,
      });
      if (followupId) await audit(user, "notify.followup.fromReport", "notification", followupId, { reportId });
    } catch (e) {
      log().error("reports", "takip önerisi oluşturulamadı", { error: e instanceof Error ? e.message : String(e) });
    }
  }

  return NextResponse.json({
    ok: true, reportId, studyId, status: values.status, version, contentHash, followupId,
    approvedAt: approvedAt?.toISOString() ?? null, approvedBy: values.approvedBy, doctorTitle: values.doctorTitle, doctorRegNo: values.doctorRegNo,
  });
}
