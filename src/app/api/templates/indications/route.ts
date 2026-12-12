import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import {
  applyChangeRequest, createChangeRequest, decideChangeRequest, loadApprovalPolicy,
  loadCatalog, loadHistory, loadRequests, restoreCatalogVersion, saveApprovalPolicy, saveCatalog,
} from "@/lib/server/indicationCatalogRepo";
import {
  addCatalogEntry, catalogSummary, normalizeCatalog, removeCatalogEntry,
} from "@/lib/indicationCatalog";
import { historySummary } from "@/lib/catalogHistory";
import { approvalPolicy, requestSummary } from "@/lib/catalogApproval";

export const dynamic = "force-dynamic";

/**
 * Kuruma özel endikasyon kataloğu (r-template).
 *
 * GET — oturumlu herkes: rapor ekranı öneri listesine kurum girişlerini katar.
 * PUT — yalnız radyolog/yönetici: listeyi **tümüyle** değiştirir (gövde
 *       `{ entries: [{ modality, bodyPart, label }] }`). Bozuk satır sessizce
 *       kırpılmaz: 400 + kod döner; geçersiz satır sayısı raporlanır.
 * POST/DELETE — tek giriş ekle/çıkar (yönetim ekranının tek satır işlemleri);
 *       yinelenen ekleme 409, sınır aşımı 400.
 * PATCH — sürüm geçmişinden geri yükleme (`{ index }`). Yalnız radyolog/yönetici;
 *       aralık dışı 404, "zaten bu içerik" 409, yazılamadıysa 503. Geri yükleme
 *       denetime `template.indications_restore` olarak yazılır (metin değil).
 *
 * `GET ?view=onay` — onay akışı görünümü: kurum politikası (`zorunlu|serbest`),
 *       ortam politikası (bilgi) ve talep listesi (özet satırla). Oturumlu herkes
 *       okuyabilir; talep açma/karar/uygulama yazma rolleriyle sınırlıdır.
 *
 * GET ayrıca **sürüm geçmişini** döndürür (`history`: zaman, kim, gerekçe, giriş
 * sayısı — metinler dahil, panelin farkı göstermesi için; oturumlu herkese açık).
 *
 * Denetim: `template.indications_save` (yalnız kapsam + sayı + modalite listesi;
 * endikasyon metinleri denetime yazılmaz).
 */
const noStore = { "Cache-Control": "no-store" } as const;
const WRITE_ROLES = ["yonetici", "radyolog"] as const;

function bodyOf(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
}

export async function GET(req: NextRequest) {
  const a = await authorize(req);
  if ("error" in a) return a.error;
  if (req.nextUrl.searchParams.get("view") === "onay") {
    const [policy, requests] = await Promise.all([loadApprovalPolicy(a.user.org), loadRequests(a.user.org)]);
    return NextResponse.json(
      {
        policy,
        // Ortam politikası yalnız **bilgi** olarak döner; kurum ayarı onu ezer.
        envPolicy: approvalPolicy(),
        requests: requests.rows.map((r) => ({ ...r, summary: requestSummary(r) })),
        dropped: requests.dropped,
      },
      { headers: noStore },
    );
  }
  const loaded = await loadCatalog(a.user.org);
  const history = await loadHistory(a.user.org);
  return NextResponse.json(
    {
      entries: loaded.entries,
      summary: loaded.summary,
      dropped: loaded.dropped,
      duplicates: loaded.duplicates,
      history: history.versions,
      historySummary: historySummary(history.versions),
      historyDropped: history.dropped,
    },
    { headers: noStore },
  );
}

