import { NextRequest, NextResponse } from "next/server";
import { asc } from "drizzle-orm";
import { db } from "@/db";
import { reportTemplates } from "@/db/schema";
import { authorize } from "@/lib/server/auth";
import { importPackage, loadPackages, removePackage } from "@/lib/server/templatePackageRepo";
import { LICENSE_CLAIM_VERSION, claimNote, type LicenseClaim, type LicenseKind } from "@/lib/codeLicense";
import { packageAttribution } from "@/lib/templatePackages";

export const dynamic = "force-dynamic";

/**
 * r-template — lisans beyanlı **şablon paketi** içe aktarma ucu.
 *
 * GET — oturumlu herkes: kayıtlı paketlerin özeti + her paketin dipnotu. Şablon
 *       **metinleri** bu yanıtta dönmez (metin `GET /api/templates` ile ve yalnız
 *       paket seçildiğinde okunur); burada kimlik/kaynak/sürüm/lisans izi vardır.
 * POST — yalnız yönetici: `{ package: <paket>, claim: { kind, by? } }`.
 *       Lisanslı kaynakta geçerli beyan yoksa **yükleme yapılmaz** (403).
 *       Doğrulama hatası satır numarasıyla 400 döner; kırpma/atlama yok.
 * DELETE — yalnız yönetici: `?id=<paket kimliği>` paketi geri çeker.
 *
 * Denetim: `template.package_import` / `template.package_remove` — yalnız
 * sayılar, kaynak, sürüm ve beyan türü yazılır; şablon metni denetime girmez.
 *
 * Dürüst sınır: yazılım kurumun lisans sözleşmesini **doğrulamaz**; beyan
 * kaydedilir, sorumluluk kurumdadır. Depoda lisanslı (RSNA/ACR) içerik yoktur.
 */
const noStore = { "Cache-Control": "no-store" } as const;
const WRITE_ROLES = ["yonetici"] as const;

const KINDS: LicenseKind[] = ["snomed-uyelik", "radlex-rsna", "her-ikisi", "lisans-gerekmez"];

function parseClaim(raw: unknown): LicenseClaim | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const kind = o.kind;
  if (!KINDS.includes(kind as LicenseKind)) return null;
  const by = typeof o.by === "string" ? o.by.trim().slice(0, 120) : "";
  return {
    kind: kind as LicenseKind,
    by: by || "—",
    at: new Date().toISOString(),
    version: LICENSE_CLAIM_VERSION,
  };
}

export async function GET(req: NextRequest) {
  const a = await authorize(req);
  if ("error" in a) return a.error;
  const loaded = await loadPackages(a.user.org);
  return NextResponse.json({
    packages: loaded.packages.map((p) => ({
      id: p.id,
      source: p.source,
      version: p.version,
      rows: p.rows.length,
      importedAt: p.importedAt,
      importedBy: p.importedBy,
      claimKind: p.claimKind,
      claimBy: p.claimBy,
      claimAt: p.claimAt,
      attribution: packageAttribution(
        p,
        p.claimKind ? { kind: p.claimKind, by: p.claimBy ?? "—", at: p.claimAt ?? "", version: p.claimVersion ?? 1 } : null,
      ),
      claimNote: p.claimKind ? claimNote(p.claimKind) : "",
      replacedFrom: p.replacedFrom ?? null,
    })),
    dropped: loaded.dropped,
    summary: loaded.summary,
  }, { headers: noStore });
}

export async function POST(req: NextRequest) {
  const a = await authorize(req, [...WRITE_ROLES]);
  if ("error" in a) return a.error;
  const b = (await req.json().catch(() => null)) as { package?: unknown; claim?: unknown } | null;
  if (!b || !b.package) return NextResponse.json({ error: "Paket gövdesi gerekli", code: "govde-yok" }, { status: 400 });

  // Çakışma denetimi için mevcut şablon adları (tohum + elle eklenenler).
  let existingNames: string[] = [];
  try {
    const rows = await db.select({ name: reportTemplates.name }).from(reportTemplates).orderBy(asc(reportTemplates.id));
    existingNames = rows.map((r) => r.name);
  } catch {
    // Kütüphane okunamazsa çakışma denetimi atlanmaz: yükleme reddedilir
    // (aksi hâlde tohum şablonların üzerine sessizce yazılabilirdi).
    return NextResponse.json({ error: "Şablon kütüphanesi okunamadı; paket yüklenmedi.", code: "kutuphane-okunamadi" }, { status: 503 });
  }

  const out = await importPackage({
    raw: b.package,
    claim: parseClaim(b.claim),
    actor: { id: a.user.id, username: a.user.username, org: a.user.org },
    org: a.user.org,
    existingNames,
  });
  if (!out.ok) {
    const status = out.code === "lisans-beyani-yok" ? 403 : out.code === "tohum-cakismasi" || out.code === "yinelenen-ad" ? 409 : 400;
    return NextResponse.json({ error: out.error, code: out.code, ...(out.row ? { row: out.row } : {}) }, { status });
  }
  return NextResponse.json({ ok: true, replaced: out.replaced, summary: out.summary }, { headers: noStore });
}

export async function DELETE(req: NextRequest) {
  const a = await authorize(req, [...WRITE_ROLES]);
  if ("error" in a) return a.error;
  const id = (req.nextUrl.searchParams.get("id") ?? "").trim();
  if (!id) return NextResponse.json({ error: "id gerekli", code: "id-yok" }, { status: 400 });
  const out = await removePackage({ id, actor: { id: a.user.id, username: a.user.username, org: a.user.org }, org: a.user.org });
  if (!out.ok) return NextResponse.json({ error: out.error, code: out.code }, { status: out.code === "bulunamadi" ? 404 : 503 });
  return NextResponse.json({ ok: true }, { headers: noStore });
}
