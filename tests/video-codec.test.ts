/**
 * w-export "MP4 çıktısı": kapsayıcı seçimi ve indirme adı.
 *
 * Neden: MediaRecorder desteği tarayıcıya göre değişir. MP4 desteklenmiyorsa
 * ".mp4" uzantılı WebM indirmek sessiz bozulmadır (paylaşılan raporda açılmaz).
 * Bu test seçimin yalnız **gerçekten desteklenen** biçimden yapıldığını ve
 * uzantının seçimle aynı kaynaktan geldiğini doğrular.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { cineVideoFileName, pickVideoMime } from "../src/lib/videoCodec";

let pass = 0;
const ok = (c: boolean, m: string) => { assert.ok(c, m); pass++; console.log(`PASS ${m}`); };
const destek = (...mimes: string[]) => (m: string) => mimes.includes(m);

{
  const c = pickVideoMime(destek("video/mp4;codecs=avc1.42E01E", "video/webm;codecs=vp9"));
  assert.ok(c);
  ok(c!.container === "mp4" && c!.mime === "video/mp4;codecs=avc1.42E01E" && c!.ext === ".mp4", "MP4 destekleniyorsa H.264 Baseline seçilir");
  ok(/H\.264/.test(c!.label), "etiket gerçek kodeği söyler");
  ok(cineVideoFileName("CT", 0, 9, c!) === "cine-CT-1-10.mp4", "dosya adı 1 tabanlı ve .mp4");
}

{
  const c = pickVideoMime(destek("video/webm;codecs=vp8"))!;
  ok(c.container === "webm" && c.mime === "video/webm;codecs=vp8" && c.ext === ".webm", "MP4 yoksa WebM/VP8'e düşer");
  ok(cineVideoFileName("MR", 4, 4, c) === "cine-MR-5-5.webm", "uzantı gerçek kapsayıcıdan gelir");
}

{
  const c = pickVideoMime(destek("video/webm"))!;
  ok(c.container === "webm" && c.mime === "video/webm", "yalnız genel WebM varsa o seçilir");
}

{
  ok(pickVideoMime(() => false) === null, "hiçbir kodlayıcı yoksa null (sessiz yanlış biçim yok)");
  const c = pickVideoMime((m) => {
    if (m.startsWith("video/mp4")) throw new Error("patladı");
    return m === "video/webm;codecs=vp9";
  });
  ok(!!c && c.container === "webm", "isTypeSupported hata verirse aday atlanır, kayıt düşmez");
}

{
  const c = pickVideoMime(destek("video/mp4;codecs=avc1.42E01E", "video/webm;codecs=vp9"), { prefer: "webm" })!;
  ok(c.container === "webm" && c.mime === "video/webm;codecs=vp9", "prefer=webm sıralamayı değiştirir");
  const m = pickVideoMime(destek("video/webm;codecs=vp9"), { prefer: "mp4" })!;
  ok(m.container === "webm", "prefer=mp4 desteklenmeyen biçimi ZORLAMAZ");
}

{
  // Kaynak sözleşmesi: dışa aktarma uzantıyı seçimden almalı, sabit ".webm" yazmamalı.
  const src = fs.readFileSync(path.join(__dirname, "..", "src/lib/exportMedia.ts"), "utf8");
  ok(/pickVideoMime\(/.test(src), "exportMedia kapsayıcıyı pickVideoMime ile seçer");
  ok(!/cine-.*\.webm/.test(src), "exportMedia sabit .webm dosya adı üretmez");
  const menu = fs.readFileSync(path.join(__dirname, "..", "src/components/ExportMenu.tsx"), "utf8");
  ok(/cineVideoFileName\(/.test(menu), "ExportMenu dosya adını seçimden üretir");
}

console.log(`\nvideo-codec: PASS (${pass} geçti)`);