export async function PUT(req: NextRequest) {
  const a = await authorize(req, [...WRITE_ROLES]);
  if ("error" in a) return a.error;
  const body = bodyOf(await req.json().catch(() => null));
  if (!body || !("entries" in body)) {
    return NextResponse.json({ error: "entries gerekli" }, { status: 400, headers: noStore });
  }
  if (!Array.isArray(body.entries)) {
    return NextResponse.json({ error: "entries dizi olmalı", code: "gecersiz" }, { status: 400, headers: noStore });
  }
  const norm = normalizeCatalog(body.entries);
  // Geçersiz satır varsa liste **olduğu gibi** yazılmaz: çağıran düzeltmeli.
  if (norm.dropped > 0) {
    return NextResponse.json(
      { error: `${norm.dropped} satır geçersiz (modalite/uzunluk); liste yazılmadı.`, code: "gecersiz-satir", dropped: norm.dropped },
      { status: 400, headers: noStore },
    );
  }
  const ok = await saveCatalog({
    entries: norm.entries,
    actor: { id: a.user.id, username: a.user.username, org: a.user.org },
    org: a.user.org,
  });
  if (!ok) return NextResponse.json({ error: "Endikasyon kataloğu yazılamadı" }, { status: 503, headers: noStore });
  return NextResponse.json(
    { ok: true, entries: norm.entries, summary: catalogSummary(norm.entries), duplicates: norm.duplicates },
    { headers: noStore },
  );
}

export async function POST(req: NextRequest) {
  const a = await authorize(req, [...WRITE_ROLES]);
  if ("error" in a) return a.error;
  const body = bodyOf(await req.json().catch(() => null));
  if (!body) return NextResponse.json({ error: "Gövde gerekli" }, { status: 400, headers: noStore });
  const actor = { id: a.user.id, username: a.user.username, org: a.user.org };

  // ── onay akışı: talep aç ────────────────────────────────────────────────
  if (body.action === "talep") {
    if (!Array.isArray(body.entries)) {
      return NextResponse.json({ error: "entries dizi olmalı", code: "gecersiz" }, { status: 400, headers: noStore });
    }
    const norm = normalizeCatalog(body.entries);
    if (norm.dropped > 0) {
      return NextResponse.json(
        { error: `${norm.dropped} satır geçersiz; talep açılmadı.`, code: "gecersiz-satir", dropped: norm.dropped },
        { status: 400, headers: noStore },
      );
    }
    const out = await createChangeRequest({
      entries: norm.entries,
      reason: String(body.reason ?? ""),
      actor,
      org: a.user.org,
    });
    if (!out.ok) {
      const status = out.code === "yinelenen" ? 409 : out.code === "yazilamadi" ? 503 : 400;
      return NextResponse.json(
        { error: out.error, code: out.code, duplicate: out.duplicate ?? null },
        { status, headers: noStore },
      );
    }
    return NextResponse.json(
      { ok: true, request: { ...out.request, summary: requestSummary(out.request) }, applied: false },
      { headers: noStore },
    );
  }

  // ── onay akışı: onayla / reddet ─────────────────────────────────────────
  if (body.action === "karar") {
    const id = Number(body.id);
    const decision = body.decision === "ret" ? "ret" : body.decision === "onay" ? "onay" : null;
    if (!Number.isInteger(id) || id <= 0 || !decision) {
      return NextResponse.json({ error: "id ve decision (onay|ret) gerekli", code: "gecersiz" }, { status: 400, headers: noStore });
    }
    const out = await decideChangeRequest({
      id, decision, note: String(body.note ?? ""), actor, org: a.user.org,
    });
    if (!out.ok) {
      const status = out.code === "yok" ? 404 : out.code === "yazilamadi" ? 503 : 409;
      return NextResponse.json({ error: out.error, code: out.code }, { status, headers: noStore });
    }
    return NextResponse.json(
      { ok: true, request: { ...out.request, summary: requestSummary(out.request) } },
      { headers: noStore },
    );
  }

  const loaded = await loadCatalog(a.user.org);
  const added = addCatalogEntry(loaded.entries, body);
  if (!added.ok) {
    const status = added.code === "yinelenen" ? 409 : 400;
    return NextResponse.json({ error: added.error, code: added.code }, { status, headers: noStore });
  }
  const ok = await saveCatalog({
    entries: added.value,
    actor: { id: a.user.id, username: a.user.username, org: a.user.org },
    org: a.user.org,
  });
  if (!ok) return NextResponse.json({ error: "Endikasyon kataloğu yazılamadı" }, { status: 503, headers: noStore });
  return NextResponse.json(
    { ok: true, entries: added.value, summary: catalogSummary(added.value) },
    { headers: noStore },
  );
}

