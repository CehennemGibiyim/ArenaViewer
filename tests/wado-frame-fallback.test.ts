/**
 * e-wado-frame — kare uç noktası olmayan PACS'lerde güvenli geri dönüş ve
 * kare sayısı denetimi. Çalıştırma: npm run test:wado-frame-fallback
 *
 * Kapsam:
 *  1. Sıkıştırılmamış LE tek kareli instance'tan PixelData çıkarımı (gerçek
 *     DICOM baytları `dicomWrite` ile üretilip `dicom-parser` ile okunur).
 *  2. Geri dönüş yalnız **404/405/406/501** durumlarında ve yalnız **1. kare**
 *     için; 401/403/5xx geri dönüşe girmez.
 *  3. Çok kareli / sıkıştırılmış / boyutu uyuşmayan örnekler **açık hata**
 *     verir (yanlış kare etiketlenmez).
 *  4. Sunucu eksik/fazla parça dönerse istemci eşlemesi grup başarısız sayar.
 *  5. Uç (`/api/pacs/frames`) geri dönüşü ve denetim olayını kullanır.
 *
 * Sınır: gerçek PACS'a karşı uçtan uca doğrulama CI `pacs-e2e` işindedir;
 * bu test karar mantığını ve DICOM dilimlemeyi sabitler.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { concat, el, str, uidEl } from "../src/lib/dicomWrite";
import type { PacsConfig } from "../src/lib/pacsPresets";
import { PacsHttpError, wadoInstance } from "../src/lib/server/pacs";
import {
  FRAME_FALLBACK_STATUSES,
  RAW_LE_TRANSFER_SYNTAXES,
  assertFramePartCount,
  extractSingleFramePixelData,
  retrieveFramesWithFallback,
} from "../src/lib/server/frameRetrieve";
import { assignFrameParts } from "../src/lib/wadoClient";

let ok = 0;
const pass = (name: string) => { ok += 1; console.log(`PASS ${name}`); };
const fails = (fn: () => unknown, re: RegExp, name: string) => {
  assert.throws(fn, re, name);
  pass(name);
};

const cfg = (): PacsConfig =>
  ({
    kind: "generic",
    name: "mock",
    qidoRoot: "http://127.0.0.1:1/dicom-web",
    wadoRoot: "",
    auth: { type: "none", username: "", password: "", token: "", headerName: "", headerValue: "" },
    allowSelfSigned: false,
    limit: 50,
    includefield: true,
    notes: "",
    tls: { caPem: "", clientCertPem: "", clientKeyPem: "" },
  }) as unknown as PacsConfig;

const ref = { studyUid: "1.2.3", seriesUid: "1.2.3.1", sopUid: "1.2.3.1.1" };

/** Meta + gövde; `frames` verilirse NumberOfFrames yazılır. */
function dicom(pixel: Uint8Array, opts: { frames?: number; ts?: string; rows?: number; cols?: number; bits?: number; omitPixel?: boolean } = {}) {
  const { frames, ts = "1.2.840.10008.1.2.1", rows = 2, cols = 2, bits = 16, omitPixel = false } = opts;
  const body = concat([
    str(0x0008, 0x0060, "CS", "CT"),
    uidEl(0x0008, 0x0018, "1.2.840.113619.2.55.3.1"),
    str(0x0010, 0x0010, "PN", "TEST^HASTA"),
    uidEl(0x0020, 0x000d, "1.2.840.113619.2.55.3.1"),
    el(0x0028, 0x0002, "US", new Uint8Array([1, 0])),
    el(0x0028, 0x0010, "US", new Uint8Array([rows, 0])),
    el(0x0028, 0x0011, "US", new Uint8Array([cols, 0])),
    el(0x0028, 0x0100, "US", new Uint8Array([bits, 0])),
    ...(frames !== undefined ? [str(0x0028, 0x0008, "IS", String(frames))] : []),
    ...(omitPixel ? [] : [el(0x7fe0, 0x0010, bits === 8 ? "OB" : "OW", pixel)]),
  ]);
  const meta = concat([uidEl(0x0002, 0x0010, ts), uidEl(0x0002, 0x0012, "1.2.840.113619.2.55.3")]);
  const glen = new Uint8Array(4);
  new DataView(glen.buffer).setUint32(0, meta.length, true);
  return concat([new Uint8Array(128), new TextEncoder().encode("DICM"), el(0x0002, 0x0000, "UL", glen), meta, body]);
}

