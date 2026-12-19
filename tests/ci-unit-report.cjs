/* CI sarmalayıcısı: sahte npm ile çıkış durumu, sınırlandırılmış anotasyon ve temizlik. */
const assert = require("node:assert/strict");
const { mkdtempSync, mkdirSync, writeFileSync, rmSync, readdirSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = path.resolve(__dirname, "..");
const temp = mkdtempSync(path.join(tmpdir(), "unit-report-test-"));
const bin = path.join(temp, "bin");
const runner = path.join(temp, "runner");
const badRelay = path.join(temp, "bad-relay");
mkdirSync(bin); mkdirSync(runner); mkdirSync(badRelay);
writeFileSync(path.join(badRelay, "awk"), "#!/usr/bin/env bash\ncat >/dev/null\nexit 41\n", { mode: 0o755 });
writeFileSync(path.join(bin, "npm"), `#!/usr/bin/env bash
[ "$1" = test ] || exit 99
case "$FAKE_SCENARIO" in
  pass) printf '> demo@1 test:first\\nall good\\n'; exit 0 ;;
  fail) printf '> demo@1 test:first\\n> demo@1 test:knee-seg\\n'; printf 'private-diagnostic-string\\n' >&2; exit 17 ;;
  invalid) printf '> demo@1 test:safe\\n> demo@1 test:bad%%0Ainjected\\n'; exit 23 ;;
  unknown) printf 'no npm script header\\n'; exit 11 ;;
  *) exit 98 ;;
esac
`, { mode: 0o755 });
function run(scenario, runnerTemp = runner, failRelay = false) {
  return spawnSync("bash", [path.join(root, "scripts/ci/unit-tests.sh")], {
    cwd: root, encoding: "utf8", env: { ...process.env, PATH: `${failRelay ? `${badRelay}:` : ""}${bin}:${process.env.PATH}`, RUNNER_TEMP: runnerTemp, FAKE_SCENARIO: scenario },
  });
}
try {
  let result = run("pass");
  assert.equal(result.status, 0); assert.match(result.stdout, /all good/);
  assert.doesNotMatch(result.stdout, /::error title=Unit test failure/);
  result = run("fail");
  assert.equal(result.status, 17); assert.match(result.stdout, /private-diagnostic-string/);
  const annotation = result.stdout.split("\n").find((line) => line.startsWith("::error title=Unit test failure"));
  assert.ok(annotation); assert.match(annotation, /Last announced npm test: test:knee-seg; npm exit: 17; output relay exit: 0/);
  assert.doesNotMatch(annotation, /private-diagnostic-string/);
  result = run("invalid");
  assert.equal(result.status, 23); assert.match(result.stdout, /Last announced npm test: test:safe;/);
  assert.doesNotMatch(result.stdout.split("\n").find((line) => line.startsWith("::error")), /bad%0A/);
  result = run("unknown");
  assert.equal(result.status, 11); assert.match(result.stdout, /Last announced npm test: unknown;/);
  result = run("pass", runner, true);
  assert.equal(result.status, 41, "çıktı aktarma hatası başarıya dönüşmemeli");
  assert.match(result.stdout, /npm exit: 0; output relay exit: 41/);
  assert.deepEqual(readdirSync(runner), [], "geçici test adı dosyası silinmeli");
  result = run("pass", path.join(temp, "missing"));
  assert.notEqual(result.status, 0, "geçici dosya oluşturma hatası başarıya dönüşmemeli");
  console.log("CI birim test tanısı: PASS (sahte npm; durum, anotasyon ve temizlik)");
} finally { rmSync(temp, { recursive: true, force: true }); }
