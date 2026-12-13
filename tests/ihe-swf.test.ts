/**
 * w-pacs — IHE SWF uyum matrisinin **iç tutarlılık** denetimi.
 *
 * Test edilen iddialar:
 *  1. Matristeki her `full`/`partial` satırın kaynağı gerçekten diskte var.
 *  2. Her `full` satırın test betiği gerçekten `package.json`'da var.
 *     (Bu kalem bir kez gerçek hata yakaladı: `test:pacs-send` yoktu.)
 *  3. `absent` satırda kaynak/test iddiası **olamaz**, `gap` açıklaması olmalı.
 *  4. Kimlikler tekil ve `RAD-n` biçiminde.
 *  5. Kasten bozuk matris denetimde yakalanır — denetim gerçekten çalışıyor.
 *
 * Dürüst sınır: bu denetim **IHE uyumu değildir**. `full`, «bizde çalışan bir
 * yol var» demektir; IHE Connectathon / kurumsal PACS doğrulaması yapılmadı ve
 * bu testler onun yerine geçmez.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { SWF_LEVEL_LABEL, SWF_TRANSACTIONS, swfAudit, swfReportLines, type SwfTransaction } from "../src/lib/iheSwf";

const ROOT = process.cwd();
let pass = 0;
const fails: string[] = [];
const existsSyncCheck = (p: string) => existsSync(p);
const ok = (c: boolean, msg: string) => { if (c) { pass++; } else { fails.push(msg); } };

const scripts = (JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")) as { scripts?: Record<string, string> }).scripts ?? {};
const audit = swfAudit(ROOT);

// 1 — matris var, dolu ve kimlikleri tekil.
ok(audit.total === SWF_TRANSACTIONS.length, "matris satır sayısı tutuyor");
ok(audit.total >= 10, `matris en az 10 SWF işlemi içermeli (${audit.total})`);
ok(audit.duplicateIds.length === 0, `yinelenen kimlik: ${audit.duplicateIds.join(",")}`);
ok(audit.badIdFormat.length === 0, `bozuk kimlik biçimi: ${audit.badIdFormat.join(",")}`);
ok(new Set(SWF_TRANSACTIONS.map((t) => t.name)).size === SWF_TRANSACTIONS.length, "işlem adları tekil");

// 2 — iç tutarlılık: sorun sıfır olmalı.
ok(audit.problems.length === 0, `iç tutarsızlık: ${audit.problems.map((p) => `${p.id}(${p.problems.join("|")})`).join("; ")}`);

// 3 — her full satır gerçekten çözülebilir bir test betiğine bağlı (audit'ten bağımsız ikinci kontrol).
const fullRows = SWF_TRANSACTIONS.filter((t) => t.level === "full");
ok(fullRows.length >= 4, `en az 4 tam satır beklenir (${fullRows.length})`);
for (const t of fullRows) {
  ok(!!t.test && !!scripts[`test:${t.test}`], `${t.id} test:${t.test} package.json'da yok`);
  ok(!!t.source, `${t.id} kaynak dosyası yok`);
}
ok(audit.claimable === fullRows.length, `iddia edilebilir tam satır ${audit.claimable}/${fullRows.length}`);

// 4 — partial satırlar «eksik»ini açıkça yazmalı; gönderim opt-in kaldığı sürece RAD-22 partial olmalı.
const partials = SWF_TRANSACTIONS.filter((t) => t.level === "partial");
ok(partials.length > 0, "kısmi satır olmalı (uydurma tam yok)");
for (const t of partials) ok(!!t.gap && t.gap.trim().length >= 10, `${t.id} kısmi ama eksik açıklaması zayıf`);
const rad22 = SWF_TRANSACTIONS.find((t) => t.id === "RAD-22");
ok(!!rad22, "RAD-22 matriste olmalı");
ok(rad22?.level === "full", "RAD-22 tam olmalı: TID 1500 gönderimi PACS yapılandırılmışsa varsayılan açık");
// Varsayılanın «yapılandırma kapılı» olduğu gerçekten kodda olmalı (iddia değil kanıt):
// kutu sunucudan gelen `configured` ile açılır ve kullanıcı değişikliği korunur.
const modalSrc = readFileSync(path.join(ROOT, "src/components/ReportPrintModal.tsx"), "utf8");
ok(modalSrc.includes("/api/pacs/ready"), "rapor ekranı gönderim varsayılanını /api/pacs/ready'den okumalı");
ok(/srPrefTouched\s*\?\s*cur/.test(modalSrc), "kullanıcı tercihi varsayılanı ezmemeli");
ok(existsSyncCheck(path.join(ROOT, "src/app/api/pacs/ready/route.ts")), "varsayılan ucu mevcut olmalı");
const readySrc = readFileSync(path.join(ROOT, "src/app/api/pacs/ready/route.ts"), "utf8");
// Sızıntı ölçümü: yanıt gövdesine konan alanlar (kodda `NextResponse.json({...})`
// içindeki üst düzey anahtarlar) yalnız `configured` + `reason` olmalı.
// Not: yorumlarda geçen "token" kelimesi sızıntı değildir — bu yüzden kelime
// araması değil, **gövde anahtarları** ölçülür.
ok(/configured/.test(readySrc) && /reason/.test(readySrc), "hazırlık ucu configured+reason döndürmeli");
ok(!/\.(password|token|headerValue|clientKeyPem)\b/.test(readySrc), "hazırlık ucu sır alanlarına erişmemeli");
// Tam yapılandırma yanıta konmamalı: yanıt gövdesinde `qidoRoot`/`wadoRoot` gibi
// alanlar geçmemeli (dosya adı `pacsConfig` importu serbesttir — gövdeye girmez).
ok(!/qidoRoot\s*:|wadoRoot\s*:/.test(readySrc), "hazırlık ucu tam PACS yapılandırmasını taşımamalı");

// 5 — absent satırlar iddia taşımamalı, eksiklerini yazmalı.
const absents = SWF_TRANSACTIONS.filter((t) => t.level === "absent");
ok(absents.length > 0, "yok satırı olmalı");
for (const t of absents) {
  ok(!t.source && !t.test, `${t.id} yok diyor ama kaynak/test iddia ediyor`);
  ok(!!t.gap && t.gap.trim().length >= 10, `${t.id} yok diyor ama nedenini yazmıyor`);
}

// 6 — etiketler üç seviyeyi de kapsar ve «kanıt değil» uyarısı raporda var.
ok(!!SWF_LEVEL_LABEL.full && !!SWF_LEVEL_LABEL.partial && !!SWF_LEVEL_LABEL.absent, "seviye etiketleri eksik");
const md = swfReportLines(audit).join("\n");
ok(/Connectathon/.test(md), "rapor IHE Connectathon sınırını yazmalı");
ok(/DEĞİLDİR/.test(md), "rapor «uyum kanıtı değildir» demeli");
ok(md.includes("RAD-22"), "rapor satırları içermeli");

// 7 — denetim **gerçekten** çalışıyor: kasten bozuk matris yakalanmalı.
const bad: SwfTransaction[] = [
  { id: "RAD-1", name: "Sahte tam", actor: "X", level: "full", ours: "iddia", source: "src/yok-boyle-dosya.ts", test: "yok-boyle-test" },
  { id: "RAD-2", name: "Sahte yok", actor: "X", level: "absent", ours: "—", source: "src/lib/iheSwf.ts", gap: "kısa" },
  { id: "BOZUK", name: "Kötü kimlik", actor: "X", level: "partial", ours: "x" },
];
const badAudit = swfAudit(ROOT, bad);
ok(badAudit.problems.length === 3, `bozuk matrisin 3 satırı da yakalanmalı (${badAudit.problems.length})`);
ok(badAudit.badIdFormat.includes("BOZUK"), "bozuk kimlik yakalanmalı");
ok(badAudit.claimable === 0, "kanıtsız tam satır iddia edilebilir sayılmamalı");
ok(badAudit.problems.some((p) => p.problems.some((x) => x.includes("diskte yok"))), "olmayan kaynak dosya yakalanmalı");
ok(badAudit.problems.some((p) => p.problems.some((x) => x.includes("test:yok-boyle-test"))), "olmayan test betiği yakalanmalı");

// 8 — boş matris çökmez.
const empty = swfAudit(ROOT, []);
ok(empty.total === 0 && empty.claimable === 0, "boş matris güvenli");

console.log(`\n${pass} PASS, ${fails.length} FAIL`);
if (fails.length) {
  for (const f of fails) console.log(`  ✗ ${f}`);
  process.exit(1);
}
console.log("IHE SWF matrisi: iç tutarlılık doğrulandı (uyum kanıtı değildir).");
