/**
 * v-perf — bayt bütçeli LRU önbellek + seri bellek muhasebesi testleri.
 *
 * Kapsam:
 *  1) ByteLruCache: LRU sırası, bayt bütçesiyle düşürme, tek dev girdinin korunması,
 *     aynı anahtar üzerine yazmada muhasebe, sayaçlar
 *  2) FrameCache geriye uyumluluğu: adet tavanı davranışı aynen; bayt bütçesi yeni
 *  3) seriesSliceBytes/formatMemoryBytes: tip başına bayt toplamı
 *  4) kaynak sözleşmesi: wadoClient çekirdeği kullanır, DICOM sekmesi belleği gösterir
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { ByteLruCache, arrayBytes, formatMemoryBytes, seriesSliceBytes } from "../src/lib/byteLru";
import { FrameCache, FRAME_CACHE_MAX, FRAME_CACHE_MAX_BYTES } from "../src/lib/wadoClient";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};
const root = path.resolve(__dirname, "..");
const read = (p: string) => readFileSync(path.join(root, p), "utf8");
const bytes = (n: number) => new Uint8Array(n);

// ── 1. ByteLruCache ──
{
  const c = new ByteLruCache<Uint8Array>({ maxBytes: 100, sizeOf: (v) => v.byteLength });
  c.set("a", bytes(60));
  ok(c.size === 1 && c.bytes === 60 && c.has("a"), "yazma + bayt muhasebesi");
  c.set("b", bytes(60));
  ok(c.size === 1 && c.bytes === 60 && !c.has("a") && c.has("b"), "bayt bütçesi aşılınca en eski düşer");
  ok(c.get("b")?.byteLength === 60 && c.get("yok") === undefined, "get isabet/ıskalama");
  const st = c.stats();
  ok(st.sets === 2 && st.evictions === 1 && st.hits === 1 && st.misses === 1, `sayaçlar (${JSON.stringify(st)})`);
}
{
  const c = new ByteLruCache<Uint8Array>({ maxBytes: 1000, maxEntries: 3, sizeOf: (v) => v.byteLength });
  c.set("1", bytes(1)); c.set("2", bytes(1)); c.set("3", bytes(1));
  c.get("1"); // tazele
  c.set("4", bytes(1));
  ok(c.size === 3 && c.has("1") && !c.has("2") && c.has("3") && c.has("4"), "adet tavanında LRU (tazelenen korunur)");
  ok(c.keys().join(",") === "3,1,4", "anahtar sırası eskiden yeniye");
}
{
  const c = new ByteLruCache<Uint8Array>({ maxBytes: 100, sizeOf: (v) => v.byteLength });
  c.set("dev", bytes(250));
  ok(c.size === 1 && c.bytes === 250 && c.has("dev"), "bütçeyi aşan tek girdi korunur (çağıranın verisi kaybolmaz)");
  c.set("kucuk", bytes(10));
  ok(!c.has("dev") && c.has("kucuk") && c.bytes === 10, "sonraki yazmada dev girdi düşer");
  c.set("kucuk", bytes(30));
  ok(c.size === 1 && c.bytes === 30, "üzerine yazma bayt muhasebesini düzeltir");
  ok(c.delete("kucuk") === true && c.bytes === 0 && c.delete("kucuk") === false, "delete muhasebesi");
  c.set("x", bytes(5));
  const evBefore = c.stats().evictions;
  c.clear();
  ok(c.size === 0 && c.bytes === 0 && c.stats().evictions === evBefore, "clear girdileri boşaltır, sayaçlar sürer");
}
{
  const c = new ByteLruCache<string>({ maxBytes: 10, sizeOf: (v) => v.length });
  c.set("a", "12345"); c.set("b", "12345"); c.set("c", "12345");
  ok(c.bytes === 10 && c.size === 2, "boyut fonksiyonu genel değer tipinde çalışır");
}

// ── 2. FrameCache geriye uyumluluğu + bayt bütçesi ──
{
  const k = { studyUid: "1.2.3", seriesUid: "1.2.3.1", sopUid: "1.2.3.1.1" };
  const cache = new FrameCache(3);
  cache.set(k, 1, bytes(1)); cache.set(k, 2, bytes(1));
  cache.get(k, 1);
  cache.set(k, 3, bytes(1)); cache.set(k, 4, bytes(1));
  ok(cache.size === 3 && cache.has(k, 1) && !cache.has(k, 2), "adet tavanı davranışı aynen korunur");
  ok(FRAME_CACHE_MAX === 240 && FRAME_CACHE_MAX_BYTES === 128 * 1024 * 1024, "varsayılan tavanlar (240 kare / 128 MiB)");

  const small = new FrameCache(240, 100);
  small.set(k, 1, bytes(60)); small.set(k, 2, bytes(60)); small.set(k, 3, bytes(60));
  ok(small.size === 1 && small.bytes === 60 && small.has(k, 3), "bayt bütçesi adet tavanından önce devreye girer");
  ok(small.stats().evictions === 2, "FrameCache sayaçları dışa açık");
  small.clear();
  ok(small.size === 0 && small.bytes === 0, "FrameCache clear");
}

// ── 3. bellek muhasebesi ──
{
  ok(arrayBytes(new Int16Array(100)) === 200 && arrayBytes(null) === 0 && arrayBytes(undefined) === 0, "arrayBytes tip/null");
  const total = seriesSliceBytes(
    [new Int16Array(100), new Float32Array(100), null, new Uint16Array(50)],
    [new Uint32Array(100)],
  );
  ok(total === 200 + 400 + 100 + 400, `seri toplamı gri+RGBA (${total})`);
  ok(seriesSliceBytes([]) === 0, "boş seri 0 bayt");
  ok(formatMemoryBytes(512 * 1024) === "512 KB", "KB biçimi");
  ok(formatMemoryBytes(Math.round(1.5 * 1024 * 1024)) === "1.5 MB", "MB biçimi");
  ok(formatMemoryBytes(1024 * 1024 * 1024) === "1 GB", "GB biçimi");
  ok(formatMemoryBytes(0) === "0 KB", "sıfır");
}

// ── 4. kaynak sözleşmesi ──
const wado = read("src/lib/wadoClient.ts");
ok(wado.includes("new ByteLruCache") && wado.includes("FRAME_CACHE_MAX_BYTES"), "wadoClient bayt bütçeli çekirdeği kullanır");
const panel = read("src/components/RightPanel.tsx");
ok(panel.includes("seriesSliceBytes(series.slices") && panel.includes("Kesit belleği"), "DICOM sekmesi kesit belleğini gösterir");

if (failed) { console.error(`${failed} bayt-LRU testi başarısız`); process.exit(1); }
console.log("Bayt bütçeli LRU testleri geçti.");
