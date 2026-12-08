import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { loadIcdCatalog, saveIcdCatalog } from "@/lib/server/icdRepo";
import {
  addIcdEntry, addRule, icdCatalogSummary, normalizeIcdCatalog, removeIcdEntry, removeRule,
  type InstitutionIcdCatalog,
} from "@/lib/icdCatalog";

export const dynamic = "force-dynamic";

/**
 * Kurum kodlama veritabanı (d-icd): kendi ICD-10 kısa listesi + kendi uygunluk
 * kuralları (ACR benzeri puan 1–9).
 *
 * GET — oturumlu herkes: rapor ekranı öneri listesine kurum kodlarını katar.
 * PUT — yalnız radyolog/yönetici: listeyi **tümüyle** değiştirir (gövde
 *       `{ entries: [...], rules: [...] }`). Bozuk satır sessizce kırpılmaz:
 *       400 + kod + atlanan satır sayısı döner.
 * POST/DELETE — tek kayıt ekle/çıkar; `kind: "entry" | "rule"` (varsayılan
 *       `entry`). Yinelenen 409, sınır/geçersiz 400, bulunamayan 404.
 *
 * Denetim: `template.icd_save` (yalnız kapsam + sayılar + modalite listesi).
 * Lisans sınırı: ACR/ICD tam tablosu buraya **kopyalanmaz**; kurum kendi
 * girdilerini yönetir (`ICD_LICENCE_NOTE`).
 */
const noStore = { "Cache-Control": "no-store" } as const;
const WRITE_ROLES = ["yonetici", "radyolog"] as const;

function bodyOf(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
}

function snapshot(c: InstitutionIcdCatalog) {
  return { entries: c.entries, rules: c.rules, summary: icdCatalogSummary(c) };
}

export async function GET(req: NextRequest) {
  const a = await authorize(req);
  if ("error" in a) return a.error;
  const loaded = await loadIcdCatalog(a.user.org);
  return NextResponse.json(
    {
      entries: loaded.entries,
      rules: loaded.rules,
      summary: loaded.summary,
      dropped: loaded.dropped,
      duplicates: loaded.duplicates,
    },
    { headers: noStore },
  );
}

export async function PUT(req: NextRequest) {
  const a = await authorize(req, [...WRITE_ROLES]);
  if ("error" in a) return a.error;
  const body = bodyOf(await req.json().catch(() => null));
  if (!body || !("entries" in body || "rules" in body)) {
    return NextResponse.json({ error: "entries veya rules gerekli" }, { status: 400, headers: noStore });
  }
  if (("entries" in body && !Array.isArray(body.entries)) || ("rules" in body && !Array.isArray(body.rules))) {
    return NextResponse.json({ error: "entries/rules dizi olmalı", code: "gecersiz" }, { status: 400, headers: noStore });
  }
  const norm = normalizeIcdCatalog({ entries: body.entries ?? [], rules: body.rules ?? [] });
  // Geçersiz satır varsa liste **olduğu gibi** yazılmaz: çağıran düzeltmeli.
  if (norm.dropped > 0) {
    return NextResponse.json(
      { error: `${norm.dropped} satır geçersiz (kod/etiket/terim/puan); liste yazılmadı.`, code: "gecersiz-satir", dropped: norm.dropped },
      { status: 400, headers: noStore },
    );
  }
  const catalog: InstitutionIcdCatalog = { entries: norm.entries, rules: norm.rules };
  const ok = await saveIcdCatalog({
    catalog,
    actor: { id: a.user.id, username: a.user.username, org: a.user.org },
    org: a.user.org,
  });
  if (!ok) return NextResponse.json({ error: "Kodlama veritabanı yazılamadı" }, { status: 503, headers: noStore });
  return NextResponse.json(
    { ok: true, ...snapshot(catalog), duplicates: norm.duplicates },
    { headers: noStore },
  );
}

export async function POST(req: NextRequest) {
  const a = await authorize(req, [...WRITE_ROLES]);
  if ("error" in a) return a.error;
  const body = bodyOf(await req.json().catch(() => null));
  if (!body) return NextResponse.json({ error: "Gövde gerekli" }, { status: 400, headers: noStore });
  const kind = body.kind === "rule" ? "rule" : "entry";
  const current = await loadIcdCatalog(a.user.org);
  const catalog: InstitutionIcdCatalog = { entries: current.entries, rules: current.rules };
  const added = kind === "rule" ? addRule(catalog, body) : addIcdEntry(catalog, body);
  if (!added.ok) {
    const status = added.code === "yinelenen" ? 409 : 400;
    return NextResponse.json({ error: added.error, code: added.code }, { status, headers: noStore });
  }
  const ok = await saveIcdCatalog({
    catalog: added.value,
    actor: { id: a.user.id, username: a.user.username, org: a.user.org },
    org: a.user.org,
  });
  if (!ok) return NextResponse.json({ error: "Kodlama veritabanı yazılamadı" }, { status: 503, headers: noStore });
  return NextResponse.json({ ok: true, ...snapshot(added.value) }, { headers: noStore });
}

export async function DELETE(req: NextRequest) {
  const a = await authorize(req, [...WRITE_ROLES]);
  if ("error" in a) return a.error;
  const body = bodyOf(await req.json().catch(() => null));
  if (!body) return NextResponse.json({ error: "Gövde gerekli" }, { status: 400, headers: noStore });
  const kind = body.kind === "rule" ? "rule" : "entry";
  const current = await loadIcdCatalog(a.user.org);
  const catalog: InstitutionIcdCatalog = { entries: current.entries, rules: current.rules };
  const removed = kind === "rule" ? removeRule(catalog, body) : removeIcdEntry(catalog, body);
  if (!removed.ok) {
    return NextResponse.json({ error: "Silinecek kayıt bulunamadı.", code: removed.code }, { status: 404, headers: noStore });
  }
  const ok = await saveIcdCatalog({
    catalog: removed.value,
    actor: { id: a.user.id, username: a.user.username, org: a.user.org },
    org: a.user.org,
  });
  if (!ok) return NextResponse.json({ error: "Kodlama veritabanı yazılamadı" }, { status: 503, headers: noStore });
  return NextResponse.json({ ok: true, ...snapshot(removed.value) }, { headers: noStore });
}
