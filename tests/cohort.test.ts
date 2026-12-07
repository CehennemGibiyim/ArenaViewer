import {
  COHORT_MAX_ROWS, EMPTY_COHORT, cohortSummary, csvCell, manifestCsv, normalizeCohortDefinition,
  normalizeCohortName, toManifestRow, type CohortDefinition,
} from "../src/lib/cohort";

let passed = 0;
function eq(name: string, got: unknown, want: unknown) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g !== w) throw new Error(`${name}: got ${g}, want ${w}`);
  passed++;
}
function ok(name: string, cond: boolean) { if (!cond) throw new Error(name); passed++; }

const norm = (raw: unknown) => normalizeCohortDefinition(raw);
function def(patch: Partial<CohortDefinition> = {}): CohortDefinition {
  return { ...EMPTY_COHORT, ...patch, modalities: patch.modalities ?? [] };
}

// ── ad ─────────────────────────────────────────────────────────────────────
eq("ad kırpılır", normalizeCohortName("  Toraks BT  "), { ok: true, name: "Toraks BT" });
eq("boş ad", normalizeCohortName("  ").ok, false);
eq("uzun ad", normalizeCohortName("x".repeat(81)).ok, false);
ok("80 karakter kabul", normalizeCohortName("x".repeat(80)).ok);
eq("kontrol karakteri temizlenir", normalizeCohortName("a\u0000b").ok && (normalizeCohortName("a\u0000b") as { name: string }).name, "a b");

// ── tanım doğrulama ────────────────────────────────────────────────────────
eq("boş tanım", norm({}), { ok: true, definition: EMPTY_COHORT });
eq("tanım nesne değil", norm(null).ok, false);
eq("modalite dizisi", norm({ modalities: "CT" }).ok, false);
eq("modalite normalize", norm({ modalities: [" ct ", "MR", "CT"] }), {
  ok: true, definition: def({ modalities: ["CT", "MR"] }),
});
eq("bilinmeyen modalite", norm({ modalities: ["ZZ"] }).ok, false);
eq("bölge kırpılır", norm({ bodyPart: "  Toraks  " }), { ok: true, definition: def({ bodyPart: "Toraks" }) });
eq("uzun bölge", norm({ bodyPart: "x".repeat(41) }).ok, false);
eq("geçersiz tarih", norm({ from: "2026-02-30" }).ok, false);
eq("yanlış biçim", norm({ to: "01.01.2026" }).ok, false);
eq("ters aralık", norm({ from: "2026-02-01", to: "2026-01-01" }).ok, false);
eq("aynı gün", norm({ from: "2026-01-01", to: "2026-01-01" }).ok, true);
eq("durum", norm({ workStatus: "onayli" }).ok, true);
eq("bilinmeyen durum", norm({ workStatus: "arsiv" }).ok, false);
eq("triyaj sınırı", norm({ triageMin: 0.75 }), { ok: true, definition: def({ triageMin: 0.75 }) });
eq("triyaj 2 haneye yuvarlanır", norm({ triageMin: 0.756 }).ok && (norm({ triageMin: 0.756 }) as { definition: CohortDefinition }).definition.triageMin, 0.76);
eq("triyaj aralık dışı", norm({ triageMin: 1.2 }).ok, false);
eq("triyaj NaN", norm({ triageMin: "abc" }).ok, false);
eq("rapor durumu", norm({ reportStatus: "yok" }).ok, true);
eq("bilinmeyen rapor durumu", norm({ reportStatus: "iptal" }).ok, false);
eq("kesit tam sayı", norm({ minSlices: 20 }).ok, true);
eq("kesit ondalık", norm({ minSlices: 2.5 }).ok, false);
eq("kesit negatif", norm({ minSlices: -1 }).ok, false);
eq("bilinmeyen alan yok sayılır", norm({ gizli: "x" }), { ok: true, definition: EMPTY_COHORT });
eq("durum kodu", norm({ workStatus: "bekliyor" }), { ok: true, definition: def({ workStatus: "bekliyor" }) });

// ── özet ───────────────────────────────────────────────────────────────────
eq("boş özet", cohortSummary(EMPTY_COHORT), "tüm çalışmalar");
const full = def({ modalities: ["CT", "MR"], bodyPart: "Toraks", from: "2026-01-01", to: "2026-06-30", workStatus: "onayli", triageMin: 0.5, reportStatus: "yok", minSlices: 30 });
eq("tam özet", cohortSummary(full),
  "CT/MR · bölge: Toraks · 2026-01-01 → 2026-06-30 · durum: onayli · triyaj ≥ 0.50 · rapor: yok · kesit ≥ 30");

// ── CSV ────────────────────────────────────────────────────────────────────
eq("düz hücre", csvCell("CT"), "CT");
eq("virgüllü hücre", csvCell("a,b"), '"a,b"');
eq("tırnaklı hücre", csvCell('a"b'), '"a""b"');
eq("satır sonu", csvCell("a\nb"), '"a\nb"');
eq("formül =", csvCell("=1+1"), "'=1+1");
eq("formül +", csvCell("+SUM(A1)"), "'+SUM(A1)");
eq("formül -", csvCell("-2+3"), "'-2+3");
eq("formül @", csvCell("@cmd"), "'@cmd");
eq("formül ve virgül", csvCell('=HYPERLINK("x")'), '"\'=HYPERLINK(""x"")"');
eq("sekme", csvCell("\tab"), "'\tab");
eq("sayı", csvCell(42), "42");
eq("null", csvCell(null), "");
const csv = manifestCsv([
  toManifestRow({ studyUid: "1.2.3", modality: "CT", bodyPart: "=Toraks", studyDate: "2026-01-05", sliceCount: 120, workStatus: "onayli", triageScore: 0.876, reportStatus: "onaylandi" }),
]);
ok("başlık var", csv.startsWith("study_uid,modality,body_part,study_date,slice_count,work_status,triage_score,report_status\r\n"));
ok("formül kaçışı", csv.includes("'=Toraks"));
ok("triyaj yuvarlama", csv.includes(",0.88,"));
ok("UID satırı", csv.includes("1.2.3,CT"));
ok("manifest hasta alanı taşımaz", !/patient|hasta|name/i.test(csv));
eq("üst sınır", COHORT_MAX_ROWS, 5000);

console.log(`cohort: ${passed} assert OK`);
