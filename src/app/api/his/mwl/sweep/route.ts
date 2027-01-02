import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { studies } from "@/db/schema";
import { audit } from "@/lib/server/audit";
import { cronAuth } from "@/lib/server/cronAuth";
import { fetchMwl } from "@/lib/server/pacs";
import { loadMwlEndpoints, loadPacsConfig } from "@/lib/server/pacsConfig";
import { upsertStudy } from "@/lib/server/studyRepo";
import { scopeForUser } from "@/lib/server/tenantRepo";
import { withTenantScope } from "@/lib/server/tenantContext";
import { systemTenantScope } from "@/lib/tenant";
import { mwlFromDicomJson, sortMwl } from "@/lib/mwl";
import { runMwlImportSweep, type MwlSweepDeps } from "@/lib/server/mwlSweep";

export const dynamic = "force-dynamic";

/**
 * MWL otomatik sipariş çekme turu (e-hl7-mwl) — ZAMANLANMIŞ giriş noktası.
 *
 * POST { date?, modality?, stationAE?, org?, dryRun?, limit? }
 *  → MWL öğelerini çekip erişim numarası zaten kayıtlı olmayanları çalışma
 *    listesine işler. Yanıt yalnız sayaçlar; erişim numarası/hasta verisi dönmez.
 *
 * Kimlik: `/api/notifications/sweep` ile aynı kapı (`cronAuth`) — Bearer
 * CRON_SECRET ya da hesap modunda radyolog/yönetici oturumu.
 *
 * Kurum: oturum kurumuna öncelik; Bearer yolunda gövdedeki `org`. İzolasyon
 * açıkken kurumsuz çekim REDDEDİLİR (kurumsuz satır kimsenin listesinde
 * görünmezdi — sessizce boşluğa yazmak yerine açık hata).
 * `dryRun: true` hiçbir kaydı yazmaz; plan sayaçları döner.
 */
export async function POST(req: NextRequest) {
  const gate = await cronAuth(req);
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });

  const body = (await req.json().catch(() => ({}))) as {
    date?: unknown; modality?: unknown; stationAE?: unknown; org?: unknown;
    dryRun?: unknown; limit?: unknown;
  };
  const sessionOrg = gate.via === "session" ? gate.org : "";
  const bodyOrg = typeof body.org === "string" ? body.org.trim() : "";
  if (sessionOrg && bodyOrg && bodyOrg !== sessionOrg) {
    return NextResponse.json({ error: "org, etkin oturum kurumu ile uyuşmuyor" }, { status: 400 });
  }
  const resolvedOrg = sessionOrg || bodyOrg;
  const scope = scopeForUser({ org: resolvedOrg || undefined });
  if (scope.mode === "yok") return NextResponse.json({ error: scope.reason }, { status: 409 });
  const org = scope.mode === "org" ? scope.org : "";

  const cfg = await loadPacsConfig();
  if (!cfg) return NextResponse.json({ error: "PACS yapılandırılmamış (Yönetim → Entegrasyon → PACS)" }, { status: 503 });

  const asStr = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
  const dateRaw = asStr(body.date, 8).replace(/[^0-9]/g, "");
  const date = /^\d{8}$/.test(dateRaw) ? dateRaw : todayDa();
  const limitRaw = Number(body.limit);
  const fetchLimit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(2000, Math.floor(limitRaw)) : 500;

  const deps: MwlSweepDeps = {
    fetchItems: async (q) => {
      const extra = await loadMwlEndpoints();
      const raw = await fetchMwl(cfg, q, extra);
      return sortMwl(mwlFromDicomJson(raw));
    },
    existingAccessions: async (orgId) => {
      const rows = await db
        .select({ accession: studies.accession })
        .from(studies)
        .where(orgId ? eq(studies.org, orgId) : undefined);
      return new Set(rows.map((r) => r.accession).filter(Boolean));
    },
    importOne: async (order, orgId) => upsertStudy({
      studyUid: order.studyUid,
      patientName: order.patientName,
      patientId: order.patientId,
      patientAge: order.patientAge ?? "",
      patientSex: order.patientSex ?? "",
      studyDate: order.studyDate ?? "",
      modality: order.modality,
      bodyPart: order.bodyPart,
      seriesDescription: order.description,
      sliceCount: 0,
      accession: order.accessionNumber,
      indication: order.indication ?? "",
    }, "his", orgId),
  };

  // Kapsam bağlantı bağlamına da bildirilir (RLS açıkken sorgular bu kapsamda koşar).
  const runScope = scope.mode === "tum" ? systemTenantScope() : scope;
  let result;
  try {
    result = await withTenantScope(runScope, () => runMwlImportSweep(deps, {
      org,
      date,
      modality: asStr(body.modality, 16),
      stationAe: asStr(body.stationAE, 16),
      dryRun: body.dryRun === true,
      fetchLimit,
    }));
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 502 });
  }

  await audit(gate.actor, "his.mwl_sweep", "pacs", "", {
    fetched: result.fetched,
    planned: result.planned,
    imported: result.imported,
    created: result.created,
    updated: result.updated,
    skipped: result.skipped,
    dryRun: result.dryRun,
    via: gate.via,
  });
  return NextResponse.json({ ok: true, ...result });
}

function todayDa(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
}
