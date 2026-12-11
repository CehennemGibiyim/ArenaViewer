import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { audit } from "@/lib/server/audit";
import { scopeForUser } from "@/lib/server/tenantRepo";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { listMeasurements, upsertMeasurements, type MeasurementInput } from "@/lib/server/measurementRepo";
import { canWriteMeasurements, measurementWriteMode } from "@/lib/measurementTenant";

export const dynamic = "force-dynamic";

const MAX_ENTRIES = 500;
const isoDate = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Ölçüm geçmişi (c-measure-history / t-privacy).
 *
 * GET  /api/measurements?patientId=…&label=…  → hastanın yapılandırılmış ölçümleri
 * POST /api/measurements { entries: [{ patientId, studyDate, label, longMm, … }] }
 *
 * Aynı kurum + hasta + tarih + lezyon dörtlüsü tekildir; yeniden gönderim satırı
 * günceller (mükerrer nokta üretmez). Kayıtlar denetim izine yazılır.
 *
 * **Kurum kapsamı (t-privacy):** bu uç eskiden yalnız hasta numarasıyla
 * filtreliyordu; bir kurumun kullanıcısı başka kurumun hasta adını ve
 * ölçümlerini okuyabiliyor, yazımda o satırı ezebiliyordu. Kapsam artık
 * `measurementRepo` içinde **her iki yönde** uygulanır (okuma koşulu + yazımda
 * kurum anahtarı); etkin kurumu olmayan oturum hiçbir satır görmez.
 */
export async function GET(req: NextRequest) {
  const a = await authorize(req);
  if ("error" in a) return a.error;
  const sp = req.nextUrl.searchParams;
  const patientId = (sp.get("patientId") ?? "").trim();
  if (!patientId) return NextResponse.json({ error: "patientId gerekli" }, { status: 400 });
  if (patientId.length > 128) return NextResponse.json({ error: "patientId çok uzun" }, { status: 400 });
  const label = (sp.get("label") ?? "").trim().slice(0, 128);
  const scope = scopeForUser(a.user);
  enterTenantScope(scope); // istek boyunca kapsam bağlantıya bildirilir (RLS hazırlığı)
  const measurements = await listMeasurements(patientId, label, scope);
  return NextResponse.json({ measurements });
}

interface Entry {
  patientId?: unknown; patientName?: unknown; studyDate?: unknown; label?: unknown;
  anatomy?: unknown; kind?: unknown; longMm?: unknown; hu?: unknown; suv?: unknown;
}

const str = (v: unknown, max = 128) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const numOrNull = (v: unknown) => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v.replace(",", ".")) : NaN;
  return Number.isFinite(n) ? n : null;
};

export async function POST(req: NextRequest) {
  const a = await authorize(req);
  if ("error" in a) return a.error;
  const body = (await req.json().catch(() => null)) as { entries?: Entry[] } | null;
  if (!body || !Array.isArray(body.entries) || body.entries.length === 0) {
    return NextResponse.json({ error: "Eksik veri" }, { status: 400 });
  }
  if (body.entries.length > MAX_ENTRIES) return NextResponse.json({ error: "Çok fazla ölçüm" }, { status: 413 });

  const rejected: number[] = [];
  const values: MeasurementInput[] = body.entries.flatMap((e, i) => {
    const patientId = str(e.patientId);
    const studyDate = str(e.studyDate, 10);
    const label = str(e.label);
    const longMm = numOrNull(e.longMm);
    if (!patientId || !isoDate.test(studyDate) || !label || longMm === null || longMm <= 0 || longMm > 500) {
      rejected.push(i);
      return [];
    }
    const hu = numOrNull(e.hu);
    const suv = numOrNull(e.suv);
    return [{
      patientId,
      patientName: str(e.patientName, 200),
      studyDate,
      label,
      anatomy: str(e.anatomy, 200),
      kind: str(e.kind, 40),
      longMm,
      hu: hu === null ? null : hu,
      suv: suv === null ? null : suv,
    }];
  });
  if (values.length === 0) return NextResponse.json({ error: "Geçerli ölçüm yok", rejected }, { status: 400 });

  const scope = scopeForUser(a.user);
  enterTenantScope(scope); // istek boyunca kapsam bağlantıya bildirilir (RLS hazırlığı)
  if (!canWriteMeasurements(scope)) {
    // Etkin kurum yokken yazım reddedilir: `org = ''` anahtarı tüm kurumların
    // geçiş satırlarını paylaşır, biri diğerinin ölçümünü ezerdi.
    return NextResponse.json({
      error: "Etkin kurum seçili değil; ölçüm kaydı kurum kapsamı olmadan yazılamaz.",
      scope: measurementWriteMode(scope),
    }, { status: 409 });
  }
  const saved = await upsertMeasurements(values, scope, a.user.id);
  await audit(a.user, "measurement.save", "patient", values[0].patientId, {
    count: saved,
    studyDate: values[0].studyDate,
  }).catch(() => undefined);
  return NextResponse.json({ ok: true, saved, rejected });
}
