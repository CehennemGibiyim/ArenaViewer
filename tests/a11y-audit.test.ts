/**
 * i-a11y — erişilebilirlik **kaynak denetimi** (a11yAudit) testleri.
 *
 * İki bölüm:
 *  1. Denetleyicinin kendisi: her kuralın ihlali yakaladığı ve geçerli
 *     kullanımları (sarmalayan `<label>`, `htmlFor`+`id`, `aria-label`,
 *     `alt=""`, `aria-hidden`, `role="presentation"`, dinamik `id`) **yanlış
 *     pozitif** üretmediği kurgusal kaynaklarla sınanır.
 *  2. Depo kapısı: `src/components` + `src/app` altında ihlal **sıfır** olmalı.
 *
 * Sınır: çalışma anındaki erişilebilirlik ağacı ve ekran okuyucu konuşması bu
 * testin kapsamı dışındadır (NVDA/VoiceOver oturumu kurumda).
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { collectStaticIds, countByRule, formatIssues, RULE_DESCRIPTIONS, scanA11ySource, type A11yRule } from "../src/lib/a11yAudit";

let ok = 0;
function assert(name: string, cond: boolean) {
  if (!cond) throw new Error(`FAIL: ${name}`);
  ok += 1;
}

const scan = (src: string) => scanA11ySource("test.tsx", src);
const rules = (src: string): A11yRule[] => scan(src).map((i) => i.rule);

// ── 1) Kural: form alanı adı ────────────────────────────────────────────
assert("placeholder tek başına ad sayılmaz", rules('<input placeholder="ad" />').includes("form-label"));
assert("aria-label yeterli", !rules('<input aria-label="Ad" placeholder="ad" />').includes("form-label"));
assert("aria-labelledby yeterli", !rules('<input aria-labelledby="x" />').includes("form-label"));
assert("title yeterli", !rules('<select title="Rol" />').includes("form-label"));
assert("sarmalayan label yeterli", !rules('<label>Ad<input /></label>').includes("form-label"));
assert("<label htmlFor> + id yeterli", !rules('<label htmlFor="e">E-posta</label><input id="e" />').includes("form-label"));
assert("htmlFor eşleşmezse ad yok", rules('<label htmlFor="a">E-posta</label><input id="b" />').includes("form-label"));
assert("gizli input ad istemez", !rules('<input type="hidden" name="x" />').includes("form-label"));
assert("submit ad olarak value taşır", !rules('<input type="submit" value="Gönder" />').includes("form-label"));
assert("aria-hidden alan ad istemez", !rules('<input aria-hidden="true" type="file" />').includes("form-label"));
assert("dinamik id + dinamik htmlFor yanlış pozitif üretmez", !rules('<label htmlFor={`x-${i}`}>Ad</label><input id={`x-${i}`} />').includes("form-label"));
assert("textarea ve select de denetlenir", rules("<textarea /><select />").filter((r) => r === "form-label").length === 2);
assert("satır/kolon bildirilir", scan("\n\n<input />")[0]?.line === 3);

// ── 2) Kural: görsel alt metni ──────────────────────────────────────────
assert("alt yoksa ihlal", rules("<img src='a.png' />").includes("img-alt"));
assert("süs görselde alt=\"\" geçerli", !rules('<img src="a.png" alt="" />').includes("img-alt"));
assert("alt metin geçerli", !rules('<img src="a.png" alt="Akciğer" />').includes("img-alt"));

// ── 3) Kural: tabindex ─────────────────────────────────────────────────
assert("pozitif tabIndex ihlal", rules('<div tabIndex={2} />').includes("tabindex"));
assert("tabIndex 0 geçerli", !rules('<div tabIndex={0} />').includes("tabindex"));
assert("tabIndex -1 geçerli", !rules('<div tabIndex={-1} />').includes("tabindex"));

// ── 4) Kural: tıklanabilir div/span ────────────────────────────────────
assert("çıplak tıklanabilir div ihlal", rules('<div onClick={() => {}} />').includes("clickable"));
assert("role=button + tabIndex geçerli", !rules('<div role="button" tabIndex={0} onClick={() => {}} />').includes("clickable"));
assert("dekoratif arka perde (role=presentation) geçerli", !rules('<div role="presentation" onClick={() => {}} />').includes("clickable"));
assert("aria-hidden sarmalayıcı geçerli", !rules('<span aria-hidden="true" onClick={() => {}} />').includes("clickable"));
assert("düğme zaten etkileşimli", !rules('<button onClick={() => {}}>Aç</button>').includes("clickable"));

// ── 5) Kural: aria-live değeri ─────────────────────────────────────────
assert("geçersiz aria-live ihlal", rules('<div aria-live="loud" />').includes("aria-live"));
assert("polite geçerli", !rules('<div aria-live="polite" role="status" />').includes("aria-live"));
assert("assertive geçerli", !rules('<div aria-live="assertive" />').includes("aria-live"));

// ── 6) Kural: html lang ────────────────────────────────────────────────
assert("lang yoksa ihlal", rules("<html><body /></html>").includes("html-lang"));
assert("lang varsa geçerli", !rules('<html lang="tr"><body /></html>').includes("html-lang"));

// ── 7) Kural: ID bağları (aria-ref / label-for) ─────────────────────────
assert("kırık aria-labelledby ihlal", rules('<div aria-labelledby="yok" />').includes("aria-ref"));
assert("var olan aria-labelledby geçerli", !rules('<h2 id="b">Başlık</h2><div aria-labelledby="b" />').includes("aria-ref"));
assert("kırık aria-describedby ihlal", rules('<input aria-label="x" aria-describedby="yok" />').includes("aria-ref"));
assert("kırık aria-controls ihlal", rules('<button aria-controls="yok">?</button>').includes("aria-ref"));
assert("çoklu id: biri eksikse ihlal", rules('<p id="a" /><div aria-describedby="a yok" />').filter((r) => r === "aria-ref").length === 1);
assert("çoklu id: hepsi varsa geçerli", !rules('<p id="a" /><p id="b" /><div aria-describedby="a b" />').includes("aria-ref"));
assert("dinamik bağ statik çözülemez → atlanır", !rules("<div aria-labelledby={x} />").includes("aria-ref"));
assert("şablon bağ da atlanır", !rules('<div aria-labelledby={`t-${i}`} />').includes("aria-ref"));
assert("kırık htmlFor ihlal", rules('<label htmlFor="yok">Ad</label>').includes("label-for"));
assert("eşleşen htmlFor geçerli", !rules('<label htmlFor="e">Ad</label><input id="e" />').includes("label-for"));
assert("başka dosyadaki id hedefi geçerli", !scanA11ySource("b.tsx", '<div aria-labelledby="uzak" />', ["uzak"]).length);
assert("id havuzu dışa aktarılır", collectStaticIds('<p id="a" /><div id="b" />').size === 2);
assert("id havuzu dinamik id'yi saymaz (statik değil)", collectStaticIds("<p id={x} />").size === 0);
assert("kırık bağ satır bildirir", scanA11ySource("t.tsx", '\n<div aria-controls="yok" />')[0]?.line === 2);

// ── Rapor yardımcıları ─────────────────────────────────────────────────
const mixed = scan('<input placeholder="x" /><img src="y" />');
assert("kural başına sayım", countByRule(mixed)["form-label"] === 1 && countByRule(mixed)["img-alt"] === 1);
assert("formatIssues yol:satır içerir", formatIssues(mixed).includes("test.tsx:1"));
assert("her kuralın okunur açıklaması var", Object.values(RULE_DESCRIPTIONS).every((d) => d.length > 20));

// ── 7) Depo kapısı (gerçek kaynaklar) ──────────────────────────────────
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name === "node_modules" || name.startsWith(".")) continue;
      walk(p, out);
    } else if (/\.tsx$/.test(name)) out.push(p);
  }
  return out;
}

const repoFiles = [...walk(join(process.cwd(), "src/components")), ...walk(join(process.cwd(), "src/app"))];
const repoSources = repoFiles.map((f) => ({ file: relative(process.cwd(), f), text: readFileSync(f, "utf8") }));
const repoIds = new Set<string>();
for (const s of repoSources) for (const id of collectStaticIds(s.text, s.file)) repoIds.add(id);
const repoIssues = repoSources.flatMap((s) => scanA11ySource(s.file, s.text, repoIds));
assert("depoda taranacak çok sayıda bileşen var", repoFiles.length > 60);
assert(
  `depoda erişilebilirlik ihlali yok${repoIssues.length ? `:\n${formatIssues(repoIssues.slice(0, 12))}` : ""}`,
  repoIssues.length === 0,
);
const unlabeled = repoIssues.filter((i) => i.rule === "form-label").length;
assert("form alanlarının tümü adlandırılmış", unlabeled === 0);

// Yeni kural eklenirse buraya da yazılmalı: kural kümesi sabittir.
assert("kural kümesi 8 kural", Object.keys(RULE_DESCRIPTIONS).length === 8);
// Çapraz dosya bağı gerçekten çözülüyor: yardım paneli kimliği hem düğmede hem panelde.
assert("yardım paneli kimliği id havuzunda", repoIds.has("help-center"));
assert("kırık id bağı yok", repoIssues.filter((i) => i.rule === "aria-ref" || i.rule === "label-for").length === 0);

console.log(`a11y-audit: ${ok} assert OK (${repoFiles.length} dosya, ${repoIssues.length} ihlal)`);
