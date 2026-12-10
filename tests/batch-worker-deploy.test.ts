/**
 * f-batch — worker **pod dağıtımı** sözleşmesi (Dockerfile + `ops/k8s/`).
 * Çalıştırma: npm run test:batch-deploy
 *
 * Neden statik denetim: bu depoda `kubectl`/küme yok; asıl sözleşme "tanım,
 * gerçekten çalışan betikle aynı bayrakları ve ortam değişkenlerini mi
 * kullanıyor" sorusudur. YAML ayrıştırıcı yeni bağımlılık olurdu (depo kuralı:
 * `tests/compose-posture.test.ts` de aynı gerekçeyle statik denetler).
 *
 * Sınır: bu test `kubectl apply`ın kabul edeceğini kanıtlamaz; adların,
 * imajın, sırların, güvenlik bağlamının ve bayrakların **tutarlı** olduğunu
 * kanıtlar. Kümede ilk çalıştırma kurumda yapılmalıdır.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

let failed = 0;
let ok = 0;
const check = (cond: boolean, msg: string) => {
  if (cond) {
    ok += 1;
    console.log(`PASS ${msg}`);
  } else {
    failed += 1;
    console.error(`FAIL ${msg}`);
  }
};

const root = join(__dirname, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

const dockerfile = read("Dockerfile");
const cron = read("ops/k8s/batch-worker-cronjob.yaml");
const job = read("ops/k8s/batch-worker-job.yaml");
const readme = read("ops/k8s/README.md");
const workerSrc = read("scripts/batch-worker.ts");
const manifestCli = read("scripts/batch-manifest.ts");
const manifestLib = read("src/lib/batchManifest.ts");
const crypto = read("src/lib/server/crypto.ts");
const gap = read("src/lib/gapAnalysis.ts");
const repo = read("src/lib/server/batchImportRepo.ts");
const dockerignore = read(".dockerignore");

/** Dockerfile'ın son hedefi (worker): `AS worker` sonrası. */
const workerStageIdx = dockerfile.indexOf("AS worker");
const workerStage = workerStageIdx >= 0 ? dockerfile.slice(dockerfile.lastIndexOf("FROM", workerStageIdx)) : "";

/** YAML'daki tüm `image:` değerleri. */
const images = (yaml: string) => [...yaml.matchAll(/^\s*image:\s*(\S+)\s*$/gm)].map((m) => m[1]!);
const envValue = (yaml: string, name: string): string | null => {
  const m = new RegExp(`- name: ${name}\\n\\s+value: "?([^"\\n]+)"?`).exec(yaml);
  return m ? m[1]!.trim() : null;
};
/** Son eşleşme: initContainer'ın bayrakları worker'ınkinden önce gelir. */
const argValue = (yaml: string, flag: string): string | null => {
  const all = [...yaml.matchAll(new RegExp(`- "--${flag}=([^"]+)"`, "g"))];
  return all.length ? all[all.length - 1]![1]! : null;
};

// ── 1) İmaj ───────────────────────────────────────────────────────────
check(workerStageIdx > dockerfile.indexOf("AS runner"), "Dockerfile: `worker` hedefi `runner`dan sonra tanımlı");
check(/FROM node:\d+-alpine AS worker/.test(workerStage), "Dockerfile: worker hedefi alpine node tabanlı");
check(/COPY --from=deps \/app\/node_modules \.\/node_modules/.test(workerStage), "Dockerfile: worker bağımlılıkları `deps` katmanından alır (tsx dahil)");
for (const p of ["package.json", "tsconfig.json", "src", "scripts"]) {
  check(new RegExp(`COPY --from=builder /app/${p.replace(/\./g, "\\.")} `).test(workerStage), `Dockerfile: worker '/app/${p}' kopyalar`);
}
check(!/COPY --from=builder \/app\/\.next/.test(workerStage), "Dockerfile: worker imajı Next.js derlemesini taşımaz");
check(/USER app/.test(workerStage), "Dockerfile: worker kök olmayan kullanıcıyla çalışır");
check(/ENTRYPOINT \["\.\/node_modules\/\.bin\/tsx", "scripts\/batch-worker\.ts"\]/.test(workerStage), "Dockerfile: ENTRYPOINT gerçek worker betiğini çalıştırır");
check(/WORKDIR \/app/.test(workerStage), "Dockerfile: çalışma dizini /app (yerel depolama yolu /app/.data ile uyumlu)");
check(/mkdir -p \/work && chown -R app:app/.test(workerStage), "Dockerfile: /work yazılabilir (CronJob manifesti buraya yazar)");
check(/process\.cwd\(\)/.test(crypto) && /mountPath: \/app\/\.data/.test(cron), "yerel depolama yolu (cwd/.data) pod bağlamasıyla uyumlu");
for (const d of ["src", "scripts"]) {
  check(!new RegExp(`^${d}\\/?$`, "m").test(dockerignore), `.dockerignore '${d}' klasörünü dışlamaz (worker imajı kodsuz kalmasın)`);
}
check(/^tests$/m.test(dockerignore), ".dockerignore testleri imaj dışında tutar (imaj küçük kalır)");

