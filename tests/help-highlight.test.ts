/**
 * "Ekranda göster" testi (`help-center-live`, düğme düzeyi ikinci adım).
 *
 * Neden: yardım kaydı "bu düğme şunu yapar" diyor ama kullanıcı hâlâ o düğmeyi
 * arıyorsa yardım yarım kalır. Panel artık kaydın `anchors` çapalarını arayüzde
 * arıyor, bulduğunu vurguluyor. Bu test iki şeyi kilitler:
 *  1. **Vurgu davranışı** (sahte DOM kökü ile, jsdom gerekmez): eşleşme, tekrar
 *     saymama, güvenli seçici, bulunamama (uydurma yok), temizlik.
 *  2. **Çapaların gerçekliği**: kayıt defterindeki her `anchors` değeri depodaki
 *     kaynak kodda `data-help-id` olarak **gerçekten** geçiyor. Böylece "ekranda
 *     göster" var olmayan bir öğeye işaret edemez.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import {
  HELP_HIGHLIGHT_MS, HELP_HIT_CLASS, HELP_UI_ATTR, HELP_UI_TEXT,
  clearHelpHighlight, helpAnchorSelector, highlightHelp,
  type HelpHighlightEl, type HelpHighlightRoot,
} from "../src/lib/helpHighlight";
import { HELP_ENTRIES } from "../src/lib/helpEntries";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};

// ── sahte DOM kökü ───────────────────────────────────────────────────────────
class FakeEl implements HelpHighlightEl {
  attrs = new Map<string, string>();
  scrolled = 0;
  constructor(public id: string) { this.attrs.set(HELP_UI_ATTR, id); }
  getAttribute(name: string) { return this.attrs.get(name) ?? null; }
  setAttribute(name: string, value: string) { this.attrs.set(name, value); }
  removeAttribute(name: string) { this.attrs.delete(name); }
  hasAttribute(name: string) { return this.attrs.has(name); }
  scrollIntoView() { this.scrolled += 1; }
  className() { return this.attrs.get("class") ?? ""; }
}
class FakeRoot implements HelpHighlightRoot {
  constructor(public els: FakeEl[]) {}
  querySelectorAll(selector: string) {
    const byId = selector.match(/^\[data-help-id="([^"]+)"\]$/);
    if (byId) return this.els.filter((e) => e.attrs.get(HELP_UI_ATTR) === byId[1]);
    const byTarget = selector.match(/^\[data-help-id-target\]$/);
    if (byTarget) return this.els.filter((e) => e.attrs.has(`${HELP_UI_ATTR}-target`));
    return [];
  }
}

// ── 1. seçici güvenliği ──────────────────────────────────────────────────────
ok(helpAnchorSelector("ai-analiz-baslat") === '[data-help-id="ai-analiz-baslat"]', "geçerli çapa seçiciye dönüşür");
// Bozuk/şüpheli kimlik hiçbir şeyle eşleşmez; seçici enjeksiyonu olmaz.
for (const bad of ['x"] ,script[', "a b", "", "BÜYÜK", "a;b", "../x"]) {
  const sel = helpAnchorSelector(bad);
  ok(sel === '[data-help-id="__gecersiz__"]', `güvensiz çapa reddedilir (${JSON.stringify(bad)})`);
}
ok(!helpAnchorSelector("a;b").includes(";"), "seçiciye noktalı virgül sızmaz");

// ── 2. vurgulama ─────────────────────────────────────────────────────────────
{
  const root = new FakeRoot([new FakeEl("dosya-ac"), new FakeEl("klasor-ac"), new FakeEl("baska")]);
  const res = highlightHelp(["dosya-ac", "klasor-ac"], root);
  ok(res.found === 2 && res.ids.join(",") === "dosya-ac,klasor-ac", `iki çapa da bulunur (${res.ids.join(",")})`);
  ok(res.scrolled, "ilk öğe görünür alana kaydırılır");
  ok(root.els[0].className().includes(HELP_HIT_CLASS), "vurgu sınıfı öğeye eklenir");
  ok(root.els[0].attrs.get(`${HELP_UI_ATTR}-target`) === "dosya-ac", "vurgu izi (target) yazılır");
  ok(!root.els[2].className().includes(HELP_HIT_CLASS), "eşleşmeyen öğe boyanmaz");
  const cleared = clearHelpHighlight(root);
  ok(cleared === 2, `temizlik vurgulanan öğe sayısını döndürür (${cleared})`);
  ok(!root.els[0].className().includes(HELP_HIT_CLASS) && !root.els[0].hasAttribute(`${HELP_UI_ATTR}-target`), "temizlikten sonra iz kalmaz");
}
{
  // Panelde olmayan öğe: sessizce "başarılı" denmez.
  const root = new FakeRoot([]);
  const res = highlightHelp(["pacs-gonder"], root);
  ok(res.found === 0 && res.ids.length === 0 && !res.scrolled, "ekranda olmayan çapa 'bulunamadı' döner (uydurma yok)");
  ok(HELP_UI_TEXT.missing.includes("şu an ekranda yok"), "eksik öğe için dürüst metin var");
}
{
  // Aynı öğe iki çapaya uyarsa bir kez sayılır; aynı çapa iki kez yinelenmez.
  const el = new FakeEl("mpr");
  const root = new FakeRoot([el]);
  const res = highlightHelp(["mpr", "mpr"], root);
  ok(res.found === 1 && res.ids.length === 1, "yinelenen çapa tek kez sayılır");
  const two = highlightHelp(["mpr", "3b-hacim"], root);
  ok(two.found === 1, "tek öğe iki çapaya denk gelse de bir kez vurgulanır");
  ok(el.className().split(/\s+/).filter((c) => c === HELP_HIT_CLASS).length === 1, "vurgu sınıfı iki kez eklenmez");
}
{
  // Ardışık vurgulama sınıfı çoğaltmaz; temizlik diğer sınıfları korur.
  const el = new FakeEl("tema-sec");
  el.setAttribute("class", "rounded-md border px-1.5");
  const root = new FakeRoot([el]);
  highlightHelp(["tema-sec"], root);
  highlightHelp(["tema-sec"], root);
  ok(el.className().startsWith("rounded-md border px-1.5"), "mevcut sınıflar korunur");
  ok(el.className().split(" ").filter((c) => c === HELP_HIT_CLASS).length === 1, "tekrar vurgu sınıfı şişirmez");
  clearHelpHighlight(root);
  ok(el.className() === "rounded-md border px-1.5", "temizlik sonrası özgün sınıf listesi aynen döner");
  ok(HELP_HIGHLIGHT_MS >= 2000 && HELP_HIGHLIGHT_MS <= 15000, `vurgu süresi makul (${HELP_HIGHLIGHT_MS} ms)`);
}

// ── 3. çapalar depoda gerçekten var ─────────────────────────────────────────
const root = path.resolve(__dirname, "..");
const srcFiles: string[] = [];
const walk = (dir: string) => {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) { walk(p); continue; }
    if (/\.(tsx|ts)$/.test(name)) srcFiles.push(p);
  }
};
walk(path.join(root, "src"));
const sources = srcFiles.map((f) => ({ file: path.relative(root, f), text: readFileSync(f, "utf8") }));
const declared = new Map<string, string[]>();
const literal = new RegExp(`${HELP_UI_ATTR}=(?:"([a-z0-9-]+)"|\\{([^}]*)\\})`, "g");
const viaProp = /\bhelpId="([a-z0-9-]+)"/g;
for (const f of sources) {
  // `data-help-id="x"` ve `data-help-id={koşul ? "x" : undefined}` biçimleri;
  // ayrıca alt bileşene `helpId="x"` prop'uyla geçen çapalar (FileSelectControl,
  // LayoutPicker) — çapa yine tek yerde, arayüzde gerçekten basılıyor.
  for (const m of f.text.matchAll(literal)) {
    const ids = m[1] ? [m[1]] : [...(m[2] ?? "").matchAll(/"([a-z0-9-]+)"/g)].map((x) => x[1]);
    for (const id of ids) declared.set(id, [...(declared.get(id) ?? []), f.file]);
  }
  for (const m of f.text.matchAll(viaProp)) {
    declared.set(m[1], [...(declared.get(m[1]) ?? []), f.file]);
  }
}
ok(declared.size >= 15, `arayüzde ${declared.size} farklı yardım çapası işaretli`);

const entryAnchors = HELP_ENTRIES.flatMap((e) => (e.anchors ?? []).map((a) => ({ id: e.id, anchor: a })));
ok(entryAnchors.length >= 20, `kayıtlarda ${entryAnchors.length} çapa tanımlı`);
const missing = entryAnchors.filter(({ anchor }) => !declared.has(anchor));
ok(missing.length === 0, `her çapa arayüzde gerçekten işaretli${missing.length ? `: ${missing.map((m) => `${m.id}→${m.anchor}`).join(", ")}` : ""}`);
// Aynı çapa farklı kayıtlarda geçebilir (ör. "Dışa aktar" hem rapor hem görüntü
// dışa aktarımı için doğru hedeftir); belirsizlik yalnız **tek çapalı** kayıtta
// olur. Bu yüzden her kaydın çapaları kendi içinde benzersiz olmalı.
ok(
  HELP_ENTRIES.every((e) => new Set(e.anchors ?? []).size === (e.anchors ?? []).length),
  "bir kayıt aynı çapayı iki kez taşımaz",
);
ok(HELP_ENTRIES.filter((e) => e.anchors?.length).length >= 18, "kayıtların çoğunda \"Ekranda göster\" var");

// Her çapa kimliği kayıt kimliği biçimiyle aynı (URL/punto güvenli).
ok(entryAnchors.every(({ anchor }) => /^[a-z0-9-]{3,40}$/.test(anchor)), "çapa kimlikleri güvenli biçimde");

// Çapa metinleri benzersiz olmalı: aynı dosyada iki kez yazılan çapa
// (ör. kopyala-yapıştır) vurgunun rastgele bir öğeye gitmesine yol açar.
const duplicated = [...declared].filter(([, files]) => new Set(files).size > 1);
ok(duplicated.length === 0, `aynı çapa iki dosyaya kopyalanmamış${duplicated.length ? `: ${duplicated.map(([id, f]) => `${id} (${f.join(", ")})`).join(" | ")}` : ""}`);

// ── 4. panel sözleşmesi (kaynak denetimi) ───────────────────────────────────
const panel = readFileSync(path.join(root, "src/components/HelpCenter.tsx"), "utf8");
ok(panel.includes("highlightHelp(anchors, document)"), "panel vurguyu saf modülden çağırır");
ok(panel.includes("clearHelpHighlight(document)"), "panel vurguyu temizler (kalıcı iz yok)");
ok(panel.includes("HELP_UI_TEXT.missing"), "bulunamayan öğe için dürüst mesaj gösterilir");
ok(panel.includes("role=\"status\""), "vurgu sonucu ekran okuyucuya duyurulur");
const css = readFileSync(path.join(root, "src/app/globals.css"), "utf8");
ok(css.includes(".help-hit") && /prefers-reduced-motion[\s\S]*\.help-hit[\s\S]*animation: none/.test(css), "vurgu stili var ve hareket azaltmada animasyonsuz");
ok(/\.help-hit\s*\{[^}]*outline/.test(css), "vurgu odağı çalmayan outline ile yapılır");

if (failed) { console.error(`${failed} \"ekranda göster\" testi başarısız`); process.exit(1); }
console.log(`Ekranda göster testleri geçti (${declared.size} çapa, ${entryAnchors.length} kayıt bağı).`);
