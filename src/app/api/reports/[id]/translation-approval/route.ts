import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { audit } from "@/lib/server/audit";
import { reportAccessFor } from "@/lib/server/privacyRepo";
import { scopeForUser } from "@/lib/server/tenantRepo";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { deleteSetting, getSetting, setSetting } from "@/lib/server/settings";
import { BODY_LANGS, type BodyLang } from "@/lib/reportBodyI18n";
import {
  approvalSettingKey, isSha256Hex, parseApprovalRecord, translationSourceHash,
  type TranslationApprovalRecord,
} from "@/lib/translationApproval";

export const dynamic = "force-dynamic";

/**
 * Çeviri onayı (i18n-report-body) — hekim onayının sunucu kaydı.
 *
 * GET    → saklı onay kaydı (varsa) + güncel kaynak özeti. `gecerli` hükmü
 *          istemci saf çekirdekte verir (kaynak+tablo özeti birlikte).
 * POST   → { lang, tableHash, state, coverage }: onayı yazar. Kaynak özeti
 *          **sunucuda** DB'den hesaplanır; istemcinin gönderdiği özet kabul
 *          edilmez. Denetime metin yazılmaz (yalnız dil/durum/kapsam/öbet).
 * DELETE → onayı kaldırır; kayıt yokken sessiz başarı yok (404).
 *
 * Yetki: rapor erişimi (`reportAccessFor`) — başka kurumun raporu 404.
 * Onay, çevirinin doğruluğunu kanıtlamaz; "bu metin+tablo şu hekim
 * tarafından onaylandı" ve ikisinden biri değişince geçersizleşen kaydın
 * kanıtıdır. Kopyalama kapısı arayüz düzeyindedir.
 */

const STATES = ["tam", "kismi", "yok"] as const;

async function loadReport(req: NextRequest, reportId: number) {
  const a = await authorize(req, ["radyolog", "yonetici"]);
  if ("error" in a) return { error: a.error };
  enterTenantScope(scopeForUser(a.user));
  const acc = await reportAccessFor(a.user, reportId);
  if (!acc.ok) return { error: NextResponse.json({ error: "Rapor bulunamadı" }, { status: 404 }) };
  return { a: a.user, row: acc.row.r };
}

const sourceHashOf = (r: {
  clinicalInfo: string; technique: string; findingsText: string; impression: string; recommendation: string;
}) => translationSourceHash({
  clinicalInfo: r.clinicalInfo, technique: r.technique, findingsText: r.findingsText,
  impression: r.impression, recommendation: r.recommendation,
});

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "Geçersiz rapor kimliği" }, { status: 400 });
  const langParam = (req.nextUrl.searchParams.get("lang") ?? "").trim();
  if (!(BODY_LANGS as readonly string[]).includes(langParam)) {
    return NextResponse.json({ error: "lang desteklenen dillerden biri olmalı." }, { status: 400 });
  }
  const loaded = await loadReport(req, id);
  if ("error" in loaded) return loaded.error instanceof NextResponse ? loaded.error : loaded.error;
  const lang = langParam as BodyLang;
  const raw = await getSetting(approvalSettingKey(id, lang)).catch(() => "");
  const approval = parseApprovalRecord(raw);
  return NextResponse.json({ approval, sourceHash: sourceHashOf(loaded.row), lang });
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "Geçersiz rapor kimliği" }, { status: 400 });
  const loaded = await loadReport(req, id);
  if ("error" in loaded) return loaded.error instanceof NextResponse ? loaded.error : loaded.error;
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!b) return NextResponse.json({ error: "Geçersiz gövde" }, { status: 400 });
  const lang = typeof b.lang === "string" ? b.lang : "";
  if (!(BODY_LANGS as readonly string[]).includes(lang) || lang === "tr") {
    return NextResponse.json({ error: "Onay yalnız kaynak dışı bir hedef dil için verilir." }, { status: 400 });
  }
  if (!isSha256Hex(b.tableHash)) {
    return NextResponse.json({ error: "tableHash 64 haneli küçük harf hex olmalı (istemci parmak izi)." }, { status: 400 });
  }
  if (typeof b.state !== "string" || !(STATES as readonly string[]).includes(b.state)) {
    return NextResponse.json({ error: "state «tam», «kismi» ya da «yok» olmalı." }, { status: 400 });
  }
  const coverage = b.coverage;
  if (typeof coverage !== "number" || !Number.isInteger(coverage) || coverage < 0 || coverage > 100) {
    return NextResponse.json({ error: "coverage 0–100 arası tam sayı olmalı." }, { status: 400 });
  }
  const record: TranslationApprovalRecord = {
    v: 1,
    reportId: id,
    lang: lang as BodyLang,
    sourceHash: sourceHashOf(loaded.row),
    tableHash: b.tableHash,
    state: b.state as TranslationApprovalRecord["state"],
    coverage,
    byId: loaded.a.id,
    byName: `${loaded.a.title ? `${loaded.a.title} ` : ""}${loaded.a.fullName}`.trim().slice(0, 120),
    at: new Date().toISOString(),
  };
  await setSetting(approvalSettingKey(id, record.lang), JSON.stringify(record));
  await audit(loaded.a, "report.translation_approve", "report", id, {
    lang: record.lang, state: record.state, coverage: record.coverage, sourceHash: record.sourceHash.slice(0, 12),
  }).catch(() => undefined);
  return NextResponse.json({ ok: true, approval: record });
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "Geçersiz rapor kimliği" }, { status: 400 });
  const langParam = (req.nextUrl.searchParams.get("lang") ?? "").trim();
  if (!(BODY_LANGS as readonly string[]).includes(langParam) || langParam === "tr") {
    return NextResponse.json({ error: "lang desteklenen dillerden biri olmalı." }, { status: 400 });
  }
  const loaded = await loadReport(req, id);
  if ("error" in loaded) return loaded.error instanceof NextResponse ? loaded.error : loaded.error;
  const key = approvalSettingKey(id, langParam as BodyLang);
  const existing = parseApprovalRecord(await getSetting(key).catch(() => ""));
  if (!existing) return NextResponse.json({ error: "Bu dil için onay kaydı yok." }, { status: 404 });
  await deleteSetting(key);
  await audit(loaded.a, "report.translation_approve_clear", "report", id, { lang: existing.lang }).catch(() => undefined);
  return NextResponse.json({ ok: true, cleared: true });
}
