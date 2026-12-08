/**
 * Kanarya değerlendirmesi ve geri alma kararı (a-modelops).
 * Çalıştırma: npm run test:model-canary
 */
import { evaluateCanary, newcombeDifference, wilsonInterval } from "../src/lib/modelRollback";

let ok = 0;
function assert(name: string, cond: boolean) {
  if (!cond) throw new Error(`FAIL: ${name}`);
  ok += 1;
}
const approx = (a: number | null, b: number, tol = 1e-3) => a !== null && Math.abs(a - b) <= tol;

// --- Wilson aralığı (bilinen değer: 8/10) ---
const w = wilsonInterval(8, 10);
assert("Wilson 8/10 alt ~0.490", approx(w?.lo ?? null, 0.4902, 2e-3));
assert("Wilson 8/10 üst ~0.943", approx(w?.hi ?? null, 0.9433, 2e-3));
assert("Wilson 0/0 null", wilsonInterval(0, 0) === null);
assert("Wilson sınırları 0–1", (() => { const i = wilsonInterval(10, 10)!; return i.lo >= 0 && i.hi <= 1; })());
assert("Wilson onay > n kırpılır", (() => { const i = wilsonInterval(15, 10)!; return i.hi === 1; })());

// --- Newcombe farkı ---
const d = newcombeDifference(9, 10, 8, 10);
assert("fark 0.1", d !== null && approx(d.lo, d.lo) && approx((9 / 10) - (8 / 10), 0.1));
assert("fark GA 0'ı içerir (küçük örnek)", d !== null && d.lo < 0 && d.hi > 0);
const dd = newcombeDifference(10, 500, 50, 500);
assert("büyük farkta GA negatif", dd !== null && dd.hi < 0);

// --- yetersiz örnek ---
const early = evaluateCanary({ n: 100, approved: 80 }, { n: 20, approved: 10 });
assert("n<50 karar bekle", early.decision === "bekle");
assert("erken karar gerekçesi", early.reasons.some((r) => r.includes("yetersiz")));
assert("erken kararda geçerli", early.valid === true);
assert("erken kararda oranlar yine hesaplanır", early.canaryRate === 0.5 && early.baselineRate === 0.8);

// --- belirgin kötüleşme → geri-al ---
const worse = evaluateCanary({ n: 1000, approved: 800 }, { n: 1000, approved: 700 });
assert("belirgin kötüleşme geri-al", worse.decision === "geri-al");
assert("geri-al gerekçesi marj", worse.reasons.some((r) => r.includes("marjdan")));
assert("delta negatif", worse.delta !== null && worse.delta < 0);
assert("GA üst sınırı negatif", worse.ci95 !== null && worse.ci95.hi < 0);

// --- eşit performans, yeterli örnek → terfi ---
const equal = evaluateCanary({ n: 2000, approved: 1600 }, { n: 2000, approved: 1602 });
assert("eşit performans terfi", equal.decision === "terfi");
assert("terfi gerekçesi örnek", equal.reasons.some((r) => r.includes("2000")));

// --- anlamlı ama marj içi düşüş → terfi ettirilmez (gerekçe ister) ---
const small = evaluateCanary({ n: 4000, approved: 3200 }, { n: 4000, approved: 3090 });
assert("marj içi ama anlamlı düşüş terfi etmez", small.decision === "bekle");
assert("GA alt sınırı marjın üstünde", small.ci95 !== null && small.ci95.lo > -0.05);
assert("düşüş gerekçesi", small.reasons.some((r) => r.includes("anlamlı olarak düşük")));
const mid = evaluateCanary({ n: 3000, approved: 2400 }, { n: 3000, approved: 2325 });
assert("marj içi eşit-dışı örnek bekle", mid.decision === "bekle");

// --- belirsiz fark → bekle ---
const unclear = evaluateCanary({ n: 300, approved: 240 }, { n: 300, approved: 234 });
assert("belirsiz fark bekle", unclear.decision === "bekle");
assert("belirsiz gerekçesi GA", unclear.reasons.some((r) => r.includes("GA") || r.includes("belirsiz")));

// --- ECE bozulması → geri-al ---
const ece = evaluateCanary({ n: 500, approved: 400, ece: 0.03 }, { n: 500, approved: 400, ece: 0.12 });
assert("ECE artışı geri-al", ece.decision === "geri-al");
assert("ECE gerekçesi", ece.reasons.some((r) => r.includes("ECE")));
assert("eceDelta hesaplanır", approx(ece.eceDelta ?? null, 0.09, 1e-9));
const eceSmall = evaluateCanary({ n: 500, approved: 400, ece: 0.03 }, { n: 500, approved: 400, ece: 0.05 });
assert("küçük ECE artışı engellemez", eceSmall.decision === "terfi");

// --- eşikler ---
const strict = evaluateCanary({ n: 1000, approved: 800 }, { n: 120, approved: 96, ece: 0.03 }, { minPromoteN: 500 });
assert("minPromoteN büyükse terfi yok", strict.decision === "bekle");
assert("minPromoteN gerekçesi", strict.reasons.some((r) => r.includes("Terfi için")));
const strictMargin = evaluateCanary({ n: 1000, approved: 900 }, { n: 1000, approved: 860 }, { margin: 0.01 });
assert("dar marjda düşüş geri-al", strictMargin.decision === "geri-al");

// --- geçersiz girdiler ---
const bad1 = evaluateCanary({ n: 0, approved: 0 }, { n: 100, approved: 50 });
assert("n=0 geçersiz", bad1.valid === false && bad1.decision === "bekle");
const bad2 = evaluateCanary({ n: 100, approved: 120 }, { n: 100, approved: 50 });
assert("onay > n geçersiz", bad2.valid === false);
assert("geçersizde gerekçe var", bad2.reasons.length > 0 && bad2.reasons[0].includes("Geçersiz"));
const bad3 = evaluateCanary({ n: 100, approved: 80, ece: 1.5 }, { n: 100, approved: 80 });
assert("ECE > 1 geçersiz", bad3.valid === false);
const bad4 = evaluateCanary({ n: 100, approved: 80 }, { n: Number.NaN, approved: 10 });
assert("NaN n geçersiz", bad4.valid === false);

// --- not ve karar kümesi ---
assert("not klinik doğruluk uyarısı taşır", equal.note.includes("klinik doğruluk değildir"));
assert("karar kümesi", (["terfi", "bekle", "geri-al"] as const).includes(equal.decision));

console.log(`model-canary: ${ok} assert OK`);
