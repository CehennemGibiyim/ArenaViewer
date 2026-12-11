/**
 * i-a11y — kaynak düzeyinde erişilebilirlik denetimi (WCAG 2.1 AA hedefleri).
 *
 * Neden AST: erişilebilirlik hataları genelde "çalışıyor ama ekran okuyucu için
 * boş" hatalarıdır; tarayıcıda görünmezler. Odak tuzağı/diyalog testleri zaten
 * var; bu denetim **form alanlarının erişilebilir adını** ve birkaç yapısal
 * kuralı zorunlu kılar:
 *
 *   1. `input`/`select`/`textarea` erişilebilir ada sahip olmalı
 *      (`aria-label`, `aria-labelledby`, `title`, `<label htmlFor>` ile
 *      eşleşen `id` ya da onu saran `<label>`). `placeholder` **ad sayılmaz**:
 *      yazmaya başlayınca kaybolur ve bazı ekran okuyucular okumaz.
 *   2. `img` `alt` taşımalı (süs görselinde `alt=""` serbest).
 *   3. Statik `tabIndex > 0` yasak (klavye sırası belge sırasıyla aynı olmalı).
 *   4. Tıklanabilir `div`/`span` ya `role` + `tabIndex` + klavye işleyicisi
 *      taşır ya da düğme olur.
 *   5. `aria-live` yalnız `polite`/`assertive`/`off` olabilir.
 *   6. `<html>` etiketi `lang` taşımalı (ekran okuyucu telaffuzu).
 *   7. **ID bağı çözülmeli:** `aria-labelledby` / `aria-describedby` /
 *      `aria-controls` değerindeki her `id` ve statik `<label htmlFor>` hedefi
 *      gerçekten var olmalı. Kırık bağ **sessiz** bir erişilebilirlik hatasıdır:
 *      ekran okuyucu adı okumaz, `aria-controls` hiçbir yeri denetlemez ama
 *      tarayıcı hata vermez (axe/Lighthouse da bu denetimi yapmaz).
 *      Hedef, taranan dosya kümesinin **tümündeki** `id`'lerle eşleştirilir
 *      (bileşen bir başka bileşenin içindeki başlığa bağlanabilir).
 *
 * Sınır (dürüst): kaynak denetimi **çalışma anındaki** erişilebilirlik ağacını
 * doğrulamaz; NVDA/VoiceOver oturumu kurumda yapılmalıdır. Kural kümesi bilinçli
 * olarak dar ve yanlış-pozitifsiz tutulur: burada yakalanmayan ama gerçek olan
 * sorunlar olabilir, tersi olmaz (kural eklemek için test gerekir).
 * ID bağı kuralı **varlığı** doğrular, o an DOM'da **render edildiğini**
 * doğrulamaz: iki bileşen aynı sayfada birlikte basılmıyorsa kaynak denetimi
 * bunu bilemez (o durum tarayıcı testinin konusudur).
 */
import ts from "typescript";

export type A11yRule =
  | "form-label" | "img-alt" | "tabindex" | "clickable" | "aria-live" | "html-lang"
  | "aria-ref" | "label-for";

export interface A11yIssue {
  file: string;
  line: number;
  column: number;
  rule: A11yRule;
  tag: string;
  detail: string;
}

export const RULE_DESCRIPTIONS: Record<A11yRule, string> = {
  "form-label": "form alanı erişilebilir ad taşımalı (placeholder ad değildir)",
  "img-alt": "görsel alt metni olmalı (süs görselde alt=\"\")",
  tabindex: "pozitif tabIndex klavye sırasını bozar",
  clickable: "tıklanabilir div/span düğme olmalı ya da role+tabIndex+klavye işleyicisi taşımalı",
  "aria-live": "aria-live değeri polite|assertive|off olmalı",
  "html-lang": "<html> lang taşımalı (ekran okuyucu telaffuzu)",
  "aria-ref": "aria-labelledby/describedby/controls hedefi var olan bir id olmalı (kırık bağ sessiz hatadır)",
  "label-for": "<label htmlFor> hedefi var olan bir id olmalı",
};

