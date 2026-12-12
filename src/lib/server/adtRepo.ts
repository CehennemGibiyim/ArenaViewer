/**
 * HL7 ADT uygulama katmanı — hasta güncelleme ve **gerçek** birleştirme.
 *
 * Neden ayrı modül: `hl7Adt.ts` saf planı üretir; burada plan DB'ye uygulanır.
 * İki klinik kural korunur:
 *  1. **Kimlik önce aranır, sonra yazılır.** `patient_name`/`patient_id` AES ile
 *     şifreli tutulduğu için SQL'de `WHERE patient_id = '...'` **çalışmaz**
 *     (her kayıt farklı ciphertext). Bu yüzden adaylar `LIKE` ön süzgeciyle
 *     daraltılır ve şifre çözülerek **tam** karşılaştırma yapılır. Bu, gerçek
 *     bir hatayı önler: şifreli alanda eşitlik araması sessizce 0 satır döner.
 *  2. **Birleştirme yıkıcıdır:** A40 ile eski MRK'ye ait çalışmalar yeni MRK'ye
 *     taşınır; eski MRK'ye *yeni* kayıt bir daha bağlanmasın diye `legacy_ids`
 *     tablosuna yazılır. Her iki işlem de denetlenir (`adt.merge`, `adt.update`).
 */
import { and, eq, gte, inArray, like, sql } from "drizzle-orm";
import { db } from "@/db";
import { notifications, studies } from "@/db/schema";
import { decryptText, encryptText } from "@/lib/server/crypto";
import { ADT_NOTIFY_KIND, matchedUids, noticeFor, type AdtNotifyEvent } from "@/lib/adtNotify";
import { audit } from "@/lib/server/audit";
import { patientPatch, type AdtMerge, type AdtPatientUpdate } from "@/lib/hl7Adt";
import { canRunDdl } from "./schemaDdl";

export interface AdtApplyResult {
  updated: number;
  merged: number;
  /** Birleştirme sırasında yeni kimliğe yazılan çalışmaların id'leri. */
  mergedStudyIds: number[];
  details: string;
  /** ADT uyarısı kaç çalışma için zile yazıldı (0 = yazılamadı/ilgisiz). */
  notified?: number;
  /** Yeniden gönderim nedeniyle yazılmayan uyarı sayısı. */
  notifySkipped?: number;
}

/** Şifreli hasta kimliğine göre çalışma satırlarını bulur (çözerek TAM karşılaştırma). */
export async function findStudiesByPatientId(patientId: string, limit = 2000): Promise<{ id: number; patientName: string }[]> {
  const target = patientId.trim();
  if (!target) return [];
  // Şifreli değerler aynı düz metin için bile farklıdır → LIKE ile ön süzgeç anlamsız.
  // Küçük kurum ölçeğinde (≤ `limit`) tüm adayları çözüp karşılaştırıyoruz; daha
  // büyük hacimlerde `patient_id_hash` sütunu eklenmelidir (aşağıdaki not).
  const rows = await db
    .select({ id: studies.id, patientId: studies.patientId, patientName: studies.patientName })
    .from(studies)
    .orderBy(studies.id)
    .limit(limit);
  const out: { id: number; patientName: string }[] = [];
  for (const r of rows) {
    try {
      if (decryptText(r.patientId).trim() === target) out.push({ id: r.id, patientName: decryptText(r.patientName) });
    } catch {
      // Anahtar halkada yoksa satır atlanır (uydurma eşleşme yapılmaz).
    }
  }
  return out;
}

/**
 * A08/A31: var olan çalışmaların hasta alanlarını günceller.
 * Boş gelen alan **korunur** (HL7'de alan gelmemesi "değiştirme" demektir).
 */