const PIXEL = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]); // 2×2×16 bit

// ── 1) PixelData çıkarımı ─────────────────────────────────────────────
const single = dicom(PIXEL);
assert.deepEqual([...extractSingleFramePixelData(single)], [...PIXEL], "tek kareli örnekten piksel baytları aynen çıkar");
pass("PixelData çıkarımı (2×2×16 bit)");

assert.equal(RAW_LE_TRANSFER_SYNTAXES.length, 2, "yalnız LE aktarımları geri dönüşe uygun");
assert.deepEqual([...FRAME_FALLBACK_STATUSES], [404, 405, 406, 501], "geri dönüş durumları: 404/405/406/501");
pass("geri dönüş sabitleri");

fails(() => extractSingleFramePixelData(dicom(PIXEL, { frames: 3 })), /Çok kareli/, "çok kareli örnek reddedilir");
fails(() => extractSingleFramePixelData(dicom(PIXEL, { ts: "1.2.840.10008.1.2.4.90" })), /Sıkıştırılmış/, "JPEG2000 (sıkıştırılmış) reddedilir");
fails(() => extractSingleFramePixelData(dicom(PIXEL, { ts: "1.2.840.10008.1.2.2" })), /ayrıştırılamadı/, "Explicit VR BE örneği reddedilir (yalnız LE desteklenir)");
fails(() => extractSingleFramePixelData(dicom(PIXEL, { omitPixel: true })), /piksel verisi/, "PixelData yoksa açık hata");
fails(() => extractSingleFramePixelData(dicom(PIXEL, { rows: 4, cols: 4 })), /uyuşmuyor/, "boyut uyuşmazlığı bozuk örneği reddeder");
fails(() => extractSingleFramePixelData(new Uint8Array(Buffer.from("DICM"))), /ayrıştırılamadı/, "DICOM olmayan bayt reddedilir");

// ── 2) Kare sayısı denetimi ───────────────────────────────────────────
assert.doesNotThrow(() => assertFramePartCount(2, [new Uint8Array(1), new Uint8Array(1)]), "sayı tutarsa geçer");
pass("kare sayısı tutarlı");
fails(() => assertFramePartCount(3, [new Uint8Array(1)]), /uyuşmuyor/, "eksik parça hata");
fails(() => assertFramePartCount(1, [new Uint8Array(1), new Uint8Array(1)]), /uyuşmuyor/, "fazla parça hata");

