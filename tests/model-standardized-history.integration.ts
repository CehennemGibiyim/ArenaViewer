/**
 * a-modelops — standardizasyonun **değerlendirme geçmişine** gömülmesi:
 * gerçek PostgreSQL + gerçek rotalarla uçtan uca.
 *
 *   DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55432/app_db \
 *   MODEL_STANDARDIZED_HISTORY_INTEGRATION=1 npx tsx tests/model-standardized-history.integration.ts
 *
 * Doğrulananlar:
 *  1. `/api/ai/evaluate` alt grup dökümünü `ai_model_evals.strata` olarak saklar
 *     (eski tabloda sütun yoksa ALTER ile eklenir).
 *  2. `/api/ai/thresholds` sürüm başına son kaydın dökümünü havuzlanmış
 *     ağırlıklarla standardize eder: Simpson tersine çevirmesi uçtan uca
 *     (ham duyarlılık v1>v2, standardize v2>v1) ve özgüllük de aynı desen.
 *  3. Dökümsüz (grup etiketsiz) değerlendirme standardize edilmez; gerekçesiyle
 *     listelenir — sessiz atlama yok, uydurma değer yok.
 *  4. Uç yalnız yöneticide (radyolog 403).
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { NextRequest } from "next/server";

interface EvalCase { score: number; label: 0 | 1; group?: string }

function buildCases(spec: { group?: string; pos: number; tp: number; neg: number; tn: number }[]): EvalCase[] {
  const out: EvalCase[] = [];
  for (const s of spec) {
    const g = s.group ? { group: s.group } : {};
    for (let i = 0; i < s.tp; i++) out.push({ score: 0.9, label: 1, ...g });
    for (let i = 0; i < s.pos - s.tp; i++) out.push({ score: 0.1, label: 1, ...g });
    for (let i = 0; i < s.tn; i++) out.push({ score: 0.1, label: 0, ...g });
    for (let i = 0; i < s.neg - s.tn; i++) out.push({ score: 0.9, label: 0, ...g });
  }
  return out;
}

const approx = (a: number | null | undefined, b: number) =>
  assert.ok(a !== null && a !== undefined && Math.abs(a - b) < 1e-6, `beklenen ~${b}, gelen ${a}`);

async function main() {
  if (process.env.MODEL_STANDARDIZED_HISTORY_INTEGRATION !== "1" || !process.env.DATABASE_URL) {
    console.log("ATLANDI model standardize-geçmiş entegrasyonu: MODEL_STANDARDIZED_HISTORY_INTEGRATION=1 ve DATABASE_URL gerekli");
    return;
  }
  process.env.AUTH_MODE = "hesap";
  process.env.TENANT_ISOLATION = "org";
  process.env.SESSION_SECRET ??= "ci-only-signing-secret-not-for-production";

  const { db, pool } = await import("../src/db");
  const { sql } = await import("drizzle-orm");
  const { users, userMemberships, userSessions, aiModelRegistry, aiModelEvals } = await import("../src/db/schema");
  const { issueSessionCookie, SESSION_COOKIE } = await import("../src/lib/server/session");
  const { createSession } = await import("../src/lib/server/sessionStore");
  const { setActiveOrg } = await import("../src/lib/server/membershipRepo");
  const { ensureModelEvalsTable, loadEvalHistory } = await import("../src/lib/server/modelEvalRepo");
  const { POST: EVALUATE } = await import("../src/app/api/ai/evaluate/route");
  const { GET: THRESHOLDS } = await import("../src/app/api/ai/thresholds/route");

  const tag = randomUUID().slice(0, 8);
  const org = `MSH-${tag}`;
  const model = `msh-model-${tag}`;
  const userIds: number[] = [];
  const sessionIds: string[] = [];

  const mkUser = async (role: "yonetici" | "radyolog", label: string) => {
    const [u] = await db.insert(users).values({
      username: `msh-${label}-${tag}`, passwordHash: "-", fullName: `Test ${label}`, role,
    }).returning({ id: users.id });
    userIds.push(u!.id);
    return u!.id;
  };
  const mkSession = async (uid: number, role: "yonetici" | "radyolog" = "yonetici") => {
    const s = await createSession({ userId: uid, ttlMs: 3_600_000 });
    assert.ok(s, "oturum oluşmalı");
    sessionIds.push(s!.id);
    await db.insert(userMemberships).values({ userId: uid, org, role }).onConflictDoNothing();
    assert.equal(await setActiveOrg(s!.id, org), true, "etkin kurum yazılır");
    return `${SESSION_COOKIE}=${issueSessionCookie(uid, s!.id)}`;
  };
  const req = (url: string, cookie: string, method = "GET", body?: unknown) =>
    new NextRequest(url, {
      method,
      headers: { "Content-Type": "application/json", ...(cookie ? { cookie } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  type StdRow = { version: string; valid: boolean; crude: number | null; standardized: number | null; reason: string | null };
  type StdReport = { weightsHow: string; deltaStandardized: number | null; results: StdRow[] };
  type ThrBody = {
    error?: string;
    standardized?: { sensitivity: StdReport; specificity: StdReport } | null;
    standardizedNote?: string;
  };

  try {
    // Sütun eski şemada varmış gibi davran: önce düşür (tablo yoksa CREATE
    // yolu zaten sütunla kurar), sonra ensureModelEvalsTable ALTER ile eklesin.
    try { await db.execute(sql.raw(`ALTER TABLE ai_model_evals DROP COLUMN IF EXISTS strata`)); } catch { /* tablo yok */ }
    await ensureModelEvalsTable();

    const adminId = await mkUser("yonetici", "yonetici");
    const docId = await mkUser("radyolog", "radyolog");
    const adminCookie = await mkSession(adminId, "yonetici");
    // Radyolog da aynı kuruma üye olsun ki 403 **rol** nedeniyle gelsin (üyelik nedeniyle değil).
    const docCookie = await mkSession(docId, "radyolog");

    await db.insert(aiModelRegistry).values([
      { name: model, version: "1.0", modality: "CT", task: "ct-classification", stage: "aktif", trafficPercent: 100, updatedBy: adminId },
      { name: model, version: "2.0", modality: "CT", task: "ct-classification", stage: "aday", trafficPercent: 0, updatedBy: adminId },
      { name: model, version: "3.0", modality: "CT", task: "ct-classification", stage: "aday", trafficPercent: 0, updatedBy: adminId },
    ]);

    const evaluate = async (version: string, cases: EvalCase[], cookie = adminCookie) => {
      const res = await EVALUATE(req("http://localhost/api/ai/evaluate", cookie, "POST", { name: model, version, cases }));
      const body = await res.json() as { ok?: boolean; history?: string; error?: string };
      return { status: res.status, body };
    };

    // 1) v1 kolay ağırlıklı: duyarlılık kolay .92 / zor .55; özgüllük kolay .90 / zor .70.
    const e1 = await evaluate("1.0", buildCases([
      { group: "kolay", pos: 900, tp: 828, neg: 100, tn: 90 },
      { group: "zor", pos: 100, tp: 55, neg: 900, tn: 630 },
    ]));
    assert.equal(e1.status, 200, `v1 değerlendirmesi 200 (gelen ${e1.status}: ${e1.body.error ?? ""})`);
    assert.equal(e1.body.history, "yazildi");

    // 2) v2 zor ağırlıklı: her tabakada v1'den iyi (duyarlılık .95/.65, özgüllük .92/.75).
    const e2 = await evaluate("2.0", buildCases([
      { group: "kolay", pos: 100, tp: 95, neg: 900, tn: 828 },
      { group: "zor", pos: 900, tp: 585, neg: 100, tn: 75 },
    ]));
    assert.equal(e2.status, 200, `v2 değerlendirmesi 200 (gelen ${e2.status}: ${e2.body.error ?? ""})`);
    assert.equal(e2.body.history, "yazildi");

    // Döküm gerçekten saklanmış mı (yalnız söz değil)?
    const hist = await loadEvalHistory(model, 10);
    assert.ok(hist.ok, "geçmiş okunur");
    if (!hist.ok) return;
    assert.equal(hist.records.length, 2, "iki değerlendirme kaydı var");
    assert.ok(hist.records.every((r) => (r.strata?.length ?? 0) === 2), "her kayıtta 2 tabaka dökümü saklı");
    const v1rec = hist.records.find((r) => r.modelVersion === "1.0")!;
    assert.equal(v1rec.strata!.find((s) => s.key === "kolay")?.positives, 900, "döküm pozitif sayısını taşır");

    // 3) Uç standardize eder: ham duyarlılık v1 (.883) > v2 (.68) ama standardize v2 (.80) > v1 (.735).
    const thr = await THRESHOLDS(req(`http://localhost/api/ai/thresholds?model=${encodeURIComponent(model)}`, adminCookie));
    assert.equal(thr.status, 200, "eşik ucu 200");
    const thrBody = await thr.json() as ThrBody;
    assert.ok(thrBody.standardized, "standardized bloğu var");
    const sens = thrBody.standardized!.sensitivity;
    const byV = (rep: StdReport, v: string) => rep.results.find((r) => r.version === v)!;
    approx(byV(sens, "1.0").crude, 0.883);
    approx(byV(sens, "2.0").crude, 0.68);
    approx(byV(sens, "1.0").standardized, 0.735);
    approx(byV(sens, "2.0").standardized, 0.8);
    approx(sens.deltaStandardized, 0.065);
    approx(byV(thrBody.standardized!.specificity, "1.0").standardized, 0.8);
    approx(byV(thrBody.standardized!.specificity, "2.0").standardized, 0.835);

    // 4) Yetki: radyolog eşik ucunu göremez.
    const docThr = await THRESHOLDS(req(`http://localhost/api/ai/thresholds?model=${encodeURIComponent(model)}`, docCookie));
    assert.equal(docThr.status, 403, "radyolog 403");

    // 5) Dökümsüz sürüm: v3 grup etiketsiz koşulur; liste içinde gerekçesiyle yer alır.
    const e3 = await evaluate("3.0", buildCases([{ pos: 40, tp: 36, neg: 40, tn: 36 }]));
    assert.equal(e3.status, 200, `v3 değerlendirmesi 200 (gelen ${e3.status}: ${e3.body.error ?? ""})`);
    const thr2 = await THRESHOLDS(req(`http://localhost/api/ai/thresholds?model=${encodeURIComponent(model)}`, adminCookie));
    const thr2Body = await thr2.json() as ThrBody;
    const v3sens = thr2Body.standardized!.sensitivity.results.find((r) => r.version === "3.0")!;
    assert.ok(v3sens, "v3 standardizasyon listesinde");
    assert.equal(v3sens.standardized, null, "dökümsüz sürüm standardize EDİLMEZ");
    assert.match(v3sens.reason ?? "", /tabaka/, "gerekçe açıkça yazılır");
    approx(thr2Body.standardized!.sensitivity.results.find((r) => r.version === "2.0")!.standardized, 0.8);

    console.log("model-standardized-history entegrasyonu: PASS (döküm saklama, Simpson standardizasyonu, dökümsüzde dürüst null, yetki)");
  } finally {
    if (userIds.length) {
      await db.delete(aiModelEvals).where(eq(aiModelEvals.modelName, model));
      await db.delete(aiModelRegistry).where(eq(aiModelRegistry.name, model));
      // Denetim append-only'dir; test kayıtları silinmez (üretimdeki değiştirilemezlik).
      await db.delete(userMemberships).where(inArray(userMemberships.userId, userIds));
      await db.delete(userSessions).where(inArray(userSessions.userId, userIds));
      await db.delete(users).where(inArray(users.id, userIds));
    }
    await pool.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
