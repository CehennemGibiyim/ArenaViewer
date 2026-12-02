/**
 * i-a11y: odak tuzağı çekirdeği + arayüz erişilebilirlik denetimi.
 *
 * İki bölüm:
 *  1. `src/lib/focusTrap.ts` saf fonksiyonları: sekme sırası, Tab/Shift+Tab
 *     döngüsü, gizli/pasif öğelerin dışlanması.
 *  2. Kaynak taraması (TypeScript AST): her `role="dialog"` öğesinin
 *     `aria-modal="true"` ve erişilebilir adı olmalı; diyalog barındıran
 *     bileşen `useFocusTrap` çağırmalı; yalnızca simge içeren düğmelerin
 *     `aria-label`/`aria-labelledby`/`title` adı olmalı.
 *
 * Sınır: bu test gerçek ekran okuyucu (NVDA/VoiceOver) çalıştırmaz ve
 * yerleşim/odak sırasını tarayıcıda doğrulamaz; yalnızca kaynak düzeyindeki
 * kuralları ve saf sıralama mantığını sabitler.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import {
  FOCUSABLE_SELECTOR, getTabbables, installFocusTrap, isTabbable, nextTabIndex, tabbableOrder,
  type FocusableDescriptor,
} from "../src/lib/focusTrap";
import { INERT_SKIP_TAGS, openDialogCount, registerDialog } from "../src/lib/useFocusTrap";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};
const eq = (actual: unknown, expected: unknown, msg: string) =>
  ok(JSON.stringify(actual) === JSON.stringify(expected), `${msg} (beklenen ${JSON.stringify(expected)}, gelen ${JSON.stringify(actual)})`);

// ── 1. sekme sırası ────────────────────────────────────────────────────────────
const d = (over: Partial<FocusableDescriptor>): FocusableDescriptor => ({
  tagName: "button", tabIndex: 0, ...over,
});

ok(isTabbable(d({})), "normal düğme sekme sırasında");
ok(!isTabbable(d({ disabled: true })), "pasif düğme dışlanır");
ok(!isTabbable(d({ hidden: true })), "gizli öğe dışlanır");
ok(!isTabbable(d({ ariaHidden: true })), "aria-hidden öğe dışlanır");
ok(!isTabbable(d({ tabIndex: -1 })), "negatif tabindex sekme sırasına girmez");
ok(!isTabbable(d({ tagName: "input", type: "hidden" })), "hidden input dışlanır");
ok(isTabbable(d({ tagName: "input", type: "checkbox" })), "onay kutusu sekme sırasında");
ok(!isTabbable(d({ tabIndex: Number.NaN })), "geçersiz tabindex dışlanır");

eq(
  tabbableOrder([
    d({}), d({ disabled: true }), d({}), d({ tabIndex: -1 }), d({ hidden: true }), d({}),
  ]),
  [0, 2, 5],
  "sıra DOM sırasını korur, sekme dışı öğeler atlanır",
);
eq(tabbableOrder([d({ disabled: true }), d({ hidden: true })]), [], "hiç sekme hedefi yoksa boş");

eq(nextTabIndex([0, 1, 2], 0, false), { next: 1, wrapped: false }, "ileri: 0 → 1");
eq(nextTabIndex([0, 1, 2], 1, false), { next: 2, wrapped: false }, "ileri: 1 → 2");
eq(nextTabIndex([0, 1, 2], 2, false), { next: 0, wrapped: true }, "son öğeden sonra başa döner");
eq(nextTabIndex([0, 1, 2], 0, true), { next: 2, wrapped: true }, "ilk öğeden geri sona döner");
eq(nextTabIndex([0, 1, 2], 2, true), { next: 1, wrapped: false }, "geri: 2 → 1");
eq(nextTabIndex([], 0, false), { next: -1, wrapped: false }, "hedef yoksa -1 (odak kabukta kalır)");
eq(nextTabIndex([0, 2, 4], 3, false), { next: 0, wrapped: false }, "sıra dışı odak ileri: ilk hedef");
eq(nextTabIndex([0, 2, 4], 3, true), { next: 4, wrapped: false }, "sıra dışı odak geri: son hedef");
ok(FOCUSABLE_SELECTOR.includes("a[href]") && FOCUSABLE_SELECTOR.includes("[tabindex]"), "seçici bağlantı ve tabindex kapsar");

// ── 2. kaynak taraması ─────────────────────────────────────────────────────────
const componentsDir = join(process.cwd(), "src", "components");
const files = readdirSync(componentsDir).filter((f) => f.endsWith(".tsx")).sort();

const EMOJI = /[\p{Extended_Pictographic}\uFE0F\u20E3]/gu;
const NON_TEXT = /[^\p{L}\p{N}]/gu;
/** Simge sayılan karakterler: ok, kutu, çarpı, üçgen, geometrik şekiller. */
const SYMBOL_ONLY = /^[\s\p{So}\p{Sm}\p{Sk}\p{Pd}\p{Po}\u2190-\u21FF\u2300-\u23FF\u25A0-\u25FF]*$/u;

