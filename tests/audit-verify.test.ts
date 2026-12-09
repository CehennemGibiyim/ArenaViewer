/**
 * Denetim zinciri bağımsız doğrulama çekirdeği testleri (w-audit).
 * Kapsam: özet formülü sabit vektör, kurcalama, silme, sıra atlaması, parça
 * çapası, JSONL dışa aktarım, imzalı kanıt raporu.
 */
import assert from "node:assert/strict";
import {
  GENESIS,
  auditRowHash,
  buildVerifyReport,
  parseExportJsonl,
  signVerifyReport,
  verifyChainRows,
  verifyExportJsonl,
  verifyVerifyReport,
  type AuditRowLike,
} from "../src/lib/auditVerify";

function chain(): AuditRowLike[] {
  const base = [
    { id: 1, ts: "2026-01-01T10:00:00.000Z", userId: 7, username: "dr.ayse", action: "study.view", entityType: "study", entityId: "12", details: '{"a":1}' },
    { id: 2, ts: "2026-01-01T10:01:00.000Z", userId: 7, username: "dr.ayse", action: "report.sign", entityType: "report", entityId: "9", details: '{"role":"radiologist"}' },
    { id: 3, ts: "2026-01-01T10:02:00.000Z", userId: null, username: "system", action: "job.run", entityType: "job", entityId: "3", details: "{}" },
    { id: 4, ts: "2026-01-01T10:03:00.000Z", userId: 8, username: "admin", action: "user.update", entityType: "user", entityId: "8", details: '{"field":"role"}' },
  ];
  let prev = GENESIS;
  return base.map((b) => {
    const hash = auditRowHash(prev, b.ts, b.userId, b.username, b.action, b.entityType, b.entityId, b.details);
    const row = { ...b, prevHash: prev, hash };
    prev = hash;
    return row;
  });
}

