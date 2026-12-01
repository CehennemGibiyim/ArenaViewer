/**
 * DIMSE C-FIND / C-MOVE köprü süreci — w-pacs.
 *
 * Node içinde DIMSE TCP/PDU yığını yoktur; bu köprü:
 * 1. C-FIND sorgusunu doğrular ve dcm4che `findscu` komutunu üretir,
 *    `findscu` DICOM JSON çıktısını `parseCFindReport` ile normalleştirir,
 * 2. seçilen çalışmalar için C-MOVE işini API `/api/pacs/retrieve` kuyruğuna
 *    yazar (`planCMove` → `destinationAet` + tekil StudyInstanceUID listesi),
 * 3. `movescu` alt işlem sayaçlarını API'ye rapor olarak uygular; tutarsız
 *    sayaç başarı üretmez.
 *
 * Kullanım:
 *   npm run dimse:bridge -- --query query.json
 *   npm run dimse:bridge -- --cfind report.json            # normalleştir + özet
 *   npm run dimse:bridge -- --plan studies.json            # kuyruğa yaz
 *   npm run dimse:bridge -- --report <batchId> report.json # sonucu uygula
 *
 * `--query` biçimi: { "level":"STUDY", "patientId":"123", "dateFrom":"20260101", "dateTo":"20260131", "limit":50 }
 * `--plan` biçimi:  { "destinationAet":"ORTHANC", "studies":[{ "studyUid":"1.2.3" }] }
 * `--report` biçimi:{ "status":0, "completed":3, "failed":0, "warning":0, "remaining":0, "failures":[] }
 *
 * Çıkış kodu: 0 = başarılı, 1 = işlem hatası, 2 = yapılandırma/doğrulama hatası.
 */
import { readFileSync } from "node:fs";
import {
  buildCFindQuery,
  parseCFindReport,
  planCMove,
  type CFindQuery,
  type CMovePlan,
  type CMoveReportInput,
} from "../src/lib/dimse";

const BASE = (process.env.HIS_BASE_URL || "http://127.0.0.1:3000").replace(/\/$/, "");

export interface DimseBridgeTarget {
  host?: string;
  port?: number;
  calledAet?: string;
  findscuPath?: string;
  movescuPath?: string;
}

/**
 * `findscu` komutunu üretir. Sorgu **önce** doğrulanır: geçersiz/boş sorgu
 * komut satırına hiç dönüşmez (PACS'e "her şeyi dök" isteği gitmez).
 */
export function buildFindscuCommand(
  q: CFindQuery,
  target: DimseBridgeTarget = {}
): { ok: true; command: string; keys: Record<string, string> } | { ok: false; error: string } {
  const built = buildCFindQuery(q);
  if (!built.ok) return { ok: false, error: built.error };
  const host = target.host ?? "127.0.0.1";
  const port = target.port ?? 11112;
  if (!/^[A-Za-z0-9.-]+$/.test(host)) return { ok: false, error: `Geçersiz host: ${host}` };
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { ok: false, error: `Geçersiz port: ${port}` };
  const called = target.calledAet ?? "PACS";
  if (!/^[A-Z0-9][A-Z0-9 _-]{0,15}$/.test(called)) return { ok: false, error: `Geçersiz çağrılan AET: ${called}` };
  const scu = target.findscuPath ?? "findscu";
  const args = Object.entries(built.keys)
    .filter(([k]) => k !== "limit")
    .map(([k, v]) => `-m ${k}=${v}`)
    .join(" ");
  const command = `${scu} -c ${called} ${host} ${port} -S ${args} --out-dir . --write --output-format dicom+json`;
  return { ok: true, command, keys: built.keys };
}

/** C-FIND çıktısından taşınacak çalışma listesi + plan (köprü kararı). */
export function planFromCFindReport(
  raw: unknown,
  destinationAet: string,
  opts: { limit?: number } = {}
): { ok: true; plan: CMovePlan; found: number; invalid: string[] } | { ok: false; error: string } {
  const parsed = parseCFindReport(raw);
  if (!parsed.studies.length) {
    return { ok: false, error: `C-FIND raporunda geçerli çalışma yok (${parsed.invalid.length} geçersiz öge).` };
  }
  const plan = planCMove(parsed.studies, destinationAet, opts);
  if (!plan.ok) return { ok: false, error: plan.error };
  return { ok: true, plan: plan.plan, found: parsed.studies.length, invalid: parsed.invalid };
}

/** Köprü raporunun biçimini denetler (sayaçlar negatif/ondalık olamaz). */
export function validateBridgeReport(raw: unknown): { ok: true; report: CMoveReportInput } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object") return { ok: false, error: "rapor nesne değil" };
  const r = raw as Record<string, unknown>;
  for (const k of ["status", "completed", "failed", "warning", "remaining"] as const) {
    if (r[k] === undefined) continue;
    const n = Number(r[k]);
    if (!Number.isInteger(n) || n < 0) return { ok: false, error: `${k} negatif/ondalık olamaz: ${String(r[k])}` };
  }
  if (r.failures !== undefined && !Array.isArray(r.failures)) return { ok: false, error: "failures dizi olmalı" };
  return { ok: true, report: r as CMoveReportInput };
}

