import assert from "node:assert/strict";
import {
  COHORT_INTERVAL_BOUNDS, COHORT_SCHEDULE_PREFIX, buildCohortExportText,
  cohortScheduleKey, isDue, nextDueAt, parseCohortSchedule, validateScheduleInput,
} from "../src/lib/cohortSchedule";
import { MANIFEST_HEADER } from "../src/lib/cohort";
const HEADER_LINE = MANIFEST_HEADER.join(",");


async function main() {
let n = 0;
const T = (name: string, ok: boolean) => { n++; assert.ok(ok, name); };
const HOUR = 3_600_000;

// anahtar biçimi
T("key", cohortScheduleKey(7) === `${COHORT_SCHEDULE_PREFIX}7`);

// validate: geçerli girişler
{
  const v = validateScheduleInput({ enabled: true, format: "json", intervalHours: 48 });
  T("validate ok", v.ok && v.value.enabled === true && v.value.format === "json" && v.value.intervalHours === 48);
  const lo = validateScheduleInput({ enabled: false, format: "csv", intervalHours: COHORT_INTERVAL_BOUNDS.min });
  T("validate min", lo.ok && lo.value.intervalHours === COHORT_INTERVAL_BOUNDS.min);
  const hi = validateScheduleInput({ enabled: true, format: "csv", intervalHours: COHORT_INTERVAL_BOUNDS.max });
  T("validate max", hi.ok && hi.value.intervalHours === COHORT_INTERVAL_BOUNDS.max);
  const strN = validateScheduleInput({ intervalHours: "24" });
  T("validate string num rejected", !strN.ok);
  const def = validateScheduleInput({});
  T("validate defaults", def.ok && def.value.enabled === false && def.value.format === "csv" && def.value.intervalHours === 24);
}
// validate: reddedilenler (kırpma yok, dürüst red)
{
  const bads: Array<[string, unknown]> = [
    ["0", { intervalHours: 0 }],
    ["negative", { intervalHours: -1 }],
    ["float", { intervalHours: 1.5 }],
    ["over max", { intervalHours: COHORT_INTERVAL_BOUNDS.max + 1 }],
    ["nan", { intervalHours: NaN }],
    ["bool hours", { intervalHours: true }],
    ["bad format", { format: "xml" }],
    ["enabled string", { enabled: "yes" }],
    ["null input", null],
    ["array input", [1, 2]],
    ["string input", "sched"],
  ];
  for (const [label, input] of bads) {
    const v = validateScheduleInput(input);
    T(`validate rejects ${label}`, !v.ok);
  }
}

// parse: fail-closed (bozuk → null)
{
  const good = JSON.stringify({ enabled: true, format: "json", intervalHours: 12, lastRunAt: "2026-01-01T00:00:00.000Z", lastStatus: "basarili", lastError: null });
  const p = parseCohortSchedule(good);
  T("parse good", p?.enabled === true && p.format === "json" && p.intervalHours === 12 && p.lastStatus === "basarili");
  T("parse empty", parseCohortSchedule("") === null);
  T("parse garbage", parseCohortSchedule("not json") === null);
  T("parse bad interval", parseCohortSchedule(JSON.stringify({ enabled: true, format: "csv", intervalHours: 0 })) === null);
  T("parse bad format", parseCohortSchedule(JSON.stringify({ enabled: true, format: "xml", intervalHours: 24 })) === null);
  T("parse bad lastRunAt", parseCohortSchedule(JSON.stringify({ enabled: true, format: "csv", intervalHours: 24, lastRunAt: "bir-gun" })) === null);
  T("parse bad status", parseCohortSchedule(JSON.stringify({ enabled: true, format: "csv", intervalHours: 24, lastStatus: "fine" })) === null);
  T("parse lastError type", parseCohortSchedule(JSON.stringify({ enabled: true, format: "csv", intervalHours: 24, lastStatus: "hata", lastError: 42 })) === null);
  T("parse absent fields default", (() => {
    const q = parseCohortSchedule(JSON.stringify({ enabled: true, format: "csv", intervalHours: 24 }));
    return q?.lastRunAt === null && q?.lastStatus === null && q?.lastError === null;
  })());
}

// vade: devre dışı asla; hiç koşmamış/hasarı koşu vade geldi; aralık geçince vade
{
  const t0 = Date.parse("2026-01-01T00:00:00.000Z");
  const never = { enabled: true, format: "csv" as const, intervalHours: 24, lastRunAt: null, lastStatus: null, lastError: null };
  T("due never-run", isDue(never, t0) === true);
  T("nextDue never-run null", nextDueAt(never) === null);
  const disabled = { ...never, enabled: false };
  T("not due disabled", isDue(disabled, t0 + 100 * HOUR) === false);
  T("nextDue disabled null", nextDueAt(disabled) === null);
  const ran = { ...never, lastRunAt: new Date(t0).toISOString(), lastStatus: "basarili" as const };
  T("not due before interval", isDue(ran, t0 + 23 * HOUR) === false);
  T("due at interval", isDue(ran, t0 + 24 * HOUR) === true);
  T("nextDue ran", nextDueAt(ran) === new Date(t0 + 24 * HOUR).toISOString());
  const broken = { ...never, lastRunAt: new Date(t0).toISOString(), lastStatus: "hata" as const, lastError: "depoda" };
  T("due after error always", isDue(broken, t0 + HOUR) === true);
  T("nextDue broken null (hemen)", nextDueAt(broken) === null);
}

// metin üretimi: aynı manifest biçimi (CSV BOM + başlık + CRLF; JSON meta)
{
  const meta = { cohortId: 9, name: "test", count: 2, truncated: false };
  const row = {
    studyUid: "1.2.3", modality: "CT", bodyPart: "THORAX", studyDate: "2026-01-02",
    seriesCount: 3, instanceCount: 42, sliceCount: 120, workStatus: "onayli", triageScore: 0.5, reportStatus: "onaylandi",
  };
  const batches = (async function* () { yield [row, row]; })();
  const csv = await buildCohortExportText(batches, "csv", meta);
  T("csv BOM", csv.charCodeAt(0) === 0xfeff);
  T("csv header", csv.includes(`${MANIFEST_HEADER}\r\n`));
  T("csv rows crlf", csv.split("\r\n").length >= 3 && csv.includes("1.2.3,CT,THORAX,2026-01-02,120,onayli,0.5,onaylandi\r\n"));

  const batches2 = (async function* () { yield [row]; yield [row]; })();
  const json = await buildCohortExportText(batches2, "json", meta);
  const parsed = JSON.parse(json) as { cohort: { id: number; name: string }; count: number; truncated: boolean; rows: unknown[] };
  T("json shape", parsed.cohort.id === 9 && parsed.cohort.name === "test" && parsed.count === 2 && parsed.truncated === false && parsed.rows.length === 2);
  T("json no patient fields", !json.includes("patientName") && !json.includes("bob"));
}

  console.log(`cohortSchedule OK (${n} assertions)`);
}

main().catch((e) => { console.error(e); process.exit(1); });