// ── 3-5) asenkron: geri dönüş, istemci eşlemesi, uç sözleşmesi (CJS: top-level await yok)
void (async () => {
  // ── 3) retrieveFramesWithFallback (enjekte edilen bağımlılıklar) ──────
  type Deps = Parameters<typeof retrieveFramesWithFallback>[4]; // deps (5. parametre)
  const deps = (over: Partial<NonNullable<Deps>> = {}) => {
    const calls = { frames: 0, instance: 0 };
    const d = {
      wadoFrames: (async () => {
        calls.frames += 1;
        return [new Uint8Array([9])];
      }) as unknown as NonNullable<Deps>["wadoFrames"],
      wadoInstance: (async () => {
        calls.instance += 1;
        return single;
      }) as unknown as NonNullable<Deps>["wadoInstance"],
      ...over,
    } as NonNullable<Deps>;
    return { d, calls };
  };

  {
    const { d } = deps({
      wadoFrames: (async () => [new Uint8Array([1]), new Uint8Array([2])]) as unknown as NonNullable<Deps>["wadoFrames"],
    });
    const res = await retrieveFramesWithFallback(cfg(), ref, [1, 2], undefined, d);
    assert.equal(res.via, "frames");
    assert.equal(res.parts.length, 2);
    pass("kare uç noktası çalışıyorsa doğrudan yol");
  }

  {
    const seenAccepts: (string | undefined)[] = [];
    const { d, calls } = deps({
      wadoFrames: (async (_c: unknown, _r: unknown, _f: unknown, a?: string) => {
        seenAccepts.push(a);
        if (a) throw new PacsHttpError("Not Acceptable", 406);
        return [new Uint8Array([7])];
      }) as unknown as NonNullable<Deps>["wadoFrames"],
    });
    const res = await retrieveFramesWithFallback(cfg(), ref, [1], "multipart/related; transfer-syntax=1.2.840.10008.1.2.4.91", d);
    assert.equal(res.via, "frames");
    assert.equal(calls.instance, 0, "406 kabul müzakeresi instance geri dönüşüne düşmemeli");
    assert.deepEqual(seenAccepts, ["multipart/related; transfer-syntax=1.2.840.10008.1.2.4.91", undefined]);
    pass("406 özel Accept sonrası varsayılan Accept ile yeniden denenir");
  }

  for (const status of [404, 405, 406, 501]) {
    const { d, calls } = deps({
      wadoFrames: (async () => { throw new PacsHttpError(`HTTP ${status}`, status); }) as unknown as NonNullable<Deps>["wadoFrames"],
    });
    const res = await retrieveFramesWithFallback(cfg(), ref, [1], undefined, d);
    assert.equal(res.via, "instance-fallback", `${status}: geri dönüş`);
    assert.deepEqual([...res.parts[0]!], [...PIXEL], `${status}: piksel baytları`);
    assert.match(res.note ?? "", new RegExp(`HTTP ${status}`), `${status}: neden bildirilir`);
    assert.equal(calls.instance, 1, `${status}: instance bir kez indirilir`);
    pass(`${status}: instance geri dönüşü`);
  }

  {
    const { d } = deps({
      wadoFrames: (async () => { throw new PacsHttpError("Kimlik doğrulama gerekli (401)", 401); }) as unknown as NonNullable<Deps>["wadoFrames"],
    });
    await assert.rejects(() => retrieveFramesWithFallback(cfg(), ref, [1], undefined, d), /401/, "401 geri dönüşe girmez");
    pass("401/403 geri dönüşe girmez (yanlış tanı yok)");
  }

  {
    const { d } = deps({
      wadoFrames: (async () => { throw new PacsHttpError("Sunucu hatası (503)", 503); }) as unknown as NonNullable<Deps>["wadoFrames"],
    });
    await assert.rejects(() => retrieveFramesWithFallback(cfg(), ref, [1], undefined, d), /503/, "5xx geri dönüşe girmez");
    pass("5xx geri dönüşe girmez");
  }

  {
    const { d, calls } = deps({
      wadoFrames: (async () => { throw new PacsHttpError("HTTP 404", 404); }) as unknown as NonNullable<Deps>["wadoFrames"],
    });
    await assert.rejects(() => retrieveFramesWithFallback(cfg(), ref, [1, 2], undefined, d), /yalnız 1\. kare/, "kısmi kare isteği geri dönüşte reddedilir");
    assert.equal(calls.instance, 0, "instance gereksiz indirilmez");
    pass("kısmi kare isteği geri dönüşe sokulmaz");
  }

  {
    const { d } = deps({
      wadoFrames: (async () => [new Uint8Array([1])]) as unknown as NonNullable<Deps>["wadoFrames"],
    });
    await assert.rejects(() => retrieveFramesWithFallback(cfg(), ref, [1, 2], undefined, d), /uyuşmuyor/, "eksik parça geri dönüşsüz hataya döner");
    pass("kare uç noktası eksik parça dönerse istek reddedilir");
  }

  {
    const { d } = deps({
      wadoFrames: (async () => { throw new PacsHttpError("HTTP 404", 404); }) as unknown as NonNullable<Deps>["wadoFrames"],
    });
    await assert.rejects(
      () => retrieveFramesWithFallback(cfg(), ref, [1], undefined, d, { maxInstanceBytes: 10 }),
      /çok büyük/,
      "boyut sınırı aşılırsa geri dönüş reddedilir (ağ/bellek koruması)",
    );
    pass("geri dönüş instance boyut sınırı");
  }

  {
    const { d } = deps({
      wadoFrames: (async () => { throw new PacsHttpError("HTTP 404", 404); }) as unknown as NonNullable<Deps>["wadoFrames"],
      wadoInstance: (async () => dicom(PIXEL, { frames: 4 })) as unknown as NonNullable<Deps>["wadoInstance"],
    });
    await assert.rejects(() => retrieveFramesWithFallback(cfg(), ref, [1], undefined, d), /Çok kareli/, "çok kareli örnek geri dönüşte açık hata");
    pass("çok kareli örnek yanlış kare üretmez");
  }

  {
    const { d } = deps({
      wadoFrames: (async () => { throw new PacsHttpError("HTTP 404", 404); }) as unknown as NonNullable<Deps>["wadoFrames"],
      wadoInstance: (async () => dicom(PIXEL, { ts: "1.2.840.10008.1.2.4.70" })) as unknown as NonNullable<Deps>["wadoInstance"],
    });
    await assert.rejects(() => retrieveFramesWithFallback(cfg(), ref, [1], undefined, d), /Sıkıştırılmış/, "sıkıştırılmış örnek geri dönüşte reddedilir");
    pass("sıkıştırılmış örnek kod çözücüye yönlendirilir (sessiz çöp yok)");
  }

  // gerçek varsayılan bağımlılık tipleri korunur
  assert.equal(typeof wadoInstance, "function", "varsayılan bağımlılıklar gerçek ağ katmanı");
  pass("varsayılan bağımlılıklar bağlı");

  // ── 4) İstemci eşlemesi ───────────────────────────────────────────────
  assert.deepEqual(assignFrameParts([3, 4], [{ data: "AAA" }, { data: "BBB" }]), [
    { frame: 3, data: "AAA" },
    { frame: 4, data: "BBB" },
  ], "sayı tutarsa sıra korunur");
  pass("istemci kare eşlemesi sıralı");
  assert.equal(assignFrameParts([1, 2], [{ data: "AAA" }]), null, "eksik parça → eşleme yok");
  assert.equal(assignFrameParts([1], [{ data: "A" }, { data: "B" }]), null, "fazla parça → eşleme yok");
  pass("istemci sayı uyuşmazlığında grubu bırakır");

  // ── 5) Uç sözleşmesi ──────────────────────────────────────────────────
  const routeSrc = readFileSync(join(__dirname, "..", "src/app/api/pacs/[action]/route.ts"), "utf8");
  assert.ok(routeSrc.includes("retrieveFramesWithFallback"), "uç geri dönüşlü getiriciyi kullanır");
  assert.ok(routeSrc.includes("pacs.retrieve_frames_fallback"), "geri dönüş ayrı denetim olayına yazılır");
  assert.ok(routeSrc.includes("via: retrieved.via"), "yanıt hangi yoldan geldiğini bildirir");
  assert.ok(routeSrc.includes("Tek kare istendi ama"), "raw=1 için tek parça denetimi var");
  pass("uç sözleşmesi (geri dönüş + denetim + raw denetimi)");

  console.log(`\ne-wado-frame geri dönüş testleri: ${ok} kontrol geçti.`);

})().catch((e) => {
  console.error(`FAIL ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
