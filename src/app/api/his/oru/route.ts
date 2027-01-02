import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { audit } from "@/lib/server/audit";
import { enterMachineScope } from "@/lib/server/machineScope";
import { buildOruR01, type OruReportInput } from "@/lib/hl7Oru";
import { sendHl7Mllp } from "@/lib/server/hl7Send";

export const dynamic = "force-dynamic";

/**
 * HBYS/RIS'e ORU^R01 sonuç gönderimi (e-hl7-mwl çıkış yolu).
 * Başlık: x-api-key = HIS_API_KEY ortam değişkeni.
 *
 * Gövde: { patientId, accessionNumber, patientName?, modality?, bodyPart?,
 *          description?, sex?, birthDate?, findings?, impression?,
 *          measurements?: [{label, value, unit?}], status?: "F"|"C"|"P",
 *          reportAt?, controlId? }
 *
 * Mesaj her durumda `buildOruR01` ile kurulur. Gönderim yalnız
 * `HL7_OUTBOUND_HOST` (ve isteğe bağlı `HL7_OUTBOUND_PORT`, varsayılan 2575)
 * tanımlıysa yapılır ve MSA ACK kodu döner. Ev sahibi tanımlı değilse mesaj
 * üretilip `sent:false` + mesaj metniyle döner — gönderim hiç olmuş gibi
 * bildirilmez. Denetim kaydı yalnız erişim numarası, OBX sayısı ve sonuç
 * kodunu taşır; hasta kimliği/rapor metni denetime yazılmaz.
 */
const str = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim() ? v : undefined;

function measurementsOf(raw: unknown): OruReportInput["measurements"] {
  if (!Array.isArray(raw)) return undefined;
  const out: NonNullable<OruReportInput["measurements"]> = [];
  for (const it of raw) {
    if (!it || typeof it !== "object") continue;
    const m = it as Record<string, unknown>;
    if (typeof m.label === "string" && typeof m.value === "number" && Number.isFinite(m.value)) {
      out.push({ label: m.label, value: m.value, unit: str(m.unit), scheme: str(m.scheme) });
    }
  }
  return out.length ? out : undefined;
}

export async function POST(req: NextRequest) {
  const key = process.env.HIS_API_KEY;
  if (!key) return NextResponse.json({ error: "HIS entegrasyonu yapılandırılmamış (HIS_API_KEY)" }, { status: 503 });
  const given = Buffer.from(req.headers.get("x-api-key") ?? "");
  const exp = Buffer.from(key);
  if (given.length !== exp.length || !timingSafeEqual(given, exp)) return NextResponse.json({ error: "Yetkisiz" }, { status: 401 });

  const scope = enterMachineScope();
  if (!scope.ok) return NextResponse.json({ error: scope.error }, { status: scope.status });

  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!b || typeof b !== "object") return NextResponse.json({ error: "JSON gövde gerekli" }, { status: 400 });

  const input: OruReportInput = {
    patientId: str(b.patientId) ?? "",
    accessionNumber: str(b.accessionNumber) ?? "",
    patientName: str(b.patientName),
    modality: str(b.modality),
    bodyPart: str(b.bodyPart),
    description: str(b.description),
    sex: str(b.sex),
    birthDate: str(b.birthDate),
    findings: str(b.findings),
    impression: str(b.impression),
    measurements: measurementsOf(b.measurements),
    status: str(b.status),
    reportAt: str(b.reportAt),
    controlId: str(b.controlId),
  };
  const built = buildOruR01(input);
  if ("error" in built) return NextResponse.json({ error: built.error }, { status: 400 });

  const host = (process.env.HL7_OUTBOUND_HOST ?? "").trim();
  if (!host) {
    await audit(null, "his.oru_built", "study", input.accessionNumber, {
      accession: input.accessionNumber, obx: built.obxCount, sent: false, reason: "no-outbound-host",
    });
    return NextResponse.json({
      ok: false, sent: false, controlId: built.controlId, obxCount: built.obxCount,
      reason: "HL7_OUTBOUND_HOST tanımlı değil; mesaj üretildi, gönderilmedi",
      message: built.message,
    });
  }

  const portRaw = Number(process.env.HL7_OUTBOUND_PORT ?? "2575");
  const port = Number.isInteger(portRaw) && portRaw >= 1 && portRaw <= 65535 ? portRaw : 2575;
  try {
    const ack = await sendHl7Mllp(host, port, built.message);
    await audit(null, "his.oru_send", "study", input.accessionNumber, {
      accession: input.accessionNumber, obx: built.obxCount, sent: true, ackCode: ack.ackCode,
    });
    return NextResponse.json({
      ok: ack.ackCode === "AA", sent: true, ackCode: ack.ackCode,
      controlId: built.controlId, obxCount: built.obxCount,
    }, { status: ack.ackCode === "AA" ? 200 : 502 });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await audit(null, "his.oru_send", "study", input.accessionNumber, {
      accession: input.accessionNumber, obx: built.obxCount, sent: false, reason: "send-failed",
    });
    return NextResponse.json({ ok: false, sent: false, controlId: built.controlId, error: msg }, { status: 502 });
  }
}