// ── 2) Tanım kimliği ──────────────────────────────────────────────────
check(/^kind: CronJob$/m.test(cron), "CronJob: kind doğru");
check(/^kind: Job$/m.test(job), "Job: kind doğru");
for (const [name, yaml] of [["CronJob", cron], ["Job", job]] as const) {
  check(new RegExp(`name: atikviewer-batch-worker`).test(yaml), `${name}: ad sabit`);
  check(/namespace: atikviewer/.test(yaml), `${name}: namespace atikviewer`);
  check(/app\.kubernetes\.io\/component: batch-worker/.test(yaml), `${name}: bileşen etiketi`);
  check(/restartPolicy: Never/.test(yaml), `${name}: restartPolicy Never (tur tek seferlik)`);
  check(/automountServiceAccountToken: false/.test(yaml), `${name}: servis hesabı belirteci bağlanmaz`);
  check(/runAsNonRoot: true/.test(yaml), `${name}: runAsNonRoot`);
  check(/type: RuntimeDefault/.test(yaml), `${name}: seccomp RuntimeDefault`);
  check(/readOnlyRootFilesystem: true/.test(yaml), `${name}: salt okunur kök dosya sistemi`);
  check(/allowPrivilegeEscalation: false/.test(yaml), `${name}: yetki yükseltme kapalı`);
  check(/drop: \["ALL"\]/.test(yaml), `${name}: tüm Linux yetenekleri kapalı`);
  check(/activeDeadlineSeconds: \d+/.test(yaml), `${name}: üst süre sınırı var`);
  check(/ttlSecondsAfterFinished: \d+/.test(yaml), `${name}: biten iş temizlenir`);
  check(/claimName: atikviewer-batch-inbox/.test(yaml), `${name}: inbox PVC bağlı`);
  check(/mountPath: \/data\/inbox\n\s+readOnly: true/.test(yaml), `${name}: inbox salt okunur bağlanır`);
  check(/emptyDir: \{\}/.test(yaml) && /mountPath: \/work/.test(yaml), `${name}: manifest için paylaşılan emptyDir`);
  check(/mountPath: \/tmp/.test(yaml), `${name}: salt okunur kök için /tmp birimi`);
  check(/secretKeyRef/.test(yaml), `${name}: sırlar Secret'tan gelir`);
  check(!/postgresql:\/\//.test(yaml), `${name}: düz metin veritabanı adresi yok`);
  check(!/password:/i.test(yaml), `${name}: düz metin parola alanı yok`);
}

// ── 3) İmaj etiketi tutarlılığı ───────────────────────────────────────
const cronImages = images(cron);
const jobImages = images(job);
check(cronImages.length === 2 && jobImages.length === 2, "her tanımda init + worker imajı var");
check(new Set([...cronImages, ...jobImages]).size === 1, `imaj etiketi iki tanımda aynı (${[...new Set([...cronImages, ...jobImages])].join(", ")})`);
check(/^atikviewer-worker:\d+\.\d+\.\d+$/.test(cronImages[0] ?? ""), `imaj adı+sürüm sabitlenmiş, latest değil (${cronImages[0]})`);
check(!/:latest/.test(cron + job), "tanımlarda `:latest` yok");
check(workerStage.length > 0, "worker imajı Dockerfile'da üretilebilir (`--target worker`)");

// ── 4) Bayrak / ortam değişkeni sözleşmesi ────────────────────────────
for (const [name, yaml] of [["CronJob", cron], ["Job", job]] as const) {
  const maxBytesEnv = envValue(yaml, "BATCH_MAX_BYTES");
  const maxBytesArg = argValue(yaml, "max-bytes");
  check(maxBytesEnv !== null && maxBytesEnv === maxBytesArg, `${name}: BATCH_MAX_BYTES = --max-bytes (${maxBytesEnv})`);
  const leaseEnv = envValue(yaml, "BATCH_LEASE_MS");
  const leaseArg = argValue(yaml, "lease-ms");
  check(leaseEnv !== null && leaseEnv === leaseArg, `${name}: BATCH_LEASE_MS = --lease-ms (${leaseEnv})`);
  const manifestEnv = envValue(yaml, "BATCH_MANIFEST");
  check(manifestEnv !== null && (argValue(yaml, "manifest") ?? "").startsWith(manifestEnv), `${name}: BATCH_MANIFEST = --manifest`);
  check(/"--once"/.test(yaml), `${name}: worker tek tur koşar (--once)`);
  check(/fieldPath: metadata\.name/.test(yaml), `${name}: BATCH_WORKER_ID pod adından (eşzamanlı pod'lar karışmaz)`);
  check(/command: \["\.\/node_modules\/\.bin\/tsx", "scripts\/batch-manifest\.ts"\]/.test(yaml), `${name}: initContainer manifest üreticisini çalıştırır`);
  check(/"--dir=\/data\/inbox"/.test(yaml) && /"--out=\/work\/manifest\.json"/.test(yaml), `${name}: manifest giriş/çıkış yolları sabit`);
  check(/"--max-items=\d+"/.test(yaml), `${name}: manifest adet sınırı verilir`);
  check(/BATCH_ID/.test(yaml), `${name}: sabit BATCH_ID (yeniden kuyruklama dedupe)`);
}

// Bayraklar gerçekten betikte mi?
for (const flag of ["--once", "--manifest=", "--max-bytes=", "--lease-ms=", "--worker-id=", "--no-persist"]) {
  check(workerSrc.includes(flag), `batch-worker.ts: ${flag} bayrağını destekler`);
}
for (const flag of ["--dir=", "--out=", "--batch-id=", "--max-items=", "--max-bytes=", "--no-hash", "--allow-unknown"]) {
  check(manifestCli.includes(`--${flag.replace(/^--/, "").replace(/=$/, "=")}`) || manifestCli.includes(flag), `batch-manifest.ts: ${flag} bayrağını destekler`);
}
// Ortam değişkenleri okunuyor mu? (tanımda kullanılan her ad kodda geçmeli)
const envNames = new Set([...[...cron.matchAll(/^\s*- name: ([A-Z][A-Z0-9_]+)$/gm), ...job.matchAll(/^\s*- name: ([A-Z][A-Z0-9_]+)$/gm)].map((m) => m[1]!)]);
const allSource = workerSrc + manifestCli + manifestLib + repo + crypto;
for (const envName of envNames) {
  check(allSource.includes(envName), `tanımdaki ortam değişkeni kodda okunuyor: ${envName}`);
}
check([...envNames].includes("DATA_ENCRYPTION_KEY"), "kuyruk/dosya şifreleme anahtarı tanımda (payload açılamaz kalmasın)");

// ── 5) CronJob'a özel ─────────────────────────────────────────────────
check(/concurrencyPolicy: Forbid/.test(cron), "CronJob: turlar üst üste binmez");
check(/schedule: "\*\/15 \* \* \* \*"/.test(cron), "CronJob: 15 dakikalık çizelge");
check(/startingDeadlineSeconds: \d+/.test(cron), "CronJob: kaçırılan tur için başlama sınırı");
check(/successfulJobsHistoryLimit: \d+/.test(cron) && /failedJobsHistoryLimit: \d+/.test(cron), "CronJob: geçmiş iş sayısı sınırlı");
check(/backoffLimit: \d+/.test(cron), "CronJob: yeniden deneme sınırı tanımlı");
const cronLease = Number(envValue(cron, "BATCH_LEASE_MS"));
check(cronLease === 900000, `CronJob: kilit süresi tur süresine göre (${cronLease} ms)`);

// ── 6) Job'a özel ─────────────────────────────────────────────────────
check(/parallelism: 1/.test(job), "Job: varsayılan tek pod (manifest her pod'da yeniden üretilmez)");
check(/completions: 1/.test(job), "Job: tek tamamlanma");
check(/backoffLimit: 0/.test(job), "Job: otomatik yeniden deneme yok (kaçak kuyruk büyümesi olmasın)");
const jobLease = Number(envValue(job, "BATCH_LEASE_MS"));
check(jobLease >= 1800000, `Job: uzun tur için kilit süresi (${jobLease} ms)`);
check(/"--batch-id=arsiv-2026"/.test(job) || /--batch-id=/.test(job), "Job: manifest üretiminde sabit batch kimliği");

// ── 7) README sözleşmesi ──────────────────────────────────────────────
for (const f of ["batch-worker-cronjob.yaml", "batch-worker-job.yaml"]) {
  check(readme.includes(f), `README: ${f} belgelenmiş`);
}
check(/--target worker/.test(readme), "README: worker imajı derlemesi (`--target worker`)");
check(/atikviewer-secrets/.test(readme) && /database-url/.test(readme), "README: Secret adı/anahtarı belgelenmiş");
check(/sahip \(postgres\) rol KULLANMAYIN|sahip rolle bağlanmak/i.test(readme), "README: RLS rolü uyarısı var");
check(/ortak yürütücü/.test(readme), "README: teslim edilmeyen (STOW ortak yürütücü) dürüstçe yazılı");
check(/ops\/k8s\/batch-worker-cronjob\.yaml/.test(gap), "gapAnalysis: dağıtım tanımına atıf var");

console.log(`\nbatch-worker-deploy: ${ok} PASS, ${failed} FAIL`);
if (failed > 0) process.exit(1);
