#!/usr/bin/env tsx
/**
 * i-a11y — erişilebilirlik kaynak denetimi CLI.
 *
 *   npm run a11y:audit            # src/components + src/app (+ isteğe bağlı yollar)
 *   npm run a11y:audit -- src/components/AdminPanel.tsx --json
 *
 * Çıkış kodu: 0 = ihlal yok, 1 = ihlal var (CI kapısı), 2 = kullanım hatası.
 * Kural kümesi `src/lib/a11yAudit.ts` içindedir; sınırları orada yazılıdır.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { collectStaticIds, countByRule, formatIssues, scanA11ySource, type A11yIssue } from "../src/lib/a11yAudit";

const argv = process.argv.slice(2);
const json = argv.includes("--json");
const paths = argv.filter((a) => !a.startsWith("--"));
const roots = paths.length ? paths : ["src/components", "src/app"];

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

const files = roots.flatMap((r) => {
  try {
    return statSync(r).isDirectory() ? walk(r) : [r];
  } catch {
    console.error(`Yol bulunamadı: ${r}`);
    process.exit(2);
  }
});

// İki aşama: önce **tüm** dosyalardaki statik id'ler toplanır (bileşenler arası
// `aria-labelledby` bağı geçerli olabilir), sonra her dosya denetlenir.
const sources = files.map((f) => ({ file: relative(process.cwd(), f), text: readFileSync(f, "utf8") }));
const knownIds = new Set<string>();
for (const s of sources) for (const id of collectStaticIds(s.text, s.file)) knownIds.add(id);

const issues: A11yIssue[] = sources.flatMap((s) => scanA11ySource(s.file, s.text, knownIds));

if (json) {
  process.stdout.write(JSON.stringify({ files: files.length, violations: issues.length, byRule: countByRule(issues), issues }, null, 2) + "\n");
} else if (issues.length === 0) {
  console.log(`Erişilebilirlik denetimi: ${files.length} dosya, ihlal yok.`);
} else {
  console.error(formatIssues(issues));
  console.error(`\n${issues.length} ihlal (${Object.entries(countByRule(issues)).map(([k, v]) => `${k}=${v}`).join(", ")}) — ${files.length} dosya tarandı.`);
  console.error("Kurallar ve gerekçeleri: src/lib/a11yAudit.ts");
}

process.exit(issues.length === 0 ? 0 : 1);
