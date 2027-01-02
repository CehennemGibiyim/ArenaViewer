/**
 * FHIR çıkış istemcisi — DiagnosticReport POST.
 *
 * Taşıma katmanıdır; kaynak kurulumu `src/lib/fhirOut.ts`. Hata metinleri
 * yalnız HTTP durumu ve ev sahibi bilgisi taşır; yanıt gövdesi (kaynağın
 * yankısı olabilir) hata yoluna yazılmaz.
 */

export interface FhirPostResult {
  status: number;
  /** Yanıttaki Location başlığı (varsa; yalnız kaynak yolu/kimliği). */
  location?: string;
}

export interface PostDiagnosticReportOptions {
  timeoutMs?: number;
  fetchFn?: typeof fetch;
}

/** `{baseUrl}/DiagnosticReport` adresine kaynak POST eder. 2xx dışı hata fırlatır. */
export async function postDiagnosticReport(
  baseUrl: string,
  token: string,
  resource: unknown,
  opts: PostDiagnosticReportOptions = {},
): Promise<FhirPostResult> {
  const base = baseUrl.replace(/\/+$/, "");
  const url = `${base}/DiagnosticReport`;
  const fetchFn = opts.fetchFn ?? fetch;
  const headers: Record<string, string> = {
    "Content-Type": "application/fhir+json",
    Accept: "application/fhir+json",
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  let res: Response;
  try {
    res = await fetchFn(url, {
      method: "POST",
      headers,
      body: JSON.stringify(resource),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
    });
  } catch (e) {
    throw new Error(`FHIR gönderimi başarısız (${base}): ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!res.ok) {
    throw new Error(`FHIR sunucusu HTTP ${res.status} döndü (${base}/DiagnosticReport)`);
  }
  return { status: res.status, location: res.headers.get("location") ?? undefined };
}
