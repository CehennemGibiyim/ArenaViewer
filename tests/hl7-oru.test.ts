/**
 * e-hl7-mwl çıkış yolu: ORU^R01 kurucusu + MLLP gönderici + uç sözleşmesi.
 * Mesaj, gelen ORU'yu okuyan `resultFromHl7` ile round-trip edilir.
 */
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import path from "node:path";
import { buildAck, parseHl7 } from "../src/lib/hl7";
import { buildOruR01, ORU_TEXT_CHUNK } from "../src/lib/hl7Oru";
import { resultFromHl7 } from "../src/lib/resultPull";
import { sendHl7Mllp } from "../src/lib/server/hl7Send";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};

const base = {
  patientId: "P-12345",
  patientName: "Ayşe Yılmaz",
  accessionNumber: "ACC-2026-001",
  modality: "CT",
  bodyPart: "Göğüs",
  description: "Toraks BT",
  findings: "Sağ üst lobda 12 mm nodül izlenmiştir.",
  impression: "Nodülün takibi önerilir.",
};

// ── zorunlu alanlar: uydurma yok, açık hata ──
ok("error" in buildOruR01({ ...base, patientId: "  " }), "hasta numarası yoksa mesaj kurulmaz");
ok("error" in buildOruR01({ ...base, accessionNumber: "" }), "erişim numarası yoksa mesaj kurulmaz");
ok("error" in buildOruR01({ ...base, findings: "", impression: "" }), "metin ve ölçüm yoksa mesaj kurulmaz");
ok("error" in buildOruR01({ ...base, status: "X" }), "bilinmeyen sonuç durumu reddedilir");
ok("error" in buildOruR01({ ...base, controlId: "kötü id!" }), "geçersiz denetim kimliği reddedilir");

// ── temel mesaj + okuyucu round-trip ──
const built = buildOruR01(base);
ok(!("error" in built), "geçerli girdi mesaj kurar");
if (!("error" in built)) {
  ok(built.message.startsWith("MSH|^~\\&|"), "MSH ayraçlarıyla başlar");
  ok(built.message.includes("|ORU^R01|"), "MSH-9 ORU^R01");
  ok(built.message.includes(`|${built.controlId}|`), "MSH-10 denetim kimliği taşır");
  ok(built.obxCount === 2, "iki OBX (bulgu + sonuç)");
  const parsed = parseHl7(built.message);
  ok(!!parsed && parsed.type === "ORU^R01", "kendi ayrıştırıcımız okur");
  const round = parsed ? resultFromHl7(parsed) : null;
  ok(round?.patientId === "P-12345", "round-trip: hasta numarası");
  ok(round?.accessionNumber === "ACC-2026-001", "round-trip: erişim numarası");
  ok(round?.text === base.findings, "round-trip: bulgu metni (ilk OBX)");
  ok(round?.modality === "CT", "round-trip: modalite");
  const obr = parsed?.segments.find((s) => s.name === "OBR");
  ok(obr?.fields[25] === "F", "OBR-25 varsayılanı F (kesin)");
  const pid = parsed?.segments.find((s) => s.name === "PID");
  ok(pid?.fields[3] === "P-12345", "PID-3 hasta numarası");
  ok(pid?.fields[5] === "Yılmaz^Ayşe", "PID-5 XPN: soyad^ad");
}

// ── kaçış: ayraçlar ve satır sonları veriyi bozmaz ──
{
  const tricky = "Sol akciğerde | ayracı ^ ters eğik \\ ve & işareti.\nİkinci satır: kalsifikasyon yok.";
  const b = buildOruR01({ ...base, findings: tricky, impression: "" });
  ok(!("error" in b), "kaçış gereken metin kabul edilir");
  if (!("error" in b)) {
    const parsed = parseHl7(b.message);
    const round = parsed ? resultFromHl7(parsed) : null;
    ok(round?.text === tricky, "round-trip: kaçışlar çözülür, metin birebir");
  }
}

// ── isteğe bağlı alanlar: geçersizse atlanır (uydurulmaz) ──
{
  const b = buildOruR01({ ...base, sex: "x", birthDate: "yakınlarda", reportAt: "2026-01-27T14:30:00" });
  ok(!("error" in b), "geçersiz isteğe bağlı alan mesajı bozmaz");
  if (!("error" in b)) {
    const parsed = parseHl7(b.message);
    const pid = parsed?.segments.find((s) => s.name === "PID");
    ok((pid?.fields[8] ?? "") === "", "geçersiz cinsiyet PID-8'e yazılmaz");
    ok((pid?.fields[7] ?? "") === "", "çözülemeyen doğum tarihi PID-7'ye yazılmaz");
    const obr = parsed?.segments.find((s) => s.name === "OBR");
    ok(obr?.fields[7] === "20260127143000", "OBR-7 ISO zamandan DTM'e çevrilir");
  }
  const b2 = buildOruR01({ ...base, sex: "f", birthDate: "1980-05-17" });
  if (!("error" in b2)) {
    const pid = parseHl7(b2.message)?.segments.find((s) => s.name === "PID");
    ok(pid?.fields[8] === "F", "cinsiyet büyük harfe normalize edilir");
    ok(pid?.fields[7] === "19800517", "doğum tarihi YYYYMMDD olur");
  }
}