interface Audit {
  dialogs: { file: string; line: number; hasModal: boolean; hasName: boolean }[];
  iconButtons: { file: string; line: number }[];
  dialogFiles: Set<string>;
}

/**
 * Bir JSX ifadesini değerlendirir: yalnızca simge/metin sabitlerinden oluşuyorsa
 * metin sayar; değişken, üye erişimi veya çağrı içeriyorsa "bilinmeyen" işaretler
 * (çalışma anında metin üretebilir, bu yüzden yanlış pozitif vermeyiz).
 */
function expressionEvidence(expr: ts.Expression, sf: ts.SourceFile): { text: string; unknown: boolean } {
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
    return SYMBOL_ONLY.test(expr.text) ? { text: expr.text, unknown: false } : { text: "", unknown: true };
  }
  if (ts.isParenthesizedExpression(expr)) return expressionEvidence(expr.expression, sf);
  if (ts.isConditionalExpression(expr)) {
    const a = expressionEvidence(expr.whenTrue, sf);
    const b = expressionEvidence(expr.whenFalse, sf);
    return { text: a.text + b.text, unknown: a.unknown || b.unknown };
  }
  if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const a = expressionEvidence(expr.left, sf);
    const b = expressionEvidence(expr.right, sf);
    return { text: a.text + b.text, unknown: a.unknown || b.unknown };
  }
  // Değişken / üye erişimi / çağrı: metin mi simge mi bilinmez.
  void sf;
  return { text: "", unknown: true };
}

/** JSX düğümünün statik metin kanıtını ve "bilinmeyen ifade" durumunu toplar. */
function textEvidence(node: ts.Node, sf: ts.SourceFile): { text: string; unknown: boolean } {
  let text = "";
  let unknown = false;
  const walk = (n: ts.Node) => {
    if (ts.isJsxText(n)) text += n.text;
    else if (ts.isJsxExpression(n) && n.expression) {
      const e = expressionEvidence(n.expression, sf);
      text += e.text;
      unknown = unknown || e.unknown;
      return;
    }
    ts.forEachChild(n, walk);
  };
  walk(node);
  return { text, unknown };
}