const FORM_TAGS = new Set(["input", "select", "textarea"]);
const LIVE_VALUES = new Set(["polite", "assertive", "off"]);
/** Ada sayılan nitelikler. `id` tek başına yetmez; `<label htmlFor>` ile eşleşmeli. */
const NAME_ATTRS = ["aria-label", "aria-labelledby", "title"];

type JsxEl = ts.JsxOpeningElement | ts.JsxSelfClosingElement;

function attr(el: JsxEl, name: string): ts.JsxAttribute | undefined {
  for (const p of el.attributes.properties) {
    if (ts.isJsxAttribute(p) && p.name.getText() === name) return p;
  }
  return undefined;
}

function attrText(el: JsxEl, name: string): string | null {
  const a = attr(el, name);
  if (!a) return null;
  if (!a.initializer) return "";
  if (ts.isStringLiteral(a.initializer)) return a.initializer.text;
  if (ts.isJsxExpression(a.initializer) && a.initializer.expression) {
    const e = a.initializer.expression;
    if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return e.text;
    if (ts.isNumericLiteral(e)) return String(e.text); // tabIndex={2} gibi sayısal değerler
  }
  return ""; // dinamik değer: ad var sayılır
}

const tagOf = (el: JsxEl) => el.tagName.getText();
const has = (el: JsxEl, name: string) => attr(el, name) !== undefined;

interface LabelIndex {
  ids: Set<string>;
  /** Dinamik (`htmlFor={...}`) bir etiket var mı — statik olarak eşleştirilemez. */
  dynamic: boolean;
}

