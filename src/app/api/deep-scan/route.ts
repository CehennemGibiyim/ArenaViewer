import { NextRequest, NextResponse } from "next/server";
import { audit } from "@/lib/server/audit";
import { authorize } from "@/lib/server/auth";
import { kneeCompressedLimit, readKneeUpstream } from "@/lib/kneeMaskStream";
import { KneeBodyTimeoutError, readKneeRequest, readKneeWorkerError } from "@/lib/kneeRequestStream";

export const dynamic = "force-dynamic";

/**
 * Yerel derin AI worker (ai-worker/server.py, 127.0.0.1:8787) köprüsü.
 *
 * POST /api/deep-scan  — gövde: gzip(int16 LE HU hacmi); başlıklar: X-Dims, X-Spacing
 * GET  /api/deep-scan  — worker sağlık durumu
 *
 * POST /api/deep-scan?protocol=cxr — tek karelik grafi (gzip float32 LE, Z=1,Y,X);
 *   worker Medical_X DenseNet121 (Apache-2.0) ile 14 sınıflık olasılık + ısı haritası döner.
 *
 * POST /api/deep-scan?protocol=knee — T2 diz MR hacmi (gzip int16 LE, ham sinyal; HU varsayılmaz);
 *   worker nnU-Net v2 cascade (aagatti/nnunet_knee, MIT) 9 yapı maskesi döner:
 *   yanıt application/octet-stream = gzip(uint8 etiket hacmi) + x-dims / x-elapsed-ms başlıkları.
 *   Araştırma amaçlıdır; yırtık/dejenerasyon sınıflaması yapılmaz, klinik karar için kullanılamaz.
 *
 * Hasta verisi yalnızca bu makinedeki worker'a gider; harici/ücretli servis yoktur.
 */
const WORKER = process.env.AI_WORKER_URL || "http://127.0.0.1:8787";
const err = (m: string, s = 400) => NextResponse.json({ error: m }, { status: s });

export async function GET(req: NextRequest) {
  try {
    const r = await fetch(`${WORKER}/health`, { signal: AbortSignal.timeout(3000) });
    const data = (await r.json()) as Record<string, unknown>;
    return NextResponse.json({ ok: true, worker: "up", ...data });
  } catch {
    return NextResponse.json({ ok: false, worker: "down", hint: "ai-worker başlatılmalı (ai-worker/server.py)" });
  }
}

