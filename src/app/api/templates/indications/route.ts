import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import {
  loadCatalog, loadHistory, restoreCatalogVersion, saveCatalog,
} from "@/lib/server/indicationCatalogRepo";
import {
  addCatalogEntry, catalogSummary, normalizeCatalog, removeCatalogEntry,
} from "@/lib/indicationCatalog";
import { historySummary } from "@/lib/catalogHistory";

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
