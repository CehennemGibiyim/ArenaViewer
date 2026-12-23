/**
 * Hasta numarası taşıyan tablolar — KVKK onayı ve HL7 birleştirmesi hepsini kapsamalı.
 *
 * `src/lib/server/patientRecords.ts` bu tabloların tek listesidir. Yeni bir tabloya
 * hasta numarası eklenip listeye yazılmazsa numara KVKK onayından sonra açıkta
 * kalır; bu test şemadaki sütunları listeyle karşılaştırarak bunu yakalar.
 * Gerçek veritabanındaki davranış: `tests/patient-records.integration.ts`.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(p, "utf8");
const schema = read("src/db/schema.ts");
const records = read("src/lib/server/patientRecords.ts");

/** Tablo → hasta numarası sütunları. Numara başka adla da durabilir (`patient_key`, `alias`, `old_id`). */
const NUMBER_COLUMN = /"(patient_id|patient_key|alias|canonical|old_id|new_id)"/;
const tables = [...schema.matchAll(/pgTable\(\s*"([a-z_]+)"/g)].map((m, i, all) => ({
  name: m[1]!,
  body: schema.slice(m.index, all[i + 1]?.index ?? schema.length),
}));
const carrying = tables.filter((t) => NUMBER_COLUMN.test(t.body)).map((t) => t.name).sort();

/** Listede olmayanlar ve nedeni. */
const OUTSIDE: Record<string, string> = {
  studies: "çalışmanın kendisi: erasureRepo ve adtRepo doğrudan günceller",
  erasure_requests: "başvurunun kendi kanıtı; hangi numara için karar verildiği kalmalı",
};
const listed = /const RECORD_TABLES = \[([^\]]+)\]/.exec(records)![1]!.match(/[a-z_]+/g)!;

assert.deepEqual(carrying, [...listed, ...Object.keys(OUTSIDE)].sort(),
  "şemada hasta numarası taşıyan tablolar değişti: `RECORD_TABLES` ve iki akış (anonimleştirme, birleştirme) güncellenmeli");
for (const t of listed) assert.ok(records.split(`plan.present.has("${t}")`).length > 1, `${t} anonimleştirme/birleştirme akışında kullanılmıyor`);
assert.match(schema, /audit_logs/, "denetim kaydı şemada");
console.log(`PASS hasta kayıtları: şemadaki ${carrying.length} tablonun ${listed.length} tanesi ortak listede, ${Object.keys(OUTSIDE).length} tanesi gerekçeli dışarıda`);