export async function POST(req: NextRequest) {
  const a = await authorize(req);
  if ("error" in a) return a.error;

  const protocol = new URL(req.url).searchParams.get("protocol") ?? "ct-chest";
  if (protocol !== "ct-chest" && protocol !== "ct-head" && protocol !== "cxr" && protocol !== "knee") {
    return err("Geçersiz protocol (ct-chest|ct-head|cxr|knee)");
  }
  // Beyin modeli CPU'da dakikalar sürebilir; protokole göre zaman aşımı.
  const upstreamTimeout = protocol === "ct-head" ? 1_500_000 : protocol === "cxr" ? 120_000 : protocol === "knee" ? 1_500_000 : 300_000;
  // CXR tek karedir: Z=1 zorunludur (worker da doğrular).
  if (protocol === "cxr" && !req.headers.get("x-dims")?.startsWith("1,")) {
    return err("CXR protokolü için X-Dims '1,Y,X' biçiminde olmalı");
  }

  const dims = req.headers.get("x-dims") ?? "";
  const spacing = req.headers.get("x-spacing") ?? "";
  if (!/^\d{1,7},\d{1,7},\d{1,7}$/.test(dims)) return err("X-Dims başlığı geçersiz (Z,Y,X bekleniyor)");
  if (!/^\d+(\.\d+)?,\d+(\.\d+)?,\d+(\.\d+)?$/.test(spacing)) return err("X-Spacing başlığı geçersiz (sz,sy,sx bekleniyor)");
  if (protocol === "knee") {
    const values = dims.split(",").map(Number);
    try {
      if (values.some((n) => !Number.isSafeInteger(n) || n < 1) || values[0] < 4) throw new Error("dims");
      kneeCompressedLimit(values[0] * values[1] * values[2]);
    } catch { return err("Diz hacim boyutları geçersiz veya sınırı aşıyor"); }
    // Pozitif ve sonlu olmak, kaynak DICOM doğruluğu/fiziksel hizalama kanıtı değildir.
    if (spacing.split(",").some((part) => !Number.isFinite(Number(part)) || Number(part) <= 0)) {
      return err("Diz aralıkları sonlu ve pozitif olmalı");
    }
  }

  const kneeCancelled = () => err("Diz isteği istemci tarafından iptal edildi", 499);
  if (protocol === "knee" && req.signal.aborted) return kneeCancelled();

  let body: Buffer;
  if (protocol === "knee") {
    try {
      body = Buffer.from(await readKneeRequest(req, dims.split(",").map(Number)));
    } catch (error) {
      if (req.signal.aborted) return kneeCancelled();
      if (error instanceof KneeBodyTimeoutError) return err("Diz istek gövdesi okuma süresi doldu", 408);
      return err("Diz istek gövdesi çok büyük veya okunamadı", 413);
    }
    if (req.signal.aborted) return kneeCancelled();
  } else {
    body = Buffer.from(await req.arrayBuffer());
  }
  if (body.length < 8) return err("Boş veya çok küçük veri");
  if (body.length > 700 * 1024 * 1024) return err("Veri çok büyük (700 MB sınırı)", 413);

  let upstream: Response;
  try {
    upstream = await fetch(`${WORKER}/infer?dims=${dims}&spacing=${spacing}&protocol=${protocol}`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: new Uint8Array(body),
      // Diz yolunda istemci sinyali upstream bağlantısına da taşınır; bu,
      // worker'da başlamış model hesabının durduğu anlamına gelmez.
      signal: protocol === "knee"
        ? AbortSignal.any([req.signal, AbortSignal.timeout(upstreamTimeout)])
        : AbortSignal.timeout(upstreamTimeout),
    });
  } catch {
    if (protocol === "knee" && req.signal.aborted) return kneeCancelled();
    return err("Yerel AI worker'a ulaşılamadı (127.0.0.1:8787). Yerel çıkarım için ai-worker başlatılmalı.", 502);
  }

  // Diz MR segmentasyonu ikili maske hacmi döner: gzip(uint8) + x-dims/x-elapsed-ms.
  if (protocol === "knee") {
    if (req.signal.aborted) {
      void upstream.body?.cancel().catch(() => {});
      return kneeCancelled();
    }
    if (!upstream.ok) {
      const message = await readKneeWorkerError(upstream);
      // Worker meşgul veya model kullanılamıyor: genel ağ geçidi hatasıyla karıştırma.
      return req.signal.aborted ? kneeCancelled() : err(message, upstream.status === 503 ? 503 : 502);
    }
    const inputDims = dims.split(",").map(Number);
    const outDims = upstream.headers.get("x-dims") ?? "";
    let buf: Uint8Array;
    try {
      buf = await readKneeUpstream(upstream, inputDims);
    } catch {
      if (req.signal.aborted) return kneeCancelled();
      return err("Worker maske boyutları veya yanıt gövdesi geçersiz", 502);
    }
    if (req.signal.aborted) return kneeCancelled();
    const elapsed = upstream.headers.get("x-elapsed-ms") ?? "";
    try {
      await audit(a.user, "ai.knee_seg", "study", (req.headers.get("x-study-uid") ?? "").slice(0, 64), {
        dims, protocol, bytes: buf.length,
      });
    } catch { /* denetim kaydı zorunlu değil */ }
    if (req.signal.aborted) return kneeCancelled();
    return new NextResponse(new Uint8Array(buf), {
      status: 200,
      headers: {
        "Content-Type": "application/octet-stream",
        "Cache-Control": "no-store",
        "x-dims": outDims,
        "x-elapsed-ms": elapsed,
      },
    });
  }

  const data = (await upstream.json().catch(() => null)) as
    | { error?: string; boxes?: unknown[]; scores?: unknown[] }
    | null;
  if (!upstream.ok || !data) return err((data as { error?: string } | null)?.error ?? `Yerel AI worker hatası (${upstream.status})`, 502);

  try {
    await audit(a.user, "ai.deep_scan", "study", (req.headers.get("x-study-uid") ?? "").slice(0, 64), {
      boxes: Array.isArray(data.boxes) ? data.boxes.length : 0,
      classes: Array.isArray(data.scores)
        ? data.scores.filter((c: unknown) => typeof c === "object" && c !== null && (c as { positive?: boolean }).positive === true).length
        : 0,
      dims,
      protocol,
    });
  } catch { /* denetim kaydı zorunlu değil */ }

  return NextResponse.json(data);
}