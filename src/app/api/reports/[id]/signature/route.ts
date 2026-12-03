import { NextRequest, NextResponse } from "next/server";
import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { auditLogs, reportAddenda, reports, studies } from "@/db/schema";
import { sha256 } from "@/lib/server/auth";
import { reportAccessFor } from "@/lib/server/privacyRepo";
import { audit } from "@/lib/server/audit";
import { authorize } from "@/lib/server/auth";
import {
  buildSignatureRecord, canonicalSignature, isQualifiedMethod, parseSignatureDetails,
  SIGNATURE_METHODS, type SignatureMethod, type SignatureRecordView, type SignatureVerificationView,
} from "@/lib/esign";
import { requestSignature } from "@/lib/server/integrationProviders";
import { providerStatus } from "@/lib/integrationAdapters";
import { scopeForUser } from "@/lib/server/tenantRepo";
import { enterTenantScope } from "@/lib/server/tenantContext";
import {
  acceptableForQualified, certificateFingerprint, normalizeEvidence, receiptKeyConfig, receiptVerificationReady,
  shortFingerprint, verificationSummary, verifyReceipt, verifyStoredEvidence,
  type ReceiptEvidence, type ReceiptVerification,
} from "@/lib/esignReceipt";

export const dynamic = "force-dynamic";

const ACTION = "report.esignature";

async function loadReport(id: number) {
  return (await db.select({ r: reports, s: studies }).from(reports).innerJoin(studies, eq(reports.studyId, studies.id)).where(eq(reports.id, id)).limit(1))[0] ?? null;
}

/**
 * İmza kayıtlarını listeler. Kayıt, denetim zincirinde `report.esignature`
 * eylemi olarak tutulur; ayrı tabloya gerek kalmaz ve zincir bozulmadan geçmiş
 * okunabilir.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const a = await authorize(req);
  if ("error" in a) return a.error;
  const id = Number((await params).id);
  if (!Number.isFinite(id)) return NextResponse.json({ error: "Geçersiz rapor" }, { status: 400 });

  // Satır düzeyi erişim matrisi (f-kimlik-rbac): raporu göremeyen kullanıcı 404 alır.
  enterTenantScope(scopeForUser(a.user)); // istek boyunca kapsam bağlantıya bildirilir (RLS hazırlığı)
  const acc = await reportAccessFor(a.user, id);
  if (!acc.ok) return NextResponse.json({ error: "Rapor bulunamadı" }, { status: 404 });
  const rows = await db.select().from(auditLogs)
    .where(and(eq(auditLogs.action, ACTION), eq(auditLogs.entityType, "report"), eq(auditLogs.entityId, String(id))))
    .orderBy(asc(auditLogs.id));
  // Kayıtlar `{record: "<kanonik JSON>", qualified: bool}` olarak saklanır; istemciye
  // çözülmüş imza kayıtları döndürülür (bozuk satırlar atlanır). addendumId taşıyan
  // kayıtlar ilgili ekle ilişkilendirilir.
  // Her kayıt için makbuz doğrulaması **şimdi** yeniden hesaplanır: saklanan
  // "doğrulandı" damgasına körü körüne güvenmek, anahtar iptal edildikten sonra
  // da nitelikli imza gösterilmesine yol açardı. Delil yoksa nitelik iddia edilmez.
  const cfg = receiptKeyConfig();
  const rowsView: SignatureRecordView[] = [];
  for (const raw of rows) {
    const parsed = parseSignatureDetails(raw.details);
    if (!parsed) continue;
    const ev = storedEvidence(raw.details);
    let verification: SignatureVerificationView | undefined;
    let qualified = false;
    if (ev) {
      const v = verifyStoredEvidence(ev, parsed.contentHash, cfg);
      verification = toView(v, "kayit");
      qualified = isQualifiedMethod(parsed.method) && acceptableForQualified(v) && parsed.qualified;
    }
    rowsView.push({ ...parsed, qualified, verification, evidencePresent: !!ev });
  }
  const nes = providerStatus("signature");
  return NextResponse.json({
    qualifiedAvailable: false,
    records: rowsView,
    nes: {
      mode: nes.mode,
      receiptVerificationConfigured: receiptVerificationReady(cfg),
      note: nes.mode === "live"
        ? "Sağlayıcı canlı; nitelikli imza yalnız doğrulanmış makbuzla kayda geçer."
        : "Sahte/yarım yapılandırma: nitelikli imza kaydı açılmaz (fail-closed).",
    },
  });
}

/** Denetim satırının `details` alanından saklanan makbuz delilini çıkarır. */
function storedEvidence(details: string): ReceiptEvidence | null {
  try {
    const o = JSON.parse(details) as { evidence?: unknown };
    if (!o?.evidence || typeof o.evidence !== "object") return null;
    return normalizeEvidence(o.evidence as never);
  } catch {
    return null;
  }
}

