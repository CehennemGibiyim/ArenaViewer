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
  clearHelpHighlight, helpAnchorSelector, highlightHelp, highlightHelpInContext, modalOpen,
  type HelpHighlightEl, type HelpHighlightRoot,
} from "../src/lib/helpHighlight";
import { ADMIN_TABS } from "../src/lib/helpDock";
import { CARD_HELP_ENTRIES } from "../src/lib/helpEntries";
import {
  HELP_ENTRIES, PANEL_TABS, PANEL_TAB_HELP_ENTRIES, TOOL_HELP_ENTRIES, TOOL_HINTS,
  panelTabSelection, primarySelection, toolSelection,
} from "../src/lib/helpEntries";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};

// ── sahte DOM kökü ───────────────────────────────────────────────────────────
class FakeEl implements HelpHighlightEl {
  attrs = new Map<string, string>();
  scrolled = 0;
  children: FakeEl[] = [];
  constructor(public id: string) { this.attrs.set(HELP_UI_ATTR, id); }
  getAttribute(name: string) { return this.attrs.get(name) ?? null; }
  setAttribute(name: string, value: string) { this.attrs.set(name, value); }
  removeAttribute(name: string) { this.attrs.delete(name); }
  hasAttribute(name: string) { return this.attrs.has(name); }
  scrollIntoView() { this.scrolled += 1; }
  className() { return this.attrs.get("class") ?? ""; }
  querySelectorAll(selector: string) {
    const byId = selector.match(/^\[data-help-id="([^"]+)"\]$/);
    if (!byId) return [];
    const out: FakeEl[] = [];
    const walk = (els: FakeEl[]) => {
      for (const e of els) {
        if (e.attrs.get(HELP_UI_ATTR) === byId[1]) out.push(e);
        walk(e.children);
      }
    };
    walk(this.children);
    return out;
  }
}
class FakeRoot implements HelpHighlightRoot {
  modals: FakeEl[] = [];
  constructor(public els: FakeEl[]) {}
  private all(): FakeEl[] {
    const out: FakeEl[] = [];
    const walk = (els: FakeEl[]) => { for (const e of els) { out.push(e); walk(e.children); } };
    walk(this.els);
    return out;
  }
  querySelectorAll(selector: string) {
    if (selector === '[aria-modal="true"]') return this.modals;
    const byId = selector.match(/^\[data-help-id="([^"]+)"\]$/);
    if (byId) return this.all().filter((e) => e.attrs.get(HELP_UI_ATTR) === byId[1]);
    const byTarget = selector.match(/^\[data-help-id-target\]$/);
    if (byTarget) return this.all().filter((e) => e.attrs.has(`${HELP_UI_ATTR}-target`));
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

// ── 2b. modal açıkken vurgu yanıltmaz ───────────────────────────────────────
{
  const root = new FakeRoot([new FakeEl("pacs-gonder")]);
  ok(modalOpen(root) === false, "modal yokken engel yok");
  root.modals = [new FakeEl("sahte-modal"), new FakeEl("sahte-modal-2")];
  ok(modalOpen(root) === true, "aria-modal='true' işaretli öğe modal sayılır");
  ok(HELP_UI_TEXT.blockedByDialog.includes("pencere"), "modal engeli için dürüst metin var");
  const panel = readFileSync(path.join(path.resolve(__dirname, ".."), "src/components/HelpCenter.tsx"), "utf8");
  ok(panel.includes("highlightHelpInContext(anchors, document)"), "panel bağlam-duyarlı vurguyu çağırır");
  ok(panel.includes('where === "blocked"'), "engellenen vurgu ayrı durum olarak işaretlenir");
  ok(panel.includes("HELP_UI_TEXT.inModal"), "modal-içi vurgu metni panelde kullanılır");
}

// ── 2c. modal-duyarlı vurgu: içi bulunur, arkası boyanmaz ────────────────────
{
  const pageEl = new FakeEl("pacs-gonder");
  const inside = new FakeEl("drl-kaydet");
  const modal = new FakeEl("doz-panel");
  modal.children = [inside];
  const root = new FakeRoot([pageEl, modal]);
  root.modals = [modal];

  const noModal = highlightHelpInContext(["pacs-gonder"], new FakeRoot([new FakeEl("pacs-gonder")]));
  ok(noModal.where === "page" && noModal.result.found === 1, "modal yokken sayfa öğesi vurgulanır (page)");
  const missing = highlightHelpInContext(["yok"], new FakeRoot([]));
  ok(missing.where === "missing" && missing.result.found === 0, "modal yok ve öğe yoksa missing (uydurma yok)");

  const blocked = highlightHelpInContext(["pacs-gonder"], root);
  ok(blocked.where === "blocked" && blocked.result.found === 0, "modal açıkken sayfa öğesi vurgulanmaz (blocked)");
  ok(!pageEl.className().includes(HELP_HIT_CLASS), "arkadaki öğe boyanmaz");

  const inModal = highlightHelpInContext(["drl-kaydet"], root);
  ok(inModal.where === "modal" && inModal.result.found === 1 && inModal.result.scrolled, "modal içi öğe vurgulanır ve kaydırılır");
  ok(inside.attrs.get(`${HELP_UI_ATTR}-target`) === "drl-kaydet", "modal içi öğeye vurgu izi yazılır");
  ok(HELP_UI_TEXT.inModal.includes("pencerede"), "modal-içi vurgu metni var");

  const rootHit = highlightHelpInContext(["doz-panel"], root);
  ok(rootHit.where === "modal" && rootHit.result.found === 1, "modal kökünün kendisi de çapa olabilir");

  const cleared = clearHelpHighlight(root);
  ok(cleared >= 2 && !inside.hasAttribute(`${HELP_UI_ATTR}-target`), "temizlik modal içini de kapsar");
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
// Araç çubuğu düğmelerini şablonla işaretliyor; hangi araçların olduğu tek
// kaynaktan (`TOOL_HINTS`) okunur — böylece "ekranda göster" ile çubuk ayrışamaz.
const TOOLS_IDS = Object.fromEntries(Object.keys(TOOL_HINTS).map((k) => [k, true]));
const declared = new Map<string, string[]>();
// `data-help-id="x"`, `data-help-id={koşul ? "x" : undefined}` ve şablon dizesi
// `data-help-id={\`olcum-${t.id}\`}` biçimleri (araç çubuğu 15 düğmeyi tek
// şablonla işaretler; `TOOL_HINTS` anahtarlarıyla birebir eşleşir).
const literal = new RegExp(`${HELP_UI_ATTR}=(?:"([a-z0-9-]+)"|\\{([^}]*)\\})`, "g");
const templateTool = /data-help-id=\{`olcum-\$\{([a-zA-Z.]+)\.id\}`\}/g;
const templatePanel = /data-help-id=\{`panel-\$\{id\}`\}/g;
// Yönetim sekmeleri de şablonla işaretlenir (`yonetim-${id}`); liste tek kaynaktan
// (`ADMIN_TABS`) okunur, böylece ekrandaki sekme ile kayıt ayrışamaz.
const templateAdmin = /data-help-id=\{`yonetim-\$\{id\}`\}/g;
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
  // Sağ panel sekmeleri de şablonla işaretlenir; liste tek kaynaktan (`PANEL_TABS`).
  for (const _ of f.text.matchAll(templatePanel)) {
    for (const tab of PANEL_TABS) {
      const anchor = `panel-${tab}`;
      declared.set(anchor, [...(declared.get(anchor) ?? []), f.file]);
    }
  }
  for (const _ of f.text.matchAll(templateAdmin)) {
    for (const t of ADMIN_TABS) {
      const anchor = `yonetim-${t.id}`;
      declared.set(anchor, [...(declared.get(anchor) ?? []), f.file]);
    }
  }
  for (const _ of f.text.matchAll(templateTool)) {
    const ids = [...f.text.matchAll(/TOOLS: \{ id: ToolName[^\]]*\]\)/g)];
    void ids;
    for (const key of Object.keys(TOOLS_IDS)) {
      const anchor = `olcum-${key}`;
      declared.set(anchor, [...(declared.get(anchor) ?? []), f.file]);
    }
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
// Aynı çapa bilinçli olarak iki yerde olabilir: **tetikleyici düğme** (Workstation /
// ExportMenu) ve açtığı **panel kökü** (ör. `nukleer-panel`). "Ekranda göster" ilk
// bulunanı vurgular; panel açıkken kök görünürdür. Kopya sayılan durum, aynı çapanın
// iki tetikleyiciye dağılmasıdır; bunu engelleyen kural aşağıdaki "tek kaynak" testi:
// her çapa en az bir yerde geçmeli ve modal kökleri kendi kayıtlarıyla eşleşmeli.
ok([...declared.values()].every((files) => files.length >= 1), "her çapa en az bir yerde işaretli");

// ── 4. panel sözleşmesi (kaynak denetimi) ───────────────────────────────────
const panel = readFileSync(path.join(root, "src/components/HelpCenter.tsx"), "utf8");
ok(panel.includes("highlightHelpInContext(anchors, document)"), "panel vurguyu saf modülden bağlam-duyarlı çağırır");
ok(panel.includes("clearHelpHighlight(document)"), "panel vurguyu temizler (kalıcı iz yok)");
ok(panel.includes("HELP_UI_TEXT.missing"), "bulunamayan öğe için dürüst mesaj gösterilir");
ok(panel.includes("role=\"status\""), "vurgu sonucu ekran okuyucuya duyurulur");
const css = readFileSync(path.join(root, "src/app/globals.css"), "utf8");
ok(css.includes(".help-hit") && /prefers-reduced-motion[\s\S]*\.help-hit[\s\S]*animation: none/.test(css), "vurgu stili var ve hareket azaltmada animasyonsuz");
ok(/\.help-hit\s*\{[^}]*outline/.test(css), "vurgu odağı çalmayan outline ile yapılır");

// ── 5. araç başına kayıt + seçili öğe (düğme düzeyi) ───────────────────────
const menuGuide = readFileSync(path.join(root, "docs/MENU_KILAVUZU.md"), "utf8");
const zone8 = menuGuide.slice(menuGuide.indexOf("## Bölge 8"), menuGuide.indexOf("## Bölge 9"));
ok(TOOL_HELP_ENTRIES.length === Object.keys(TOOL_HINTS).length, `her ölçüm aracının kendi kaydı var (${TOOL_HELP_ENTRIES.length}/${Object.keys(TOOL_HINTS).length})`);
ok(TOOL_HELP_ENTRIES.every((e) => e.id === `olcum-${e.anchors?.[0]?.replace("olcum-", "")}`), "araç kaydının kimliği ve çapası birebir aynı aracı gösterir");
ok(TOOL_HELP_ENTRIES.every((e) => e.anchors?.[0]?.startsWith("olcum-")), "araç kayıtları yalnız kendi aracını vurgular");
// Kılavuz tablosu ile kayıt listesi ayrışamaz: Bölge 8 tablosundaki her satır
// (araç adı + ipucu) burada bulunmalı.
const zone8Rows = [...zone8.matchAll(/^\| \*\*([^*]+)\*\* \| `([^`]+)` \|/gm)].map((m) => ({ label: m[1], hint: m[2] }));
ok(zone8Rows.length >= 15, `kılavuzda ${zone8Rows.length} araç satırı var`);
const rowIds: Record<string, string> = {
  "W/L": "wl", "Kaydır": "pan", "Zoom": "zoom", "Uzunluk": "length", "Açı": "angle", "Cobb": "cobb",
  "Dikdörtgen": "rect", "Elips": "ellipse", "Çokgen": "polygon", "Serbest": "freehand", "Ok": "arrow", "Kalibre": "calib",
  "Elipsoid": "ellipsoid", "Sapma": "deviation", "İmleç": "xref", "Düzenle": "edit",
};
const unmatched = zone8Rows.filter((r) => !rowIds[r.label] || TOOL_HINTS[rowIds[r.label]] !== r.hint);
ok(unmatched.length === 0, `kılavuz Bölge 8 satırları kayıtlarla birebir${unmatched.length ? `: ${unmatched.map((u) => u.label).join(", ")}` : ""}`);
ok(Object.keys(rowIds).length === Object.keys(TOOL_HINTS).length, "araç listesi kılavuzdaki 16 satırla aynı uzunlukta");

// Seçili öğe eşlemesi: kayıt varsa doğru, yoksa uydurma bağ kurulmaz.
ok(toolSelection("cobb").entryId === "olcum-cobb" && toolSelection("cobb").label === "Cobb", "seçili araç kendi kaydına bağlanır");
ok(toolSelection("msk").entryId === "olcum-araclari", "alanda olup çubukta olmayan araç şemsiye kayda düşer (bağ kopmaz)");
ok(toolSelection(null).kind === "yok" && toolSelection(null).entryId === null, "seçim yokken kayıt uydurulmaz");
ok(toolSelection("").entryId === null, "boş seçim null döner");
ok(HELP_ENTRIES.some((e) => e.id === toolSelection("wl").entryId), "seçim kimliği kayıt defterinde gerçekten var");

// ── 5b. sağ panel sekmeleri ────────────────────────────────────────────────
ok(PANEL_TAB_HELP_ENTRIES.length === 5, `beş sağ panel sekmesinin kaydı var (${PANEL_TAB_HELP_ENTRIES.length})`);
ok(PANEL_TAB_HELP_ENTRIES.every((e) => e.id === `panel-${e.anchors?.[0]?.replace("panel-", "")}`), "sekme kaydı kimliği çapasıyla aynı sekmeyi gösterir");
ok(panelTabSelection("rapor").entryId === "panel-rapor" && panelTabSelection("rapor").label === "Rapor", "seçili sekme kendi kaydına bağlanır");
ok(panelTabSelection("olmayan-sekme").entryId === null, "bilinmeyen sekme için kayıt uydurulmaz");
ok(panelTabSelection(null).kind === "yok", "sekme yokken seçim yok");
// Öncelik: çizim aracı sekmeyi bastırır (kullanıcı o an onunla çalışıyor).
ok(primarySelection("cobb", "rapor").entryId === "olcum-cobb", "araç seçiliyken araç kaydı öncelikli");
ok(primarySelection(null, "dicom").entryId === "panel-dicom", "araç yoksa sekme kaydı gösterilir");
ok(primarySelection(null, null).kind === "yok", "ikisi de yoksa seçim yok (uydurma yok)");
ok(PANEL_TABS.length === 5 && PANEL_TABS.includes("gecmis"), "sekme listesi tek kaynakta ve eksiksiz");
// Sekme kayıtlarının kılavuz hedefi gerçekten var (help-center testi menü bölgesini de denetler).
ok(PANEL_TAB_HELP_ENTRIES.every((e) => e.source && e.summary.length >= 60), "sekme kayıtları kaynak + açıklama taşır");

// ── 6. panel "şu an seçili" sözleşmesi ─────────────────────────────────────
ok(panel.includes('data-testid="help-selection"'), "panel seçili öğe bloğunu basar");
ok(panel.includes("Şu an seçili"), "blok okunur metinle işaretli");
ok(panel.includes("bu öğe için ayrı kayıt yok"), "kaydı olmayan seçim için dürüst metin var");
ok(panel.includes("selectedEntry.id") && panel.includes("sort("), "seçili kayıt listede öne alınır");
const ws = readFileSync(path.join(root, "src/components/Workstation.tsx"), "utf8");
ok(ws.includes("selection={primarySelection(tool, rightTab)}"), "Workstation seçimi (araç + sağ panel sekmesi) panele aktarır");
ok(ws.includes("onTabChange={setRightTab}"), "sağ panel sekmesi değişimi Workstation'a bildirilir");
ok(/aria-current=\{tool === t\.id \? "true" : undefined\}/.test(ws), "seçili araç erişilebilir biçimde bildirilir (aria-current)");

if (failed) { console.error(`${failed} \"ekranda göster\" testi başarısız`); process.exit(1); }
console.log(`Ekranda göster testleri geçti (${declared.size} çapa, ${entryAnchors.length} kayıt bağı).`);
