import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { audit } from "@/lib/server/audit";
import { enterMachineScope } from "@/lib/server/machineScope";
import { buildDiagnosticReport, type DiagnosticReportInput } from "@/lib/fhirOut";
import { resultPullConfigFromEnv } from "@/lib/resultPull";
import { loadFhirConfig } from "@/lib/server/fhirRepo";
import { postDiagnosticReport } from "@/lib/server/fhirSend";

export const dynamic = "force-dynamic";

/**
 * Kurum FHIR sunucusuna DiagnosticReport gönderimi (e-fhir-in çıkış yolu).
 * Başlık: x-api-key = HIS_API_KEY ortam değişkeni.
 *
 * Gövde: { patientId, accessionNumber, text, modality?, description?,
 *          bodyPart?, status?, effectiveAt?, studyUid?, id? }
 *
 * Kaynak `buildDiagnosticReport` ile kurulur (zorunlu alan yoksa 400).
 * Hedef kök önce kayıtlı FHIR yapılandırmasından (`loadFhirConfig`), yoksa
 * `FHIR_URL`/`FHIR_TOKEN` ortam değişkenlerinden çözülür — çekim yolu ile
 * aynı kaynaklar. Kök tanımlı değilse kaynak üretilip `sent:false` ile
 * döner; gönderim hiç olmuş gibi bildirilmez. Denetim yalnız erişim
 * numarası ve HTTP sonucunu taşır; hasta numarası/rapor metni yazılmaz.
 */
const str = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim() ? v : undefined;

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

  const input: DiagnosticReportInput = {
    patientId: str(b.patientId) ?? "",
    accessionNumber: str(b.accessionNumber) ?? "",
    modality: str(b.modality),
    description: str(b.description),
    bodyPart: str(b.bodyPart),
    text: str(b.text) ?? "",
    status: str(b.status),
    effectiveAt: str(b.effectiveAt),
    studyUid: str(b.studyUid),
    id: str(b.id),
  };
  const built = buildDiagnosticReport(input);
  if ("error" in built) return NextResponse.json({ error: built.error }, { status: 400 });

  const dbCfg = await loadFhirConfig();
  const envCfg = resultPullConfigFromEnv();
  const baseUrl = (dbCfg?.baseUrl ?? "").trim() || envCfg.baseUrl;
  const token = dbCfg?.token ?? envCfg.token;
  const timeoutMs = dbCfg?.timeoutMs ?? envCfg.timeoutMs;

  if (!baseUrl) {
    await audit(null, "fhir.report_built", "study", input.accessionNumber, {
      accession: input.accessionNumber, sent: false, reason: "no-fhir-base-url",
    });
    return NextResponse.json({
      ok: false, sent: false, id: built.id,
      reason: "FHIR kökü tanımlı değil (FHIR yapılandırması/FHIR_URL); kaynak üretildi, gönderilmedi",
      resource: built,
    });
  }

  try {
    const out = await postDiagnosticReport(baseUrl, token, built, { timeoutMs });
    await audit(null, "fhir.report_send", "study", input.accessionNumber, {
      accession: input.accessionNumber, sent: true, httpStatus: out.status,
    });
    return NextResponse.json({ ok: true, sent: true, httpStatus: out.status, id: built.id, location: out.location });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await audit(null, "fhir.report_send", "study", input.accessionNumber, {
      accession: input.accessionNumber, sent: false, reason: "send-failed",
    });
    return NextResponse.json({ ok: false, sent: false, id: built.id, error: msg }, { status: 502 });
  }
}
