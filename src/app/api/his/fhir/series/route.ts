import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { audit } from "@/lib/server/audit";
import { loadFhirConfig, fetchFhirRaw } from "@/lib/server/fhirRepo";
import { imagingStudySeriesMap, indexBundleResources, selectFetchableSeries, type FhirResource } from "@/lib/fhirSeries";

export const dynamic = "force-dynamic";

/**
 * ImagingStudy → WADO-RS seri eşlemesi (e-fhir-in kalanı).
 *
 * Neden ayrı uç: görüntüleyici bir çalışmayı açarken "bu çalışmanın serileri
 * nedir ve hangi kökten WADO-RS ile çekilir" sorusunu sorması gerekir. Bu bilgi
 * FHIR'deki `ImagingStudy` kaynağında durur (`series[]`, `endpoint`), PACS
 * kökünde değil. Uç bu kaynağı çeker, **saf** `fhirSeries` modülüyle eşler ve
 * yalnız doğrulanmış serileri döndürür.
 *
 * - **GET `?studyUid=…`** — ImagingStudy'yi `identifier=urn:dicom:uid|urn:oid:<uid>`
 *   ile arar, Bundle'ı `indexBundleResources` ile çözer (Endpoint referansları),
 *   `imagingStudySeriesMap` çıktısını döndürür.
 * - **GET `?imagingStudyId=…`** — bilinen kaynak kimliğiyle doğrudan okur.
 * - `?modality=CT` yalnız o modalitedeki **çekilebilir** serileri süzer.
 *
 * Kimlik: radyolog/yönetici. Yanıt hasta kimliği taşımaz (yalnız UID/seri
 * bilgisi); her çekim denetime `fhir.series_map` olarak yazılır.
 *
 * SINIR: bu uç görüntüyü **indirmez**, yalnız nereden çekileceğini söyler.
 * Endpoint güvenilmezse boş döner ve yapılandırılmış PACS kökünün kullanılacağı
 * yazılır; sunucu tarafında ayrıca SSRF denetimi uygulanır (aşağıda).
 */
const MAX_BUNDLE = 2_000_000; // 2 MB — ImagingStudy Bundle'ı bundan büyükse reddedilir.

function bad(msg: string, status = 400) {
  return NextResponse.json({ error: msg }, { status });
}

/** `urn:dicom:uid` aramasında kullanılacak tanımlayıcı. */
function studyIdentifierParam(uid: string): string {
  return `urn:dicom:uid|urn:oid:${uid}`;
}

export async function GET(req: NextRequest) {
  const a = await authorize(req, ["radyolog", "yonetici"]);
  if ("error" in a) return a.error;

  const cfg = await loadFhirConfig();
  if (!cfg) return bad("FHIR kökü yapılandırılmamış (ayarlar → FHIR).", 409);

  const sp = req.nextUrl.searchParams;
  const studyUid = (sp.get("studyUid") ?? "").trim();
  const imagingStudyId = (sp.get("imagingStudyId") ?? "").trim();
  const modality = (sp.get("modality") ?? "").trim();
  if (!studyUid && !imagingStudyId) return bad("studyUid ya da imagingStudyId gerekir");

  const url = studyUid
    ? `${cfg.baseUrl}/ImagingStudy?identifier=${encodeURIComponent(studyIdentifierParam(studyUid))}&_count=5&_revinclude=Endpoint:study`
    : `${cfg.baseUrl}/ImagingStudy/${encodeURIComponent(imagingStudyId)}?_revinclude=Endpoint:study`;

  let raw: unknown;
  try {
    raw = await fetchFhirRaw(cfg, url);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await audit(a.user, "fhir.series_map", "study", "", { error: msg, studyUid: studyUid || "" });
    return bad(msg, 502);
  }

  const size = Buffer.byteLength(JSON.stringify(raw), "utf8");
  if (size > MAX_BUNDLE) {
    return bad(`FHIR yanıtı çok büyük (${Math.round(size / 1024)} KB > ${MAX_BUNDLE / 1024} KB).`, 413);
  }

  // Bundle → ilk ImagingStudy kaynağı. Yoksa uydurma eşleme üretilmez.
  const idx = indexBundleResources(raw);
  const resources: FhirResource[] = [];
  const rb = raw as Record<string, unknown> | null;
  if (rb && rb.resourceType === "ImagingStudy") resources.push(rb as FhirResource);
  for (const [, res] of idx) {
    if (res.resourceType === "ImagingStudy" && !resources.includes(res)) resources.push(res);
  }
  if (!resources.length) {
    return NextResponse.json({ ok: false, found: false, reason: "FHIR'de bu kimliğe ait ImagingStudy yok." }, { status: 404 });
  }
  if (studyUid) {
    // Yanlış hastanın/tetkikin serilerini göstermemek için UID eşleşmesi zorunlu.
    const hit = resources.find((r) => imagingStudySeriesMap(r).studyUid === studyUid);
    if (!hit) return NextResponse.json({ ok: false, found: false, reason: "Dönen ImagingStudy istenen UID ile eşleşmedi.", studyUid }, { status: 409 });
    resources.splice(0, resources.length, hit);
  }

  const map = imagingStudySeriesMap(resources[0], idx);
  const sel = selectFetchableSeries(map, modality || undefined);
  await audit(a.user, "fhir.series_map", "study", "", {
    studyUid: map.studyUid,
    total: map.total,
    fetchable: map.fetchable,
    wadoRootHost: map.wadoRoot ? safeHost(map.wadoRoot) : "",
  });

  return NextResponse.json({
    ok: true,
    found: true,
    ...map,
    wadoRoot: map.wadoRoot,
    ...(modality ? { modality, selectable: sel.series.map((s) => s.seriesUid), reason: sel.reason } : {}),
  });
}

/** Denetime yalnız host yazılır; tam URL (sorgu/anahtar içerebilir) yazılmaz. */
function safeHost(u: string): string {
  try { return new URL(u).host; } catch { return ""; }
}