export async function DELETE(req: NextRequest) {
  const a = await authorize(req, [...WRITE_ROLES]);
  if ("error" in a) return a.error;
  const body = bodyOf(await req.json().catch(() => null));
  if (!body) return NextResponse.json({ error: "Gövde gerekli" }, { status: 400, headers: noStore });
  const loaded = await loadCatalog(a.user.org);
  const removed = removeCatalogEntry(loaded.entries, body);
  if (!removed.ok) {
    return NextResponse.json({ error: "Silinecek giriş bulunamadı.", code: removed.code }, { status: 404, headers: noStore });
  }
  const ok = await saveCatalog({
    entries: removed.value,
    actor: { id: a.user.id, username: a.user.username, org: a.user.org },
    org: a.user.org,
  });
  if (!ok) return NextResponse.json({ error: "Endikasyon kataloğu yazılamadı" }, { status: 503, headers: noStore });
  return NextResponse.json(
    { ok: true, entries: removed.value, summary: catalogSummary(removed.value) },
    { headers: noStore },
  );
}

export async function PATCH(req: NextRequest) {
  const a = await authorize(req, [...WRITE_ROLES]);
  if ("error" in a) return a.error;
  const body = bodyOf(await req.json().catch(() => null));
  const actor = { id: a.user.id, username: a.user.username, org: a.user.org };

  // ── onaylanmış talebi uygula ────────────────────────────────────────────
  if (body?.apply === "talep") {
    const id = Number(body.id);
    if (!Number.isInteger(id) || id <= 0) {
      return NextResponse.json({ error: "id gerekli", code: "gecersiz" }, { status: 400, headers: noStore });
    }
    const out = await applyChangeRequest({ id, actor, org: a.user.org });
    if (!out.ok) {
      const status = out.code === "yok" ? 404 : out.code === "yazilamadi" ? 503 : 409;
      return NextResponse.json({ error: out.error, code: out.code }, { status, headers: noStore });
    }
    const history = await loadHistory(a.user.org);
    return NextResponse.json(
      {
        ok: true,
        entries: out.entries,
        summary: out.summary,
        request: { ...out.request, summary: requestSummary(out.request) },
        history: history.versions,
        historySummary: historySummary(history.versions),
      },
      { headers: noStore },
    );
  }

  // ── kurum onay politikası ───────────────────────────────────────────────
  if (body?.policy === "zorunlu" || body?.policy === "serbest") {
    const ok = await saveApprovalPolicy({ policy: body.policy, actor, org: a.user.org });
    if (!ok) return NextResponse.json({ error: "Politika yazılamadı" }, { status: 503, headers: noStore });
    return NextResponse.json({ ok: true, policy: body.policy }, { headers: noStore });
  }

  const index = body?.index;
  if (typeof index !== "number" || !Number.isInteger(index)) {
    return NextResponse.json({ error: "index (tam sayı) gerekli", code: "gecersiz" }, { status: 400, headers: noStore });
  }
  const r = await restoreCatalogVersion({
    index,
    actor: { id: a.user.id, username: a.user.username, org: a.user.org },
    org: a.user.org,
  });
  if (!r.ok) {
    const status = r.code === "sürüm-yok" ? 404 : r.code === "aynı-içerik" ? 409 : 503;
    return NextResponse.json({ error: r.error, code: r.code }, { status, headers: noStore });
  }
  const history = await loadHistory(a.user.org);
  return NextResponse.json(
    {
      ok: true,
      entries: r.entries,
      summary: r.summary,
      history: history.versions,
      historySummary: historySummary(history.versions),
    },
    { headers: noStore },
  );
}