function main() {
  // 1) Özet formülü: bağımsız hesapla üretilmiş sabit vektör (formül değişirse kırılır).
  assert.equal(
    auditRowHash(GENESIS, "2026-01-02T03:04:05.000Z", 7, "dr.ayse", "audit.export", "audit", "0", '{"format":"json"}'),
    "6748a4bb25675d7384d6dc3ce53d81419e89ac73ec829df37f426c50e8351aba",
    "özet formülü DB yazımıyla aynı kalmalı",
  );
  assert.equal(
    auditRowHash(GENESIS, new Date("2026-01-02T03:04:05.000Z"), 7, "dr.ayse", "audit.export", "audit", "0", '{"format":"json"}'),
    auditRowHash(GENESIS, "2026-01-02T03:04:05.000Z", 7, "dr.ayse", "audit.export", "audit", "0", '{"format":"json"}'),
    "Date ve ISO girdi aynı özeti üretmeli",
  );

  // 2) Sağlam zincir.
  const rows = chain();
  const ok = verifyChainRows(rows);
  assert.equal(ok.ok, true);
  assert.equal(ok.checked, 4);
  assert.equal(ok.firstId, 1);
  assert.equal(ok.lastId, 4);
  assert.equal(ok.lastHash, rows[3].hash);

  // 3) İçerik kurcalaması.
  const tampered = rows.map((r) => ({ ...r }));
  tampered[2].details = '{"injected":true}';
  const t = verifyChainRows(tampered);
  assert.equal(t.ok, false);
  assert.equal(t.brokenAt, 3);
  assert.match(t.reason, /değiştirilmiş/);

  // 4) Satır silme → prevHash kopukluğu.
  const deleted = rows.filter((r) => r.id !== 2);
  const d = verifyChainRows(deleted);
  assert.equal(d.ok, false);
  assert.equal(d.brokenAt, 3);
  assert.match(d.reason, /silinmiş/);

  // 5) Araya ekleme (id/hash uydurma) → ilk pencerede çapa ya da zincir kırılır.
  const injected = [...rows];
  injected.splice(2, 0, {
    id: 99, ts: "2026-01-01T10:01:30.000Z", userId: 1, username: "x", action: "fake", entityType: "x", entityId: "0",
    details: "{}", prevHash: rows[1].hash, hash: auditRowHash(rows[1].hash, "2026-01-01T10:01:30.000Z", 1, "x", "fake", "x", "0", "{}"),
  });
  const inj = verifyChainRows(injected);
  assert.equal(inj.ok, false, "araya eklenen satır sıra/bağ ile yakalanmalı");

  // 6) Sıra bozuk (id azalan).
  const swapped = [rows[1], rows[0], rows[2], rows[3]].map((r, i) => ({ ...r, id: i + 1 }));
  const sw = verifyChainRows(swapped);
  assert.equal(sw.ok, false, "yeniden numaralanmış satırlar sıra/özet ile yakalanmalı");

  // 7) Parçalı doğrulama: pencere çapası doğruysa bütün, yanlışsa kırık.
  const firstHalf = verifyChainRows(rows.slice(0, 2));
  assert.equal(firstHalf.ok, true);
  const secondHalf = verifyChainRows(rows.slice(2), { expectedPrev: firstHalf.lastHash });
  assert.equal(secondHalf.ok, true);
  assert.equal(secondHalf.checked, 2);
  const wrongAnchor = verifyChainRows(rows.slice(2), { expectedPrev: GENESIS });
  assert.equal(wrongAnchor.ok, false);
  assert.match(wrongAnchor.reason, /çapa/);

  // 8) Boş zincir geçerli; çapa verilmişse "ilk satır" kontrolü atlanır.
  const empty = verifyChainRows([]);
  assert.equal(empty.ok, true);
  assert.equal(empty.checked, 0);
  assert.equal(empty.lastHash, GENESIS);

  // 9) JSONL dışa aktarımı (id alanı yok → konum tabanlı kırılma raporu).
  const exportText = rows
    .map((r) => JSON.stringify({ ts: r.ts, userId: r.userId, username: r.username, action: r.action, entityType: r.entityType, entityId: r.entityId, details: r.details, hash: r.hash, prevHash: r.prevHash }))
    .join("\n") + "\n";
  const parsed = parseExportJsonl(exportText);
  assert.equal(parsed.length, 4);
  const fileOk = verifyExportJsonl(exportText);
  assert.equal(fileOk.ok, true);
  assert.equal(fileOk.checked, 4);
  assert.equal(fileOk.brokenAt, null);

  const lines = exportText.trim().split("\n");
  const dropped = lines.filter((_, i) => i !== 1).join("\n") + "\n";
  const dropRes = verifyExportJsonl(dropped);
  assert.equal(dropRes.ok, false);
  assert.equal(dropRes.brokenAt, 2, "eksik satır ikinci satırda yakalanmalı");

  const edited = [...lines];
  edited[2] = edited[2].replace('"system"', '"attacker"');
  assert.equal(verifyExportJsonl(edited.join("\n") + "\n").ok, false, "düzenlenmiş satır yakalanmalı");

  assert.equal(verifyExportJsonl("").ok, true);
  assert.throws(() => parseExportJsonl('{"ts":"2026"}\n'), /özeti geçersiz/);
  assert.throws(() => parseExportJsonl("{bozuk\n"), /JSON değil/);

  // 10) İmzalı kanıt raporu.
  const report = buildVerifyReport({
    at: "2026-02-01T00:00:00.000Z", source: "db", ok: true, checked: 4, firstId: 1, lastId: 4,
    lastHash: rows[3].hash, brokenAt: null, reason: "Zincir bütün.", chunks: 1,
  });
  const key = "test-arsiv-anahtari";
  const sig = signVerifyReport(report, key);
  assert.ok(sig && /^[a-f0-9]{64}$/.test(sig));
  assert.equal(verifyVerifyReport(report, sig, key).ok, true);
  assert.equal(verifyVerifyReport({ ...report, checked: 3 }, sig, key).ok, false, "rapor alanı değişirse imza tutmamalı");
  assert.equal(verifyVerifyReport(report, sig, "baska-anahtar").ok, false, "yanlış anahtar imzayı doğrulamamalı");
  assert.equal(verifyVerifyReport(report, sig, null).ok, false, "anahtar yoksa 'doğrulandı' denmez");
  assert.equal(signVerifyReport(report, null), null, "anahtarsız rapor imzasız olmalı");
  assert.equal(verifyVerifyReport(report, "zzz", key).ok, false, "biçimsiz imza reddedilmeli");

  console.log("audit-verify testleri: 33+ doğrulama GEÇTİ");
}

main();