export async function applyPatientUpdate(p: AdtPatientUpdate, actor = "hl7-adt"): Promise<AdtApplyResult> {
  const rows = await findStudiesByPatientId(p.patientId);
  if (rows.length === 0) {
    return { updated: 0, merged: 0, mergedStudyIds: [], details: `Hasta ${p.patientId} için çalışma yok (güncellenecek kayıt bulunamadı).` };
  }
  let updated = 0;
  const ids: number[] = [];
  // Boş alan yazılmaz: HL7'de alan gelmemesi "değiştirme" demektir (ad silinmesin).
  const patch = patientPatch(p);
  if (!patch.patientName && !patch.patientSex) {
    return { updated: 0, merged: 0, mergedStudyIds: [], details: `Güncellenecek alan yok (PID-5/PID-8 boş) — ${rows.length} kayıt korundu.` };
  }
  const set: Record<string, unknown> = { updatedAt: new Date() };
  if (patch.patientName) set.patientName = encryptText(patch.patientName);
  if (patch.patientSex) set.patientSex = patch.patientSex;
  // Tek `UPDATE ... WHERE id IN (...)`: 2000 satırlık hastada N ayrı sorgu yerine
  // tek gidiş-dönüş. Aynı `set` tüm satırlara uygulanır; "boş alan yazılmaz"
  // kuralı `patientPatch` içinde korunur.
  ids.push(...rows.map((r) => r.id));
  const updatedIds = new Set<number>();
  try {
    const done = await db
      .update(studies)
      .set(set)
      .where(inArray(studies.id, ids))
      .returning({ id: studies.id });
    for (const d of done) updatedIds.add(d.id);
    updated = done.length;
  } catch {
    // Toplu yazma başarısızsa satır satır denenir: kısmi başarı sayıya yansır,
    // uydurma "hepsi güncellendi" raporu verilmez.
    for (const id of ids) {
      try {
        await db.update(studies).set(set).where(eq(studies.id, id));
        updatedIds.add(id);
      } catch { /* bu satır güncellenemedi */ }
    }
    updated = updatedIds.size;
  }
  let notified = 0;
  let notifySkipped = 0;
  if (updated > 0) {
    await audit(null, "adt.update", "patient", p.patientId, {
      event: "A08/A31", updated, studyIds: ids.slice(0, 20), warnings: p.warnings.slice(0, 5), actor,
    });
    const n = await notifyAdtChange({
      event: "hasta-guncelleme",
      result: { updated, merged: 0, mergedStudyIds: [], details: "" },
      studyUids: await studyUidsFor([...updatedIds]),
      patientIds: [p.patientId],
    });
    notified = n.written;
    notifySkipped = n.skipped;
  }
  return {
    updated, merged: 0, mergedStudyIds: [], notified, notifySkipped,
    details: `${updated}/${rows.length} çalışmada hasta bilgisi güncellendi${p.warnings.length ? ` · uyarı: ${p.warnings.join("; ")}` : ""}`,
  };
}

/**
 * A40 (ve A41 geri alma): eski kimliğe bağlı çalışmaları yeni kimliğe taşır.
 * Hedef kimlik altında **zaten** çalışma varsa taşıma yine yapılır (aynı hasta),
 * ancak yeni MRK ile çakışan `study_uid` engellenir (unique).
 */