function auditFile(file: string): Pick<Audit, "dialogs" | "iconButtons"> {
  const source = readFileSync(join(componentsDir, file), "utf8");
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const dialogs: Audit["dialogs"] = [];
  const iconButtons: Audit["iconButtons"] = [];
  const attr = (node: ts.JsxOpeningElement | ts.JsxSelfClosingElement, name: string) =>
    node.attributes.properties.find(
      (p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText(sf) === name,
    );

  const visit = (node: ts.Node) => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(sf);
      const line = sf.getLineAndCharacterOfPosition(node.getStart()).line + 1;
      const role = attr(node, "role")?.initializer?.getText(sf).replace(/["']/g, "");
      if (role === "dialog" || role === "alertdialog") {
        dialogs.push({
          file, line,
          hasModal: attr(node, "aria-modal")?.initializer?.getText(sf).replace(/["']/g, "") === "true",
          hasName: Boolean(attr(node, "aria-label") || attr(node, "aria-labelledby")),
        });
      }
      if (tag === "button") {
        const named = ["aria-label", "aria-labelledby", "title"].some((n) => Boolean(attr(node, n)));
        const children = ts.isJsxElement(node.parent) ? node.parent.children : [];
        const evidence = children.map((c) => textEvidence(c, sf)).reduce(
          (acc, e) => ({ text: acc.text + e.text, unknown: acc.unknown || e.unknown }),
          { text: "", unknown: false },
        );
        const letters = evidence.text.replace(EMOJI, "").replace(NON_TEXT, "");
        if (!named && !evidence.unknown && letters.length === 0) iconButtons.push({ file, line });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { dialogs, iconButtons };
}

const results = files.map(auditFile);
const dialogs = results.flatMap((r) => r.dialogs);
const iconButtons = results.flatMap((r) => r.iconButtons);
const dialogFiles = new Set(dialogs.map((x) => x.file));

ok(dialogs.length >= 14, `kaynakta en az 14 diyalog bulundu (${dialogs.length})`);
eq(dialogs.filter((x) => !x.hasModal).map((x) => `${x.file}:${x.line}`), [], "her diyalog aria-modal=\"true\" taşır");
eq(dialogs.filter((x) => !x.hasName).map((x) => `${x.file}:${x.line}`), [], "her diyalog erişilebilir ada sahip");
eq(iconButtons.map((x) => `${x.file}:${x.line}`), [], "simge-only düğmelerin erişilebilir adı var");

// Diyalog barındıran her dosya odağı tuzağa almalı.
const missingTrap = [...dialogFiles].filter((file) => {
  const source = readFileSync(join(componentsDir, file), "utf8");
  return !source.includes("useFocusTrap(");
});
eq(missingTrap, [], "diyalog bileşenleri useFocusTrap kullanır");

// Tuzak kurulumu tarayıcı olmadan da çökmeden temizlenebilmeli (DOM yok → erken çıkış).
const fakeRoot = {
  addEventListener() {},
  removeEventListener() {},
  querySelectorAll: () => [],
  hasAttribute: () => false,
  setAttribute() {},
  focus() {},
} as unknown as HTMLElement;
let cleaned = false;
try {
  const dispose = installFocusTrap(fakeRoot);
  dispose();
  cleaned = true;
} catch {
  cleaned = false;
}
ok(cleaned, "installFocusTrap sahte kökte kurulup temizlenir");
ok(typeof getTabbables === "function", "getTabbables dışa aktarılır");

// ── 3. Arka plan etkisizleştirme (inert) ─────────────────────────────────────
// Neden: odak tuzağı yalnız Tab'ı tutar; ekran okuyucunun sanal imleci hâlâ
// kapalı panelin arkasını okuyabilir. `useFocusTrap` açık diyalog sayısını
// tutar ve arka planı `inert` yapar. DOM olmadan (bu testte olduğu gibi) kayıt
// defteri çalışır, DOM erişimi erken çıkar — bu yüzden burada **defter** ve
// **kaynak kuralları** sınanır; tarayıcıdaki gerçek `inert` etkisi CI'da
// Playwright ile ayrıca doğrulanır (bkz. gapAnalysis i-a11y notu).
{
  ok(INERT_SKIP_TAGS.includes("SCRIPT") && INERT_SKIP_TAGS.includes("STYLE"), "sayfa kaynağı etiketleri etkisizleştirilmez");
  ok(!(INERT_SKIP_TAGS as readonly string[]).includes("BUTTON"), "düğmeler (arka plandaki) etkisizleştirilir");
  ok(!(INERT_SKIP_TAGS as readonly string[]).includes("MAIN"), "ana bölge etkisizleştirilebilir (diyalog açıkken)");

  const before = openDialogCount();
  const fake = {} as HTMLElement;
  const release = registerDialog(fake);
  ok(openDialogCount() === before + 1, "diyalog açılınca defter sayısı artar");
  release();
  ok(openDialogCount() === before, "diyalog kapanınca defter sayısı döner");

  // İç içe diyalog: iki kayıt bağımsız temizlenir (sıra önemli değil).
  const a = registerDialog({} as HTMLElement);
  const b = registerDialog({} as HTMLElement);
  ok(openDialogCount() === before + 2, "iç içe diyaloglar ayrı ayrı sayılır");
  b();
  ok(openDialogCount() === before + 1, "iç diyalog kapanınca dış diyalog kaydı kalır");
  a();
  ok(openDialogCount() === before, "tüm diyaloglar kapanınca defter boşalır");
}

// Kaynak kuralları: kanca inert kurulumunu çağırmalı ve temizliği birlikte yapmalı.
{
  const hookSrc = readFileSync(join(process.cwd(), "src/lib/useFocusTrap.ts"), "utf8");
  ok(hookSrc.includes("registerDialog(element)"), "useFocusTrap arka planı etkisizleştirmeyi kaydeder");
  ok(/releaseInert\(\);\s*releaseTrap\(\)/.test(hookSrc), "temizlikte hem inert hem tuzak bırakılır (sızıntı yok)");
  ok(hookSrc.includes('child.inert = true'), "arka plan gerçekten inert yapılır");
  ok(hookSrc.includes('setAttribute("aria-hidden", "true")'), "inert desteklemeyen tarayıcı için aria-hidden yedeği var");
  ok(hookSrc.includes('removeAttribute("aria-hidden")'), "kapanışta aria-hidden geri alınır (kalıcı gizleme yok)");
  ok(hookSrc.includes("protectedChain"), "diyaloğun ata zinciri korunur (yalnız kardeş dallar etkisizleşir)");
  ok(hookSrc.includes("touched.set(child"), "önceki inert/aria-hidden değeri saklanır (başka katmanın değeri ezilmez)");
}

if (failed) {
  console.error(`\n${failed} erişilebilirlik kuralı başarısız.`);
  process.exit(1);
}
console.log("\nTüm odak tuzağı ve erişilebilirlik denetimleri geçti.");
