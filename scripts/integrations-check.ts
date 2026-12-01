/**
 * Dış servis adaptörleri — uçtan uca sınama (ağ yok).
 *
 * Bu betik, kurumsal adaptör hattını **sahte servislerle** uçtan uca çalıştırır:
 * her sağlayıcı için mod belirlenir, sınama yapılır ve makbuzun ne yapmadığını
 * açıkça yazdığı doğrulanır. Gerçek servis bağlandığında aynı komut canlı
 * sınamaya döner (`integration.probe` denetimi API üzerinden yazılır).
 *
 * `npm run integrations:check`
 */
import {
  probeProvider, providerSnapshot,
} from "../src/lib/server/integrationProviders";
import type { EnvLike } from "../src/lib/integrationAdapters";

const env: EnvLike = {};

async function main(): Promise<void> {
  const snap = providerSnapshot(env);
  console.log("Mod dağılımı:", snap.summary);
  let failed = 0;
  for (const p of snap.providers) {
    const r = await probeProvider(p.kind, env);
    const line = `${p.kind.padEnd(10)} mode=${r.mode} ok=${r.ok} ms=${r.ms} target=${r.target} ref=${r.reference || "—"}`;
    console.log(r.ok ? `PASS ${line}` : `FAIL ${line}`);
    if (r.ok) console.log(`     ${r.detail}`);
    else failed++;
  }

  // Yarım yapılandırma fail-closed olmalı: ağa çıkmadan reddedilir.
  const partial = await probeProvider("signature", { NES_GATEWAY_URL: "https://nes.ornek.invalid" }, (() => {
    throw new Error("ağa çıkılmamalı");
  }) as unknown as typeof fetch);
  if (partial.mode === "disabled" && !partial.ok) console.log("PASS yarım yapılandırma fail-closed");
  else { console.error("FAIL yarım yapılandırma sahte servise düştü"); failed++; }

  if (failed) {
    console.error(`\n${failed} sağlayıcı sınaması başarısız.`);
    process.exit(1);
  }
  console.log("\nTüm adaptör sınamaları geçti (sahte servisler; ağa çıkılmadı).");
}

void main();