function toView(v: ReceiptVerification, source: "kayit" | "yeniden"): SignatureVerificationView {
  return {
    status: v.status,
    reasons: v.reasons,
    warnings: v.warnings,
    alg: v.alg,
    keyFingerprint: shortFingerprint(v.keyFingerprint),
    signerSubject: v.signerSubject,
    digestMatches: v.digestMatches,
    evidenceHash: v.evidenceHash,
    checkedAt: new Date().toISOString(),
    source,
  };
}

/** Yeni imza kaydı oluşturur. NES sağlayıcısı entegre olmadıkça kayıt nesne nitelikli sayılmaz. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const a = await authorize(req, ["radyolog", "yonetici"]);
  if ("error" in a) return a.error;
  const id = Number((await params).id);
  const rr = await loadReport(id);
  if (!rr) return NextResponse.json({ error: "Rapor bulunamadı" }, { status: 404 });

  const body = (await req.json().catch(() => null)) as { method?: unknown; addendumId?: unknown } | null;
  const method = SIGNATURE_METHODS.some((m) => m.id === body?.method) ? (body!.method as SignatureMethod) : "hesap-parola-mfa";

  // Ek (addendum) imzası: raporun kendisi değil, ek metninin karması mühürlenir.
  const addendumId = body?.addendumId === undefined || body.addendumId === null ? null : Number(body.addendumId);
  if (addendumId !== null && (!Number.isFinite(addendumId) || addendumId < 1)) {
    return NextResponse.json({ error: "Geçersiz ek numarası" }, { status: 400 });
  }

  let record: ReturnType<typeof buildSignatureRecord>;
  if (addendumId !== null) {
    const adden = (await db.select().from(reportAddenda)
      .where(and(eq(reportAddenda.id, addendumId), eq(reportAddenda.reportId, id))).limit(1))[0];
    if (!adden) return NextResponse.json({ error: "Ek bulunamadı" }, { status: 404 });
    record = buildSignatureRecord({
      reportId: id,
      studyUid: rr.s.studyUid ?? "",
      contentHash: sha256(JSON.stringify({ reportId: id, addendumId, text: adden.text })),
      signerName: a.user.fullName,
      signerRegNo: a.user.regNo,
      institution: rr.r.institution || "",
      method,
      version: rr.r.version ?? 0,
      addendumId,
    });
  } else {
    record = buildSignatureRecord({
      reportId: id,
      studyUid: rr.s.studyUid ?? "",
      contentHash: rr.r.contentHash || "",
      signerName: a.user.fullName,
      signerRegNo: a.user.regNo,
      institution: rr.r.institution || "",
      method,
      version: rr.r.version ?? 0,
    });
    // Hash olmayan (taslak) içeriğe imza kaydı düşürülemez.
    if (!record.contentHash) return NextResponse.json({ error: "İmzalanacak onaylı içerik yok (rapor henüz onaylanmadı)." }, { status: 409 });
  }
  // NES yöntemi: adaptör hattından geçer. Sahte servis veya yarım yapılandırma
  // nitelikli imza ÜRETMEZ — 409 ile reddedilir (fail-closed). Yalnız gerçek
  // sağlayıcı makbuzu (mode=live) kayda nitelikli imza olarak geçer.
  let nesRef = "";
  let evidence: ReceiptEvidence | null = null;
  let verification: ReceiptVerification | null = null;
  if (method === "nes-nitelikli") {
    const nes = await requestSignature({ contentHash: record.contentHash, signerName: record.signerName, method });
    if (!nes.ok || nes.mode !== "live") {
      return NextResponse.json({
        error: nes.ok
          ? "Sahte NES servisi nitelikli imza üretmez; gerçek sağlayıcı yapılandırılmalı (NES_GATEWAY_URL + NES_API_KEY)."
          : `NES sağlayıcısı kullanılamıyor: ${nes.detail}`,
        providerMode: nes.mode,
      }, { status: 409 });
    }
    // Canlı sağlayıcı tek başına yetmez: makbuz çevrimdışı doğrulanabilir olmalı.
    evidence = normalizeEvidence((nes.evidence ?? null) as never);
    if (!evidence) {
      return NextResponse.json({
        error: "Sağlayıcı doğrulanabilir makbuz (JWS) döndürmedi; doğrulanamayan referans nitelikli imza sayılmaz.",
        providerMode: nes.mode,
      }, { status: 409 });
    }
    const cfg = receiptKeyConfig();
    // Anahtar ya da güvenilir kök: yalnız makbuzun içindeki sertifikayla doğrulamak
    // "kim imzaladı" sorusunu yanıtlamaz (kendinden imzalı sertifika kanıt değildir).
    if (!receiptVerificationReady(cfg)) {
      return NextResponse.json({
        error: "Makbuz doğrulaması yapılandırılmamış: NES_RECEIPT_PUBLIC_KEY, NES_RECEIPT_JWKS veya "
          + "NES_TRUST_ANCHOR_PEM tanımlanmalı. Bunlar olmadan nitelikli imza kaydı açılmaz.",
        providerMode: nes.mode,
      }, { status: 409 });
    }
    verification = verifyReceipt(evidence, record.contentHash, cfg);
    if (!acceptableForQualified(verification)) {
      return NextResponse.json({
        error: `Makbuz doğrulanamadı — ${verificationSummary(verification)}`,
        verification: toView(verification, "kayit"),
        reasons: verification.reasons,
        status: verification.status,
      }, { status: 409 });
    }
    nesRef = evidence.reference || nes.reference;
  }

  const qualified = isQualifiedMethod(method) && !!verification && acceptableForQualified(verification);
  // Delil ve doğrulama sonucu **birlikte** saklanır: sonraki bir tarihte anahtar
  // ya da sertifika değişse bile o günkü kanıt ve o günkü sonuç görülebilir.
  await audit(a.user, ACTION, "report", id, {
    record: canonicalSignature(record),
    qualified,
    ...(evidence ? { evidence } : {}),
    ...(verification ? {
      verification: {
        ...verification,
        certificateFingerprint: certificateFingerprint(evidence?.certificates?.[0] ?? ""),
      },
    } : {}),
    ...(nesRef ? { providerMode: "live", providerRef: nesRef } : {}),
    ...(addendumId !== null ? { addendumId } : {}),
  });
  return NextResponse.json({
    record,
    qualified,
    ...(verification ? { verification: toView(verification, "kayit") } : {}),
    ...(nesRef ? { provider: { mode: "live", reference: nesRef } } : {}),
    note: qualified
      ? `Nitelikli imza sağlayıcı makbuzuyla kaydedildi ve çevrimdışı doğrulandı${verification?.warnings.length ? ` (uyarı: ${verification.warnings.join(", ")})` : ""}.`
      : "Kayıt denetim zincirine işlendi; NES nitelikli imza için sağlayıcı entegrasyonu gerekir.",
  });
}