/** Bir dosyadaki `<label htmlFor>` hedefleri. */
function labelTargets(sf: ts.SourceFile): LabelIndex {
  const ids = new Set<string>();
  let dynamic = false;
  const visit = (node: ts.Node) => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      if (tagOf(node) === "label") {
        const a = attr(node, "htmlFor");
        if (a) {
          const lit = attrText(node, "htmlFor");
          if (lit) ids.add(lit);
          else dynamic = true; // şablon/değişken: hangi id'ye bağlandığı statik bilinmez
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { ids, dynamic };
}

const ID_REF_ATTRS = ["aria-labelledby", "aria-describedby", "aria-controls"];

/**
 * Bir kaynaktaki statik `id` değerleri.
 *
 * Denetim dosya dosya çalışır ama bir bileşen başka bileşenin içindeki başlığa
 * bağlanabilir (`aria-labelledby`); bu yüzden hedef kümesi **tüm** taranan
 * dosyalardan toplanır.
 */
export function collectStaticIds(text: string, file = "x.tsx"): Set<string> {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const ids = new Set<string>();
  const visit = (node: ts.Node) => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const a = attr(node, "id");
      if (a?.initializer && ts.isStringLiteral(a.initializer)) ids.add(a.initializer.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return ids;
}

/**
 * Kaynağı denetler. `file` yalnız rapor içindir.
 * Not: yanlış pozitif üretmemek için belirsiz durumlar (dinamik `aria-label`,
 * `{...spread}`) **geçer** sayılır.
 */
export function scanA11ySource(file: string, text: string, knownIds?: Iterable<string>): A11yIssue[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const targets = labelTargets(sf);
  // Hedef havuzu: bu dosyanın id'leri + çağıranın verdiği (depo) id'ler.
  const pool = collectStaticIds(text, file);
  if (knownIds) for (const id of knownIds) pool.add(id);
  /** `<label>` içinde miyiz? (React'te sarmalayan etiket etikettir.) */
  const labelDepth: number[] = [];
  const issues: A11yIssue[] = [];

  const report = (node: ts.Node, rule: A11yRule, tag: string, detail: string) => {
    const { line, character } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
    issues.push({ file, line: line + 1, column: character + 1, rule, tag, detail });
  };

  const visit = (node: ts.Node) => {
    let pushed = false;
    if (ts.isJsxElement(node) && tagOf(node.openingElement) === "label") {
      labelDepth.push(1);
      pushed = true;
    }

    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = tagOf(node);
      // 1) form alanı adı
      if (FORM_TAGS.has(tag)) {
        const type = attrText(node, "type") ?? "";
        const id = attrText(node, "id");
        const wrapped = labelDepth.length > 0;
        const dynamicId = has(node, "id") && !id; // `id={...}` değeri statik değil
        const labelledById = !!id && targets.ids.has(id);
        const named =
          NAME_ATTRS.some((n) => has(node, n)) ||
          wrapped ||
          labelledById ||
          (dynamicId && targets.dynamic); // statik eşleşme kanıtlanamaz: yanlış pozitif üretme
        // `hidden` ekran okuyucudan gizlidir; `submit`/`button` için `value`
        // görünen addır; `aria-hidden` alt ağaç erişilebilirlik ağacından çıkar.
        const hidden = attrText(node, "aria-hidden") === "true";
        if (!named && !hidden && type !== "hidden" && type !== "submit" && type !== "button") {
          const ph = attrText(node, "placeholder");
          report(node, "form-label", tag, ph ? `<${tag}> yalnız placeholder ile: “${ph}”` : `<${tag}> erişilebilir ad yok`);
        }
      }
      // 2) görsel alt metni
      if (tag === "img" && !has(node, "alt")) report(node, "img-alt", tag, "<img> alt metni yok");
      // 3) pozitif tabindex
      const ti = attrText(node, "tabIndex");
      if (ti && Number(ti) > 0) report(node, "tabindex", tag, `tabIndex=${ti} (0 veya -1 kullanın)`);
      // 4) tıklanabilir div/span
      if ((tag === "div" || tag === "span") && has(node, "onClick")) {
        const role = attrText(node, "role") ?? "";
        // `presentation`/`none`: yalnız dekoratif sarmalayıcı/arka perde; asıl
        // eylem içindeki düğmede ya da Escape ile. Klavye kullanıcısı için
        // görünür bir kapatma düğmesi/dialog rolü yine zorunlu (focus-trap testi).
        const decorative = role === "presentation" || role === "none";
        const interactive = (has(node, "role") && (has(node, "tabIndex") || has(node, "onKeyDown"))) || decorative;
        const hidden = attrText(node, "aria-hidden") === "true";
        if (!interactive && !hidden) {
          report(node, "clickable", tag, `tıklanabilir <${tag}> düğme değil, role/tabIndex/onKeyDown yok`);
        }
      }
      // 5) aria-live değeri
      const live = attrText(node, "aria-live");
      if (live !== null && live !== "" && !LIVE_VALUES.has(live)) {
        report(node, "aria-live", tag, `aria-live="${live}" geçersiz`);
      }
      // 6) html lang — yalnız kök belge bileşeninde anlamlı
      if (tag === "html" && !has(node, "lang")) report(node, "html-lang", tag, "<html> lang taşımıyor");
      // 7) ID bağları: kırık `aria-labelledby`/`describedby`/`controls` sessiz hatadır.
      //    Dinamik değer (`aria-labelledby={x}`) statik çözülemez → yanlış pozitif üretmemek
      //    için atlanır; yalnız sabit metinler denetlenir.
      for (const refAttr of ID_REF_ATTRS) {
        const a = attr(node, refAttr);
        if (!a?.initializer || !ts.isStringLiteral(a.initializer)) continue;
        for (const token of a.initializer.text.split(/\s+/).filter(Boolean)) {
          if (!pool.has(token)) report(node, "aria-ref", tag, `${refAttr}="${token}" hedefi yok (kırık bağ)`);
        }
      }
      if (tag === "label") {
        const a = attr(node, "htmlFor");
        if (a?.initializer && ts.isStringLiteral(a.initializer) && !pool.has(a.initializer.text)) {
          report(node, "label-for", tag, `htmlFor="${a.initializer.text}" hedefi yok (kırık bağ)`);
        }
      }
    }

    ts.forEachChild(node, visit);
    if (pushed) labelDepth.pop();
  };
  visit(sf);
  return issues;
}

/** Raporu insan-okur metne çevirir (CLI). */
export function formatIssues(issues: A11yIssue[]): string {
  return issues
    .map((i) => `${i.file}:${i.line}:${i.column}  [${i.rule}] ${i.detail}`)
    .join("\n");
}

/** Kural başına sayım (özet). */
export function countByRule(issues: A11yIssue[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const i of issues) out[i.rule] = (out[i.rule] ?? 0) + 1;
  return out;
}
