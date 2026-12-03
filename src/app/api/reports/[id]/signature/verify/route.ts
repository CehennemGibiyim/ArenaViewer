import { NextRequest, NextResponse } from "next/server";
import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { auditLogs } from "@/db/schema";
import { audit } from "@/lib/server/audit";
import { authorize } from "@/lib/server/auth";
import { reportAccessFor } from "@/lib/server/privacyRepo";
import { parseSignatureDetails } from "@/lib/esign";
import { scopeForUser } from "@/lib/server/tenantRepo";
import { enterTenantScope } from "@/lib/server/tenantContext";
import {
  acceptableForQualified, normalizeEvidence, receiptKeyConfig, receiptVerificationReady, shortFingerprint,
  verificationSummary, verifyStoredEvidence, type ReceiptEvidence,
} from "@/lib/esignReceipt";

export const dynamic = "force-dynamic";

/**
 * Saklanan NES makbuzlarını **yeniden** doğrular (r-esign, LTV).
 *
 * Neden gerekli: imza anındaki doğrulama yalnız o günün anahtarına/sertifikasına
 * bakar. Yıllar sonra "bu kayıt hâlâ geçerli mi?" sorusu ancak delilin yeniden
 * doğrulanmasıyla yanıtlanır. Sonuç `report.esignature_verify` olarak denetim
 * zincirine yazılır (kim, ne zaman, hangi kayıt, hangi sonuç); orijinal imza
 * satırı **değiştirilmez** — denetim zinciri geriye dönük düzenlenemez.
 *
 * İptal (OCSP/CRL) çevrimiçi sorgulanmaz; delilde yoksa sonuç "kontrol
 * edilemedi" uyarısıyla döner ve nitelik iddiası düşmez, "geçerli" denmez.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const a = await authorize(req, ["radyolog", "yonetici"]);
  if ("error" in a) return a.error;
  const id = Number((await params).id);
  if (!Number.isFinite(id)) return NextResponse.json({ error: "Geçersiz rapor" }, { status: 400 });

  // Satır düzeyi erişim matrisi (f-kimlik-rbac): raporu göremeyen kullanıcı 404 alır.
  enterTenantScope(scopeForUser(a.user)); // istek boyunca kapsam bağlantıya bildirilir (RLS hazırlığı)
  const acc = await reportAccessFor(a.user, id);
  if (!acc.ok) return NextResponse.json({ error: "Rapor bulunamadı" }, { status: 404 });

  const body = (await req.json().catch(() => null)) as { auditId?: unknown; atSigningTime?: unknown } | null;
  const onlyId = body?.auditId === undefined || body.auditId === null ? null : Number(body.auditId);
  if (onlyId !== null && (!Number.isInteger(onlyId) || onlyId < 1)) {
    return NextResponse.json({ error: "Geçersiz kayıt numarası" }, { status: 400 });
  }
  const atSigningTime = typeof body?.atSigningTime === "string" ? body.atSigningTime : undefined;

  const cfg = receiptKeyConfig();
  if (!receiptVerificationReady(cfg)) {
    return NextResponse.json({
      error: "Makbuz doğrulaması yapılandırılmamış: NES_RECEIPT_PUBLIC_KEY, NES_RECEIPT_JWKS veya NES_TRUST_ANCHOR_PEM tanımlanmalı.",
      configured: false,
    }, { status: 409 });
  }

  const rows = await db.select().from(auditLogs)
    .where(and(eq(auditLogs.action, "report.esignature"), eq(auditLogs.entityType, "report"), eq(auditLogs.entityId, String(id))))
    .orderBy(asc(auditLogs.id));
  const target = onlyId === null ? rows : rows.filter((r) => r.id === onlyId);
  if (target.length === 0) {
    return NextResponse.json({ error: "Doğrulanacak imza kaydı bulunamadı." }, { status: 404 });
  }

  const results: {
    auditId: number; evidenceHash: string; status: string; reasons: string[]; warnings: string[];
    keyFingerprint: string; summary: string; qualified: boolean;
  }[] = [];
  let skipped = 0;

  for (const row of target) {
    const rec = parseSignatureDetails(row.details);
    if (!rec) { skipped++; continue; }
    let evidence: ReceiptEvidence | null = null;
    try {
      const details = JSON.parse(row.details) as { evidence?: unknown };
      evidence = details?.evidence ? normalizeEvidence(details.evidence as never) : null;
    } catch { evidence = null; }
    if (!evidence) { skipped++; continue; }

    const v = verifyStoredEvidence(evidence, rec.contentHash, cfg, atSigningTime ? { atSigningTime } : {});
    const qualified = acceptableForQualified(v) && rec.qualified;
    await audit(a.user, "report.esignature_verify", "report", id, {
      targetAuditId: row.id,
      status: v.status,
      reasons: v.reasons,
      warnings: v.warnings,
      evidenceHash: v.evidenceHash,
      signerSubject: v.signerSubject,
      digestMatches: v.digestMatches,
      ...(atSigningTime ? { atSigningTime } : {}),
    });
    results.push({
      auditId: row.id, evidenceHash: v.evidenceHash, status: v.status, reasons: v.reasons,
      warnings: v.warnings, keyFingerprint: shortFingerprint(v.keyFingerprint),
      summary: verificationSummary(v), qualified,
    });
  }

  if (results.length === 0) {
    return NextResponse.json({
      error: "Bu raporda doğrulanabilir makbuz delili olan imza kaydı yok (eski kayıtlar yalnız referans taşır).",
      skipped,
    }, { status: 409 });
  }
  return NextResponse.json({
    ok: true,
    results,
    skipped,
    note: "Sonuç denetim zincirine yazıldı; orijinal imza kaydı değiştirilmedi. İptal kontrolü çevrimiçi yapılmaz.",
  });
}
