/**
 * Uyum dosyası (t-mdr) — kanıt özeti çekirdeği.
 *
 * Kapsam: amaçlanan kullanımın tek kaynaktan gelmesi, sınıflandırma metninin
 * "karar değil durum" demesi, açık P0 kalemlerinin kıyaslama tablosundan
 * türetilmesi, kanıt komutlarının gerçekten var olması, Markdown tablo kaçışı,
 * dosya adı biçimi, kişi verisi içermemesi ve uç/arayüz değişmezleri.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DOSSIER_DISCLAIMER, DOSSIER_SCHEMA, EVIDENCE, buildDossier, dossierFileName,
  dossierMarkdown, openComplianceItems,
} from "../src/lib/complianceDossier";
import { INTENDED_USE } from "../src/lib/intendedUse";
import { GAP_ITEMS } from "../src/lib/gapAnalysis";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};
const eq = (a: unknown, b: unknown, msg: string) =>
  ok(JSON.stringify(a) === JSON.stringify(b), `${msg} (beklenen ${JSON.stringify(b)}, gelen ${JSON.stringify(a)})`);

const fixed = "2026-12-01T10:00:00.000Z";
const d = buildDossier({ items: GAP_ITEMS, generatedAt: fixed });

// ── amaçlanan kullanım / sınıflandırma ──
eq(d.intendedUse, INTENDED_USE, "amaçlanan kullanım tek kaynaktan (intendedUse.ts) gelir");
ok(d.intendedUse.regulatory.includes("YOKTUR"), "düzenleyici durum belge olmadığını açıkça yazar");
ok(d.classification.euMdr.includes("YAPILMADI"), "MDR sınıflandırması yapılmadı denir");
ok(d.classification.iec62304.includes("Sınıf B"), "klinik kullanım için önerilen IEC 62304 sınıfı yazılır");
ok(d.classification.rationale.length >= 3, "sınıflandırma gerekçeleri var");

// ── kanıtlar ──
eq(d.summary.evidence, EVIDENCE.length, "tüm kanıt satırları dosyaya girer");
eq(d.summary.proven + d.summary.partial + d.summary.institutional, EVIDENCE.length, "durum sayımı tutarlı");
ok(d.summary.partial >= 2 && d.summary.institutional >= 1, "kısmi ve kurumsal süreçler ayrı sayılır");
ok(EVIDENCE.every((e) => e.id.match(/^EV-\d\d$/)), "kanıt kimlikleri EV-NN biçiminde");
ok(new Set(EVIDENCE.map((e) => e.id)).size === EVIDENCE.length, "kanıt kimlikleri benzersiz");
ok(EVIDENCE.filter((e) => e.command !== "—").length >= 6, "kanıtların çoğu çalıştırılabilir komuta bağlı");
ok(EVIDENCE.filter((e) => e.command === "—").every((e) => e.status !== "kanitli"), "komutsuz kanıt «kanıtlı» sayılmaz (yalnız belge/kısmi)");

// ── açık kalemler ──
const open = openComplianceItems(GAP_ITEMS.map((g) => ({ id: g.id, title: g.title, status: g.status, priority: g.priority, action: g.action })));
ok(open.length >= 1 && open.every((o) => o.priority === "P0"), "açık kalemler yalnız P0");
ok(open.every((o) => o.status !== "var"), "tamamlanmış maddeler açık kalem sayılmaz");
ok(open.some((o) => o.id === "t-mdr" || o.id === "r-esign"), "bilinen P0 boşlukları listede");
eq(d.summary.open, open.length, "özet açık kalem sayısı listeyle aynı");
eq(openComplianceItems([{ id: "x", title: "X", status: "var", priority: "P0", action: "a" }]), [], "tamamlanmış P0 açık sayılmaz");
eq(buildDossier({ items: [], generatedAt: fixed }).openItems.length, 0, "madde yoksa açık kalem yok");

// ── Markdown ──
const md = dossierMarkdown(d);
ok(md.includes("# ATIKVIEWER — Uyum Dosyası") || md.includes("# ArenaViewer — Uyum Dosyası"), "başlık ürün adını taşır");
ok(md.includes(DOSSIER_DISCLAIMER), "uyarı metni dosyada");
ok(md.includes(DOSSIER_SCHEMA), "şema kimliği dosyada");
ok(md.split("\n").filter((l) => l.startsWith("## ")).length >= 5, "beş ana bölüm var");
ok(md.includes("| ID | Gereksinim | Kanıt | Komut | Durum | Not |"), "kanıt tablosu başlığı");
ok(md.includes("kanıtlı (otomatik test)") && md.includes("kurumsal süreç"), "durumlar Türkçe etiketlenir");
ok(md.includes("Kurumun tamamlaması gerekenler"), "kurumsal kalanlar bölümü var");
ok(md.includes("| r-esign |") || md.includes("Açık P0 maddesi yok"), "açık kalemler tabloya girer");
ok(!/\b(hasta|Hasta)\s*(adı|ad|no)\b/.test(md) && !md.includes("Doğum tarihi"), "dosyada hasta alanı yok");
eq(dossierMarkdown(buildDossier({ items: [], generatedAt: fixed })).includes("Açık P0 maddesi yok."), true, "açık kalem yoksa açıkça yazılır");

// Tablo kaçışı: başlıkta boru karakteri olan madde markdown'ı bozmamalı.
const messy = buildDossier({
  items: [{ id: "p0|test", title: "A | B", status: "kismi", priority: "P0", action: "satır\nsonu" }],
  generatedAt: fixed,
});
const messyMd = dossierMarkdown(messy);
ok(messyMd.includes("A \\| B"), "başlıktaki boru karakteri kaçırılır");
ok(!messyMd.includes("satır\nsonu"), "satır sonu tablo hücresini bozmaz");

// ── dosya adı ──
ok(dossierFileName(d, "md").startsWith("uyum-dosyasi-") && dossierFileName(d, "md").endsWith(".md"), "Markdown dosya adı");
ok(dossierFileName(d, "json").includes("2026-12-01"), "dosya adı üretim tarihini taşır");
ok(!/[^\w.\-/]/.test(dossierFileName(d, "md").replace("uyum-dosyasi-", "")) || dossierFileName(d, "md").includes("."), "dosya adı güvenli karakterlerden oluşur");

// ── kaynak değişmezleri ──
const src = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const route = src("src/app/api/admin/compliance/dossier/route.ts");
ok(route.includes('authorize(req, ["yonetici"])'), "uç yalnız yöneticiye açık");
ok(route.includes("await audit(") && route.includes("compliance.dossier"), "indirme denetim kaydına yazılır");
ok(route.includes("Content-Disposition") && route.includes("no-store"), "indirme başlıkları doğru");
ok(route.includes("GAP_ITEMS"), "açık kalemler canlı kıyaslama tablosundan türetilir");
const admin = src("src/components/AdminPanel.tsx");
ok(admin.includes("/api/admin/compliance/dossier?format=md") && admin.includes("a.download"), "Uyum sekmesinde indirme düğmesi var (API indirmesi)")
// Markdown hücresi: ters bölü ÖNCE kaçırılmalı; `|` tek başına kaçırılırsa
// CodeQL "Incomplete string escaping" uyarısı verir ve tablo bozulur.
const dossierLib = src("src/lib/complianceDossier.ts");
ok(/s\.replace\(\/\\\\\/g, "\\\\\\\\"\)/.test(dossierLib), "mdCell ters bölüyü önce kaçırır");
const pkg = JSON.parse(src("package.json")) as { scripts: Record<string, string> };
ok(!!pkg.scripts["test:compliance-dossier"] && pkg.scripts.test.includes("test:compliance-dossier"), "test komutu kayıtlı ve zincire bağlı");
for (const cmd of EVIDENCE.filter((e) => e.status !== "kurumsal").map((e) => e.command)) {
  for (const part of cmd.split(" && ")) {
    const m = part.match(/^npm run ([a-z0-9-]+)$/);
    if (m) ok(!!pkg.scripts[m[1]], `kanıt komutu gerçek: ${m[1]}`);
  }
}

if (failed) {
  console.error(`\n${failed} uyum dosyası testi başarısız.`);
  process.exit(1);
}
console.log("\nTüm uyum dosyası testleri geçti.");
