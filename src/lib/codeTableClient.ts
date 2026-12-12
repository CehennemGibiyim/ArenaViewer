/**
 * Tarayıcıda saklanan kurum kod eşleme tablosu (lisanslı RadLex/SNOMED CT dosyası).
 * ExportMenu (indirme akışı) ve Workstation (onayda TID 1500 gönderimi) paylaşır.
 * Dosya kurumdan gelir; yazılım sözlük dağıtmaz, yalnız okur ve doğrular.
 */
import { readPreference } from "./browserPreferences";
import { parseCodeTable, type CodeTable } from "./codeMapping";
import { licenseGate, type LicenseClaim } from "./codeLicense";

export const CODE_MAP_KEY = "codemap:v2";

interface StoredCodeMap { text: string; source: string; claim?: LicenseClaim | null }

/** Tablodaki şemalar (lisans kapısı için). */
export function tableSchemes(table: CodeTable): string[] {
  return [...new Set([...table.entries.values()].map((e) => e.scheme))];
}

/**
 * Kayıtlı tabloyu yükler. **Lisans beyanı yoksa/çelişkiliyse tablo kullanılmaz**
 * (v1 anahtarındaki beyansız kayıtlar da bu yüzden sessizce yüklenmez).
 */
export function loadCodeTable(): { table: CodeTable; text: string; claim: LicenseClaim | null } | null {
  const stored = readPreference(CODE_MAP_KEY) as StoredCodeMap | null | undefined;
  if (!stored || typeof stored.text !== "string" || !stored.text) return null;
  const table = parseCodeTable(stored.text, { source: stored.source || "kurum sözlüğü" });
  if (table.accepted === 0) return null;
  const gate = licenseGate(tableSchemes(table), stored.claim ?? null);
  if (!gate.ok) return null;
  return { table, text: stored.text, claim: stored.claim ?? null };
}

export function saveCodeTable(text: string, source: string, claim: LicenseClaim | null): void {
  // `writePreference` çağıran tarafta; burada yalnız biçim tanımlanır.
  void { text, source, claim };
}

export type { LicenseClaim };
