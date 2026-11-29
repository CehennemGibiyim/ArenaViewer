import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const read = (path: string) => readFileSync(resolve(path), "utf8");
const route = read("src/app/api/audit/archive/sweep/route.ts");
const script = read("scripts/audit-archive.mjs");
const pkg = JSON.parse(read("package.json")) as { scripts: Record<string, string> };
const setup = read("docs/YEDEK_VE_DR.md");

assert.match(route, /timingSafeEqual/);
assert.match(route, /CRON_SECRET/);
assert.match(route, /status:\s*503/);
assert.match(route, /status:\s*401/);
assert.match(route, /runArchive\(\)/);
assert.match(route, /audit\.archive_auto/);
assert.match(script, /\/api\/audit\/archive\/sweep/);
assert.match(script, /Authorization:\s*`Bearer \$\{secret\}`/);
assert.match(script, /--until-done/);
assert.ok(pkg.scripts["audit-archive"]?.includes("scripts/audit-archive.mjs"));
assert.ok(pkg.scripts["test:audit-archive-cron"]?.includes("tests/audit-archive-cron.test.ts"));
assert.match(pkg.scripts.test, /test:audit-archive-cron/);
assert.match(setup, /\/api\/audit\/archive\/sweep/);
console.log("PASS zamanlanmış denetim arşivi: Bearer CRON_SECRET, sabit zamanlı kontrol, CLI, tekrar sınırı ve kurulum belgesi");
