import { NextRequest, NextResponse } from "next/server";
import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { reportTemplates } from "@/db/schema";
import { audit } from "@/lib/server/audit";
import { authorize } from "@/lib/server/auth";
import { SEED } from "@/lib/templates";
import { loadPackages } from "@/lib/server/templatePackageRepo";
import { indicationKey, normalizeIndication } from "@/lib/templateIndications";

export const dynamic = "force-dynamic";

/** Şablon listesi; modalite/bölge/endikasyon/protokol alanlarıyla döner. */
export async function GET(req: NextRequest) {
  const a = await authorize(req);
  if ("error" in a) return a.error;
  // Tohum şablonlar idempotent biçimde tamamlanır: yeni sürümlerde listeye eklenen
  // şablonlar (ör. MR/US/MG seti) eski kurumlara da geçer; elle eklenenler korunur.
  const existing = await db.select({ name: reportTemplates.name }).from(reportTemplates);
  const names = new Set(existing.map((x) => x.name));
  const missing = SEED.filter((s) => !names.has(s.name));
  if (missing.length > 0) await db.insert(reportTemplates).values(missing);

  const sp = req.nextUrl.searchParams;
  const modality = (sp.get("modality") ?? "").trim().toUpperCase();
  const q = (sp.get("q") ?? "").trim().toLocaleLowerCase("tr-TR");
  // Endikasyon süzgeci: yazım/boşluk farkı eşleşmeyi bozmaz; aşırı uzun metin
  // sessizce kırpılmaz (400).
  const indRaw = sp.get("indication") ?? "";
  const ind = normalizeIndication(indRaw);
  if (!ind.ok) return NextResponse.json({ error: ind.error, code: ind.code }, { status: 400 });
  const indKey = indicationKey(ind.value);

  let rows = await db.select().from(reportTemplates).orderBy(asc(reportTemplates.id));
  rows = rows.filter((r) => !modality || r.modality.toUpperCase() === modality);
  if (indKey) rows = rows.filter((r) => indicationKey(r.indication) === indKey);
  if (q) {
    rows = rows.filter((r) =>
      [r.name, r.bodyPart, r.indication, r.protocol].join(" ").toLocaleLowerCase("tr-TR").includes(q)
    );
  }
  // r-template — lisans beyanlı paketler: satırlar şablon kütüphanesine katılır.
  // Paket yüklenemezse (depo hatası) kütüphane yine döner; paket sessizce
  // «yok» sayılmaz, `X-Template-Packages-Dropped` başlığıyla bildirilir.
  //
  // Kimlik: paket satırları **negatif** id alır (kurum şablonlarının seri
  // kimliğiyle çakışmaz). Silme/düzenleme bu satırlarda yapılmaz; satır paketle
  // birlikte gelir ve paket geri çekilince gider — böylece kütüphane ile paket
  // deposu arasında ikinci bir doğruluk kaynağı oluşmaz.
  let pkgRows: Array<Record<string, unknown>> = [];
  let packagesDropped = 0;
  try {
    const loaded = await loadPackages(a.user.org);
    packagesDropped = loaded.dropped;
    let nextId = -1;
    for (const p of loaded.packages) {
      for (const row of p.rows) {
        pkgRows.push({
          id: nextId--,
          ...row,
          packageId: p.id,
          packageSource: p.source,
          packageVersion: p.version,
        });
      }
    }
  } catch {
    packagesDropped = -1; // okunamadı
  }

  const all = [...rows.map(({ createdBy: _c, createdAt: _t, ...r }) => r), ...pkgRows];
  const filtered = all.filter((r) => {
    const mod = String((r as { modality?: string }).modality ?? "").toUpperCase();
    const ind = indicationKey(String((r as { indication?: string }).indication ?? ""));
    if (modality && mod !== modality) return false;
    if (indKey && ind !== indKey) return false;
    if (q) {
      const hay = [(r as { name?: string }).name, (r as { bodyPart?: string }).bodyPart, (r as { indication?: string }).indication, (r as { protocol?: string }).protocol]
        .join(" ").toLocaleLowerCase("tr-TR");
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  const res = NextResponse.json(filtered);
  if (packagesDropped !== 0) res.headers.set("X-Template-Packages-Dropped", String(packagesDropped));
  return res;
}