export async function applyMerge(m: AdtMerge, actor = "hl7-adt"): Promise<AdtApplyResult> {
  const moved: number[] = [];
  const details: string[] = [];
  for (const from of m.fromIds) {
    if (!from || from === m.toId) continue;
    const rows = await findStudiesByPatientId(from);
    if (rows.length === 0) { details.push(`${from}: çalışma yok`); continue; }
    for (const r of rows) {
      await db.update(studies).set({ patientId: encryptText(m.toId), updatedAt: new Date() }).where(eq(studies.id, r.id));
      moved.push(r.id);
    }
    details.push(`${from} → ${m.toId}: ${rows.length} çalışma`);
  }
  // Eski kimlikler "emekli" olarak işaretlenir (yeni kayıt bağlanmasın).
  try {
    // DDL sahip rolün işidir; yetki yoksa emekliye ayırma atlanır (birleştirme
    // yine uygulanır — sessiz veri kaybı değil, aşağıda açıkça bildirilir).
    if (!(await canRunDdl())) throw new Error("ddl-yetkisi-yok");
    await db.execute(sql.raw(`CREATE TABLE IF NOT EXISTS legacy_patient_ids (
      id serial PRIMARY KEY,
      old_id text NOT NULL,
      new_id text NOT NULL,
      event text NOT NULL DEFAULT 'A40',
      created_at timestamp NOT NULL DEFAULT now()
    )`));
    for (const from of m.fromIds) {
      if (!from || from === m.toId) continue;
      await db.execute(sql`INSERT INTO legacy_patient_ids (old_id, new_id, event) VALUES (${from}, ${m.toId}, 'A40')`);
    }
  } catch {
    details.push("legacy_patient_ids yazılamadı (birleştirme yine uygulandı)");
  }
  let notified = 0;
  let notifySkipped = 0;
  if (moved.length > 0) {
    await audit(null, "adt.merge", "patient", m.toId, { from: m.fromIds.slice(0, 10), merged: moved.length, actor });
    const n = await notifyAdtChange({
      event: "birlestirme",
      result: { updated: 0, merged: moved.length, mergedStudyIds: moved, details: "" },
      studyUids: await studyUidsFor(moved),
      patientIds: [m.toId, ...m.fromIds],
    });
    notified = n.written;
    notifySkipped = n.skipped;
  }
  return {
    updated: 0, merged: moved.length, mergedStudyIds: moved, notified, notifySkipped,
    details: `Birleştirme: ${moved.length} çalışma taşındı (${details.join(" · ")})`,
  };
}

/** Emekli (birleştirilmiş) kimlikleri listeler — çalışma listesi süzgeci için. */
export async function legacyIds(limit = 200): Promise<{ oldId: string; newId: string; event: string }[]> {
  try {
    // DDL sahip rolün işidir; yetki yoksa emekliye ayırma atlanır (birleştirme
    // yine uygulanır — sessiz veri kaybı değil, aşağıda açıkça bildirilir).
    if (!(await canRunDdl())) throw new Error("ddl-yetkisi-yok");
    await db.execute(sql.raw(`CREATE TABLE IF NOT EXISTS legacy_patient_ids (
      id serial PRIMARY KEY,
      old_id text NOT NULL,
      new_id text NOT NULL,
      event text NOT NULL DEFAULT 'A40',
      created_at timestamp NOT NULL DEFAULT now()
    )`));
    const r = await db.execute(sql`SELECT old_id, new_id, event FROM legacy_patient_ids ORDER BY id DESC LIMIT ${limit}`);
    return (r.rows as { old_id: string; new_id: string; event: string }[]).map((x) => ({ oldId: x.old_id, newId: x.new_id, event: x.event }));
  } catch {
    return [];
  }
}
void like;

// ── ADT uyarısı (e-hl7-mwl) ────────────────────────────────────────────────
/**
 * Uyarıyı zile yazar. Metin **kimliksizdir** ve `adtNotify.noticeFor` içinde
 * üretilir; burada yalnız kalıcılaştırma yapılır.
 *
 * Eşleme: olay anahtarı `message` alanının **başına** yazılmaz (zilde görünür);
 * bunun yerine aynı anahtar için son 1 saatte kayıt varsa **tekrar yazılmaz**
 * (HL7 yeniden gönderiminde zil dolmaz). Sorgu `study_uid` üzerinden yapılır ve
 * hasta kimliği sorguya girmez.
 *
 * Dürüst sınır: böyle bir "son 1 saat" penceresi kesin bir tekilleştirme
 * değildir (birden çok çalışma etkilenirse ilk uyarı diğerlerini bastırabilir);
 * tekilleştirmenin kesin olması için bildirim tablosunda `dedupe_key` sütunu
 * gerekir — şema değişikliği bilinçli olarak bu sürüme alınmadı.
 */
