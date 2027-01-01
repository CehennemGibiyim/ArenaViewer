/**
 * Model kayıt defterinin **kurum kopyası** katmanı (a-modelops).
 *
 * Kayıt `org` taşır: `""` platform geneli (her kurum görür), dolu değer o
 * kurumun kopyası — aynı ad+sürümde platform kaydını **gölgeler**.
 * Kurum bağlamından yazım platform satırını değiştirmez; değişiklik
 * `insertRegistryEntry` ile kuruma kopya (fork) olarak yazılır.
 *
 * Eski dağıtımda tablo/dizin çalışma anında hazırlanır (`ADD COLUMN` +
 * biriciklik `(org, name, version)`); DDL yetkisi yoksa sorgular yine
 * denenir, hata istekte görünür.
 */
import { and, eq } from "drizzle-orm";
import { canRunDdl } from "./schemaDdl";

let ready = false;
let dbRef: typeof import("@/db")["db"] | null = null;
let schemaRef: typeof import("@/db/schema") | null = null;
let sqlRef: typeof import("drizzle-orm")["sql"] | null = null;

async function db() {
  if (!dbRef) dbRef = (await import("@/db")).db;
  return dbRef;
}
async function schema() {
  if (!schemaRef) schemaRef = await import("@/db/schema");
  return schemaRef;
}
async function sql() {
  if (!sqlRef) sqlRef = (await import("drizzle-orm")).sql;
  return sqlRef;
}

export type RegistryRow = typeof import("@/db/schema")["aiModelRegistry"]["$inferSelect"];

/** Eski dağıtımı kurum kopyası düzenine yükseltir (sütun + biriciklik). */
export async function ensureModelRegistryOrg(): Promise<void> {
  if (ready) return;
  if (!(await canRunDdl())) {
    ready = true;
    return;
  }
  const s = await sql();
  const d = await db();
  try {
    await d.execute(s.raw(`ALTER TABLE ai_model_registry ADD COLUMN IF NOT EXISTS org text NOT NULL DEFAULT ''`));
    await d.execute(s.raw(`DROP INDEX IF EXISTS ai_model_registry_uq`));
    await d.execute(s.raw(`CREATE UNIQUE INDEX IF NOT EXISTS ai_model_registry_org_uq ON ai_model_registry (org, name, version)`));
  } catch {
    // DDL başarısızsa sorgular yine denenir; hata istekte görünür.
  }
  ready = true;
}

/**
 * (ad, sürüm) için kurumun etkin satırı: önce kendi kopyası, yoksa platform.
 * Dönen satırın `org` alanı çağıranla aynı değilse yazarken **kopyalanmalı**
 * (platform satırı kurum bağlamından değiştirilmez).
 */
export async function resolveRegistryRow(name: string, version: string, org: string): Promise<RegistryRow | null> {
  await ensureModelRegistryOrg();
  const sc = await schema();
  const d = await db();
  const rows = await d
    .select()
    .from(sc.aiModelRegistry)
    .where(and(eq(sc.aiModelRegistry.name, name), eq(sc.aiModelRegistry.version, version)))
    .limit(5);
  const target = org.trim();
  return rows.find((r) => (r.org ?? "") === target) ?? rows.find((r) => (r.org ?? "") === "") ?? null;
}

export interface RegistryInsert {
  org: string;
  name: string;
  version: string;
  modality: string;
  task: string;
  stage: string;
  trafficPercent: number;
  fingerprint: string;
  notes: string;
  createdBy?: number | null;
  updatedBy?: number | null;
}

/** Kayıt defterine (kurum kopyası ya da platform) yeni satır yazar. */
export async function insertRegistryEntry(v: RegistryInsert): Promise<RegistryRow> {
  await ensureModelRegistryOrg();
  const sc = await schema();
  const d = await db();
  const now = new Date();
  const [row] = await d
    .insert(sc.aiModelRegistry)
    .values({
      org: v.org.trim().slice(0, 120),
      name: v.name,
      version: v.version,
      modality: v.modality,
      task: v.task,
      stage: v.stage,
      trafficPercent: v.trafficPercent,
      fingerprint: v.fingerprint,
      notes: v.notes,
      createdBy: v.createdBy ?? null,
      updatedBy: v.updatedBy ?? null,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  return row!;
}
