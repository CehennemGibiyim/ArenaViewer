/**
 * f-share QR sözleşmesi: mutlak URL üretimi ve QR'ın **yalnız** bağlantıyı
 * taşıması. Kod QR'a gömülürse iki faktör tek faktöre iner; bu test onu engeller.
 */
import assert from "node:assert/strict";
import { absoluteShareUrl, shareCodeLabel, shareQrPayload } from "../src/lib/shareLink";

let pass = 0;
const ok = (c: boolean, m: string) => { assert.ok(c, m); pass++; console.log(`PASS ${m}`); };

ok(absoluteShareUrl("https://g.example", "/paylas/abc") === "https://g.example/paylas/abc", "göreli yol mutlak URL'ye çevrilir");
ok(absoluteShareUrl("https://g.example/", "paylas/abc") === "https://g.example/paylas/abc", "sondaki/baştaki eğik çizgi çiftlenmez");
ok(absoluteShareUrl("https://g.example", "/paylas/abc", "/radyoloji/") === "https://g.example/radyoloji/paylas/abc", "basePath eklenir");
ok(absoluteShareUrl("https://g.example", "/paylas/abc", "/") === "https://g.example/paylas/abc", "kök basePath yok sayılır");
ok(absoluteShareUrl("https://g.example", "/", "/radyoloji/") === "https://g.example/radyoloji/", "kök yol basePath sonunda eğik çizgiyi korur");
ok(absoluteShareUrl("https://g.example/", "/paylas/abc?dil=tr#paylas", "/radyoloji/") === "https://g.example/radyoloji/paylas/abc?dil=tr#paylas", "basePath eklenirken sorgu ve parça korunur");

const url = absoluteShareUrl("https://g.example", "/paylas/abc");
ok(shareQrPayload({ url }) === url, "QR yükü URL'nin kendisi");
ok(shareQrPayload({ url, code: "123456" }) === url, "QR'a erişim kodu KONMAZ");
ok(!shareQrPayload({ url, code: "123456" }).includes("123456"), "kod QR metninde geçmez");
ok(shareCodeLabel(" 123456 ") === "123456" && shareCodeLabel("") === null && shareCodeLabel(undefined) === null, "kod etiketi boşken gösterilmez");

console.log(`\nshare-link: PASS (${pass} geçti)`);