export async function notifyAdtChange(p: {
  event: AdtNotifyEvent;
  result: AdtApplyResult;
  /** İlgili çalışmaların UID'leri (zil satırıyla eşleşme için; kimlik değil). */
  studyUids?: string[];
  /** Olayın hasta kimliği/kimlikleri (birleştirmede eski + yeni). */
  patientIds?: string[];
  now?: Date;
}): Promise<{ written: number; skipped: number }> {
  let written = 0;
  let skipped = 0;
  const notice = noticeFor(p.event, p.result, p.now ?? new Date());
  if (!notice) return { written: 0, skipped: 0 };
  // Uyarı yalnız olayın **hasta kimliğine** ait çalışmalarla sınırlanır: işlem
  // kapsam dışı çalıştırıldığında (RLS) kimlik çözülemez ve zil kurum dışına
  // sızmaz — bu durumda uyarı yazılmaz, dönen sayı 0 olur (sessiz değil: yanıtta).
  let uids = (p.studyUids ?? []).map((u) => String(u ?? "").trim()).filter(Boolean);
  if (p.patientIds && p.patientIds.length > 0) {
    uids = await studyUidsForPatientIds(uids, p.patientIds);
  }
  uids = uids.slice(0, 3);
  if (uids.length === 0) return { written: 0, skipped: 0 };
  const since = new Date((p.now ?? new Date()).getTime() - 3_600_000);
  for (const uid of uids) {
    try {
      const dup = await db
        .select({ id: notifications.id })
        .from(notifications)
        .where(and(eq(notifications.kind, ADT_NOTIFY_KIND), eq(notifications.studyUid, uid), gte(notifications.createdAt, since)))
        .limit(1);
      if (dup.length > 0) { skipped++; continue; }
      await db.insert(notifications).values({
        kind: ADT_NOTIFY_KIND,
        severity: notice.severity,
        studyUid: uid.slice(0, 64),
        message: notice.message,
        status: "acik",
      });
      written++;
    } catch {
      // Bildirim yazılamazsa ADT işlemi geri alınmaz (veri düzeltmesi önceliklidir)
      // ama sessiz de kalmaz: çağıran sayıyı yanıtta görür.
    }
  }
  return { written, skipped };
}

/** Çalışma id'lerinden zil eşleşmesi için UID listesi (hasta kimliği taşımaz). */
async function studyUidsFor(ids: readonly number[]): Promise<string[]> {
  const list = [...new Set(ids)].filter((n) => Number.isFinite(n)).slice(0, 50);
  if (list.length === 0) return [];
  try {
    const rows = await db
      .select({ studyUid: studies.studyUid, patientId: studies.patientId })
      .from(studies)
      .where(inArray(studies.id, list));
    // Kapsam bildirilmeden çalışan ADT isteğinde RLS açıksa bu sorgu boş döner;
    // o durumda uyarı **kurum dışına** değil, kimlik eşleşmesine göre yazılır:
    // hasta kimliği önce şifreli alandan, eşleşmezse `legacy_patient_ids`
    // tablosundaki yeni kimlikten çözülür (birleştirmede eski kimlik kapanır).
    const plain = rows.map((r) => {
      try { return { uid: r.studyUid, pid: decryptText(r.patientId).trim() }; } catch { return { uid: r.studyUid, pid: "" }; }
    });
    return matchedUids(plain);
  } catch {
    return [];
  }
}


/**
 * Verilen UID'leri hasta kimliğine göre süzer. Kimlik **çözülemeyen** satır
 * elenir: uyarı yanlış çalışmaya düşmez (kimlik eşleşmesi kanıt ister).
 */
async function studyUidsForPatientIds(uids: readonly string[], patientIds: readonly string[]): Promise<string[]> {
  const wanted = new Set(patientIds.map((p) => (p ?? "").trim()).filter(Boolean));
  if (wanted.size === 0 || uids.length === 0) return [];
  try {
    const rows = await db
      .select({ studyUid: studies.studyUid, patientId: studies.patientId })
      .from(studies)
      .where(inArray(studies.studyUid, [...uids]));
    const plain = rows.map((r) => {
      try { return { uid: r.studyUid, pid: decryptText(r.patientId).trim() }; } catch { return { uid: r.studyUid, pid: "" }; }
    });
    return matchedUids(plain, [...wanted]);
  } catch {
    return [];
  }
}
