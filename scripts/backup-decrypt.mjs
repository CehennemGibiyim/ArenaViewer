#!/usr/bin/env node
/** Decrypt downloaded backup objects; validate database TOC or manifest JSON. */
import { spawn } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import nextEnv from "@next/env";
import { decryptBackup, backupEncryptionKey } from "../src/lib/server/backupCrypto.ts";

nextEnv.loadEnvConfig(process.cwd());

const inPath = process.argv.find((arg) => arg.startsWith("--in="))?.slice(5);
const outPath = process.argv.find((arg) => arg.startsWith("--out="))?.slice(6);
const kind = process.argv.find((arg) => arg.startsWith("--type="))?.slice(7) ?? "dump";
if (!inPath || !outPath || !["dump", "manifest"].includes(kind)) {
  console.error("Kullanım: npm run backup:decrypt -- --in=backup-object.avbkp --out=output [--type=dump|manifest]");
  process.exit(2);
}

function verifyToc(file) {
  return new Promise((resolve, reject) => {
    const child = spawn("pg_restore", ["--list", file], { stdio: ["ignore", "pipe", "pipe"] });
    const out = [];
    const err = [];
    child.stdout.on("data", (b) => out.push(b));
    child.stderr.on("data", (b) => err.push(b));
    child.once("error", reject);
    child.once("close", (code) => {
      const text = Buffer.concat(out).toString("utf8");
      if (code !== 0 || !text.startsWith("; Archive created at")) reject(new Error(`pg_restore doğrulaması başarısız: ${Buffer.concat(err).toString("utf8").slice(-800)}`));
      else resolve();
    });
  });
}

async function main() {
  const cipher = await readFile(inPath);
  const plain = decryptBackup(cipher, backupEncryptionKey());
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "av-backup-verify-"));
  try {
    await chmod(tempDir, 0o700);
    if (kind === "manifest") {
      JSON.parse(plain.toString("utf8"));
    } else {
      const tempDump = path.join(tempDir, "database.dump");
      await writeFile(tempDump, plain, { mode: 0o600, flag: "wx" });
      await verifyToc(tempDump);
    }
    // Do not overwrite an existing restore artifact by accident.
    await writeFile(outPath, plain, { mode: 0o600, flag: "wx" });
    console.log(`Şifreli ${kind === "manifest" ? "manifest" : "veritabanı yedeği"} doğrulandı ve yazıldı: ${path.resolve(outPath)} (${plain.length} bayt).`);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error("Yedek çözülemedi/doğrulanamadı:", error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
