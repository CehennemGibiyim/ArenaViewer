/**
 * MPPS olaylarının çalışma kaydına uygulanması (e-hl7-mwl).
 *
 * Klinik kural: MPPS **COMPLETED**, çalışmayı "yapıldı" işaretler ama **onaylamaz**;
 * okuma iş akışı ("bekliyor") başlar. DISCONTINUED (cihaz iptali) çalışma listesine
 * düşmemeli; bu yüzden iptal edilen adım için çalışma **oluşturulmaz**, varsa
 * yalnızca durum alanına "iptal" yazılır ve denetim kaydı bırakılır.
 *
 * Çalışma bulma: MPPS Study Instance UID taşır (birincil anahtar eşleşmesi);
 * taşımıyorsa accession ile eşleşir. İkisi de yoksa olay **reddedilir** —
 * "en yakın çalışmaya yaz" gibi bir tahmin yanlış hastayı işaretler.
 */
import { and, eq, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { studies } from "@/db/schema";
import { audit } from "@/lib/server/audit";
import { decideMppsEffect, type MppsReadResult } from "@/lib/mpps";
import { ingestOrg, tenantConfig, type TenantScope } from "@/lib/tenant";
import { withTenantScope } from "./tenantContext";
import { studyOrgCondition, studyOrgLookupByUid } from "./tenantRepo";

export interface MppsApplyResult {
  applied: boolean;
  /** Eşleşen çalışma id'si (yoksa null). */
  studyId: number | null;
  workStatus: string;
  reason: string;
}

/** MPPS köprüsünün kurum bağlamı: izolasyon açıkken `INGEST_ORG` **zorunludur**. */
export function mppsTenantOrg(): { enabled: boolean; org: string } {
  const cfg = tenantConfig();
  return { enabled: cfg.enabled, org: ingestOrg({ envOrg: process.env.INGEST_ORG, cfg }) };
}

/** Kapsam içindeki çalışmayı bulur (aynı UID/erişim no başka kurumda da olabilir). */
async function findStudy(match: SQL, scope: TenantScope) {
  const org = studyOrgCondition(scope);
  return (await db.select({ id: studies.id, workStatus: studies.workStatus }).from(studies)
    .where(org ? and(match, org) : match)
    .orderBy(studies.id)
    .limit(1))[0];
}

export async function applyMppsEvent(ev: MppsReadResult, actor = "mpps-bridge"): Promise<MppsApplyResult> {
  // Kurum izolasyonu: oturumsuz makine köprüsü kurumu `INGEST_ORG`'dan alır.
  // Tanımsızsa olay **uygulanmaz** (fail-closed) — yanlış kurumun çalışma
  // durumunu değiştirmektense olayı reddetmek doğrudur.
  const t = mppsTenantOrg();
  if (t.enabled && !t.org) {
    await audit(null, "mpps.ignored", "study", ev.studyUid || ev.accession, { reason: "INGEST_ORG tanımsız", actor });
    return { applied: false, studyId: null, workStatus: "", reason: "Kurum izolasyonu açık ama INGEST_ORG tanımsız — olay uygulanmadı" };
  }
  const scope: TenantScope = t.enabled ? { mode: "org", org: t.org, includeUnassigned: true } : { mode: "tum" };
  return withTenantScope(scope, () => applyInScope(ev, actor, scope));
}

async function applyInScope(ev: MppsReadResult, actor: string, scope: TenantScope): Promise<MppsApplyResult> {
  // Eşleşecek çalışma yoksa karar verilemez; UID/erişim numarası zorunlu.
  let row = ev.studyUid ? await findStudy(eq(studies.studyUid, ev.studyUid), scope) : undefined;
  if (!row && scope.mode === "org" && ev.studyUid) {
    const look = await studyOrgLookupByUid(ev.studyUid);
    if (look.status === "hata") {
      return { applied: false, studyId: null, workStatus: "", reason: "Kurum bilgisi okunamadı (geçici hata) — olay uygulanmadı" };
    }
    if (look.status === "ok") {
      await audit(null, "mpps.ignored", "study", ev.studyUid, { reason: "başka kurum", actor });
      return { applied: false, studyId: null, workStatus: "", reason: "Çalışma başka kurumda — olay uygulanmadı" };
    }
  }
  if (!row && ev.accession) row = await findStudy(eq(studies.accession, ev.accession), scope);
  if (!row) {
    if (ev.status === "DISCONTINUED") {
      await audit(null, "mpps.discontinued", "study", ev.studyUid || ev.accession, { accession: ev.accession, actor });
      return { applied: false, studyId: null, workStatus: "", reason: "Adım iptal (DISCONTINUED) — çalışma oluşturulmadı" };
    }
    const probe = decideMppsEffect("", ev);
    return { applied: false, studyId: null, workStatus: probe.workStatus, reason: `Eşleşen çalışma yok (studyUid=${ev.studyUid || "-"}, accession=${ev.accession || "-"})` };
  }

  const decision = decideMppsEffect(row.workStatus, ev);
  if (!decision.apply) {
    await audit(null, ev.status === "DISCONTINUED" ? "mpps.discontinued" : "mpps.ignored", "study", row.id, {
      status: ev.status, workStatus: row.workStatus, reason: decision.reason, actor,
    });
    return { applied: false, studyId: row.id, workStatus: row.workStatus, reason: decision.reason };
  }
  await db.update(studies).set({ workStatus: decision.workStatus, updatedAt: new Date() }).where(eq(studies.id, row.id));
  await audit(null, "mpps.update", "study", row.id, { status: ev.status, workStatus: decision.workStatus, mppsUid: ev.mppsUid, actor });
  return { applied: true, studyId: row.id, workStatus: decision.workStatus, reason: decision.reason };
}