/** İşi API kuyruğuna yazar. */
export async function enqueueViaApi(body: unknown): Promise<{ ok: boolean; error?: string; batchId?: string; total?: number; command?: string }> {
  try {
    const r = await fetch(`${BASE}/api/pacs/retrieve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const parsed = (await r.json().catch(() => null)) as { batchId?: string; total?: number; command?: string; error?: string } | null;
    if (!r.ok) return { ok: false, error: parsed?.error ?? `uç ${r.status}` };
    return { ok: true, batchId: parsed?.batchId, total: parsed?.total, command: parsed?.command };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** Köprü raporunu API'ye uygular. */
export async function reportViaApi(batchId: string, report: CMoveReportInput): Promise<{ ok: boolean; error?: string; status?: string; issues?: string[] }> {
  try {
    const r = await fetch(`${BASE}/api/pacs/retrieve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ batchId, report }),
    });
    const parsed = (await r.json().catch(() => null)) as { job?: { status?: string }; issues?: string[]; error?: string } | null;
    if (!r.ok) return { ok: false, error: parsed?.error ?? `uç ${r.status}` };
    return { ok: true, status: parsed?.job?.status, issues: parsed?.issues };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

async function main(): Promise<number> {
  const [, , mode, file, extra] = process.argv;
  if (!mode || !file) {
    console.error("[dimse] --query|--cfind|--plan|--report <dosya> gerekli.");
    return 2;
  }
  try {
    if (mode === "--query") {
      const q = JSON.parse(readFileSync(file, "utf8")) as CFindQuery;
      const built = buildFindscuCommand(q, {
        host: process.env.DIMSE_HOST,
        port: process.env.DIMSE_PORT ? Number(process.env.DIMSE_PORT) : undefined,
        calledAet: process.env.DIMSE_CALLED_AET,
        findscuPath: process.env.FINDSCU_PATH,
      });
      if (!built.ok) {
        console.error(`[dimse] sorgu geçersiz: ${built.error}`);
        return 2;
      }
      console.log(`[dimse] ${built.command}`);
      return 0;
    }
    if (mode === "--cfind") {
      const raw = JSON.parse(readFileSync(file, "utf8")) as unknown;
      const parsed = parseCFindReport(raw);
      console.log(
        `[dimse] ${parsed.studies.length} çalışma · ${parsed.invalid.length} geçersiz · ${parsed.duplicates} yinelenen`
      );
      for (const s of parsed.studies.slice(0, 20)) {
        console.log(`  ${s.studyUid}  ${s.studyDate || "-"}  ${s.modalities.join("/") || "-"}  ${s.instances ?? "?"} örnek`);
      }
      for (const i of parsed.invalid.slice(0, 10)) console.log(`  ! ${i}`);
      return parsed.studies.length ? 0 : 1;
    }
    if (mode === "--plan") {
      const m = JSON.parse(readFileSync(file, "utf8")) as { destinationAet: string; studies: { studyUid: string }[] };
      const plan = planCMove(m.studies ?? [], m.destinationAet);
      if (!plan.ok) {
        console.error(`[dimse] plan geçersized: ${plan.error}`);
        return 2;
      }
      const res = await enqueueViaApi({
        destinationAet: plan.plan.destinationAet,
        query: { level: "STUDY", studyUid: plan.plan.studyUids[0] },
        studies: plan.plan.studyUids.map((u) => ({ studyUid: u })),
      });
      if (!res.ok) {
        console.error(`[dimse] kuyruğa yazılamadı: ${res.error}`);
        return 1;
      }
      console.log(`[dimse] batch ${res.batchId} · ${res.total ?? plan.plan.studyUids.length} çalışma`);
      console.log(`[dimse] ${res.command ?? plan.plan.command}`);
      if (plan.plan.skipped.length) console.log(`[dimse] atlanan: ${plan.plan.skipped.length}`);
      return 0;
    }
    if (mode === "--report") {
      const batchId = extra;
      if (!batchId) {
        console.error("[dimse] --report için <batchId> gerekli.");
        return 2;
      }
      const parsed = validateBridgeReport(JSON.parse(readFileSync(file, "utf8")) as unknown);
      if (!parsed.ok) {
        console.error(`[dimse] rapor geçersiz: ${parsed.error}`);
        return 2;
      }
      const res = await reportViaApi(batchId, parsed.report);
      if (!res.ok) {
        console.error(`[dimse] rapor uygulanamadı: ${res.error}`);
        return 1;
      }
      console.log(`[dimse] durum: ${res.status ?? "?"}`);
      for (const i of res.issues ?? []) console.log(`  ! ${i}`);
      return 0;
    }
    console.error(`[dimse] bilinmeyen mod: ${mode}`);
    return 2;
  } catch (e) {
    console.error(`[dimse] hata: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

if (process.argv[1] && /dimse-bridge/.test(process.argv[1])) {
  void main().then((c) => process.exit(c));
}