// ── ölçümler NM olarak ──
{
  const b = buildOruR01({ ...base, measurements: [{ label: "NodulCap", value: 12.5, unit: "mm" }] });
  ok(!("error" in b) && b.obxCount === 3, "ölçüm OBX'i eklenir");
  if (!("error" in b)) {
    const obx = parseHl7(b.message)?.segments.filter((s) => s.name === "OBX") ?? [];
    const nm = obx[2];
    ok(nm?.fields[2] === "NM", "ölçüm OBX-2 NM");
    ok(nm?.fields[5] === "12.5" && nm?.fields[6] === "mm", "ölçüm değeri + birimi OBX-5/6");
  }
}

// ── uzun metin kırpılmaz, bölünür ──
{
  const long = `${"a".repeat(1500)} ${"b".repeat(1500)}`;
  const b = buildOruR01({ ...base, findings: long, impression: "" });
  ok(!("error" in b), "uzun bulgu kabul edilir");
  if (!("error" in b)) {
    const obx = parseHl7(b.message)?.segments.filter((s) => s.name === "OBX") ?? [];
    ok(obx.length >= 2, "uzun metin birden çok OBX olur");
    ok(obx.every((s) => (s.fields[5] ?? "").length <= ORU_TEXT_CHUNK), "hiçbir parça sınır üstünde değil");
    const joined = obx.map((s) => s.fields[5] ?? "").join("");
    ok(joined.length >= long.length - 3 && joined.startsWith("aaa") && joined.endsWith("bbb"), "içerik kaybolsuz birleşir (sınırdaki tek boşluk hariç)");
  }
}

// ── MLLP gönderici: yerel sunucuyla gerçek soket turu ──
async function senderTests() {
  let captured = "";
  const server: Server = createServer((socket) => {
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      captured += chunk;
      if (!captured.includes("\x1c")) return;
      const parsed = parseHl7(captured);
      socket.write(parsed ? buildAck(parsed, "AA", "kabul") : "\x0bMSH|x\x1c\r");
      socket.end();
    });
  });
  await new Promise<void>((res) => server.listen(0, "127.0.0.1", res));
  const port = (server.address() as { port: number }).port;
  try {
    const b = buildOruR01(base);
    if ("error" in b) throw new Error("kurulum hatası");
    const ack = await sendHl7Mllp("127.0.0.1", port, b.message, { timeoutMs: 3000 });
    ok(ack.ackCode === "AA", "gönderici AA ACK'ini okur");
    ok(ack.controlId === b.controlId, "ACK denetim kimliği yankılanır");
    ok(captured.startsWith("\x0b") && captured.includes("\x1c\r"), "MLLP çerçevesi VT..FS+CR");
    ok(captured.includes("ORU^R01") && captured.includes("P-12345"), "gönderim çerçevesi doğru gidiyor");
  } finally {
    server.close();
  }

  // Zaman aşımı: cevap vermeyen uca hata (sessizce başarılı sayılmaz)
  const silent: Server = createServer((socket) => { socket.resume(); });
  await new Promise<void>((res) => silent.listen(0, "127.0.0.1", res));
  const sport = (silent.address() as { port: number }).port;
  try {
    let err = "";
    try { await sendHl7Mllp("127.0.0.1", sport, "MSH|^~\\&|x", { timeoutMs: 300 }); }
    catch (e) { err = e instanceof Error ? e.message : String(e); }
    ok(err.includes("zaman aşımı"), "cevapsız uçta zaman aşımı hatası yükselir");
  } finally {
    silent.close();
  }
}

// ── uç + kayıt sözleşmesi ──
const root = path.resolve(__dirname, "..");
const route = readFileSync(path.join(root, "src/app/api/his/oru/route.ts"), "utf8");
ok(route.includes("x-api-key") && route.includes("HIS_API_KEY"), "uç makine anahtarıyla korunur");
ok(route.includes("enterMachineScope()"), "uç kurum kapsamı kurar (tenant-scope kuralı)");
ok(route.includes("HL7_OUTBOUND_HOST"), "gönderim ev sahibi ortamdan okunur");
ok(route.includes("sent: false") && route.includes("gönderilmedi"), "ev sahibi yoksa gönderim uydurulmaz");
ok(route.includes("his.oru_send") && route.includes("his.oru_built"), "her iki yol da denetime yazılır");
ok(!/audit\([^)]*patientName/.test(route), "denetim kaydına hasta adı yazılmaz");
const rbac = readFileSync(path.join(root, "src/lib/rbac.ts"), "utf8");
const access = readFileSync(path.join(root, "src/lib/server/access.ts"), "utf8");
ok(rbac.includes('"/api/his/oru"'), "uç RBAC makine listesine kayıtlı");
ok(access.includes('"/api/his/oru"'), "uç makine uçları listesine kayıtlı");
const env = readFileSync(path.join(root, ".env.example"), "utf8");
ok(env.includes("HL7_OUTBOUND_HOST=") && env.includes("HL7_OUTBOUND_PORT="), "yeni ortam değişkenleri belgeli");

senderTests().then(() => {
  if (failed) { console.error(`${failed} HL7 ORU testi başarısız`); process.exit(1); }
  console.log("Tüm HL7 ORU (çıkış) testleri geçti.");
}).catch((e) => { console.error(e); process.exit(1); });
