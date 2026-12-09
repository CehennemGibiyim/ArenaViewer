/**
 * Denetim zinciri doğrulaması — **parçalı** sunucu koşucusu (w-audit).
 *
 * `verifyChain()` tüm tabloyu tek seferde belleğe alır; üretimde milyonlarca
 * satırda bu pahalıdır. Bu koşucu `id` imleciyle pencere pencere ilerler,
 * her pencerenin ilk satırını önceki pencerenin son özetine **çapalar** —
 * yani parçalama zincir kanıtını zayıflatmaz. Durum `settings` tablosunda
 * (`audit.verify.last`) tutulur; panel "son doğrulama"yı gösterir.
 */
import { asc, desc, gt, lte } from "drizzle-orm";
import { db } from "@/db";
import { auditLogs } from "@/db/schema";
import { getSetting, setSetting } from "@/lib/server/settings";
import { GENESIS, verifyChainRows } from "@/lib/auditVerify";

export interface ChunkVerifyResult {
  ok: boolean;
  /** Tüm zincir tarandı mı? (false → devam eden tarama; `nextFromId` ile sürer) */
  done: boolean;
  checked: number;
  chunks: number;
  firstId: number | null;
  lastId: number | null;
  lastHash: string;
  brokenAtId: number | null;
  reason: string;
  nextFromId: number | null;
}

export interface LastVerifyState {
  at: string;
  ok: boolean;
  checked: number;
  firstId: number | null;
  lastId: number | null;
  lastHash: string;
  brokenAtId: number | null;
  reason: string;
  chunks: number;
  done: boolean;
}

const LAST_KEY = "audit.verify.last";

/** `fromId`'e kadar (dahil) son doğrulanmış satırın özeti — devam eden taramanın çapası. */
async function anchorBefore(fromId: number): Promise<string> {
  const [before] = await db.select({ hash: auditLogs.hash }).from(auditLogs).where(lte(auditLogs.id, fromId)).orderBy(desc(auditLogs.id)).limit(1);
  return before?.hash ?? GENESIS;
}

export async function verifyChainChunked(opts: { fromId?: number | null; batch?: number; maxChunks?: number } = {}): Promise<ChunkVerifyResult> {
  const batch = Math.min(Math.max(Math.trunc(opts.batch ?? 5000), 1), 20000);
  const maxChunks = Math.min(Math.max(Math.trunc(opts.maxChunks ?? 20), 1), 200);
  const fromId = typeof opts.fromId === "number" && opts.fromId > 0 ? Math.trunc(opts.fromId) : null;

  let cursor: number | null = fromId;
  let expectedPrev: string | null = fromId === null ? GENESIS : await anchorBefore(fromId);
  let checked = 0;
  let chunks = 0;
  let firstId: number | null = null;
  let lastId: number | null = null;
  let lastHash = expectedPrev;
  let done = false;

  while (chunks < maxChunks) {
    const rows = cursor === null
      ? await db.select().from(auditLogs).orderBy(asc(auditLogs.id)).limit(batch)
      : await db.select().from(auditLogs).where(gt(auditLogs.id, cursor)).orderBy(asc(auditLogs.id)).limit(batch);

    if (rows.length === 0) {
      done = true;
      break;
    }

    const res = verifyChainRows(
      rows.map((r) => ({
        id: r.id,
        ts: r.ts,
        userId: r.userId,
        username: r.username,
        action: r.action,
        entityType: r.entityType,
        entityId: r.entityId,
        details: r.details,
        prevHash: r.prevHash,
        hash: r.hash,
      })),
      { expectedPrev },
    );

    checked += res.checked;
    chunks++;
    if (rows[0].id !== undefined && firstId === null) firstId = rows[0].id;
    lastId = rows[rows.length - 1].id;
    cursor = lastId;

    if (!res.ok) {
      const failed: ChunkVerifyResult = {
        ok: false, done: true, checked, chunks, firstId, lastId, lastHash,
        brokenAtId: res.brokenAt, reason: res.reason, nextFromId: null,
      };
      await remember(failed);
      return failed;
    }

    expectedPrev = res.lastHash;
    lastHash = res.lastHash;
    if (rows.length < batch) {
      done = true;
      break;
    }
  }

  const result: ChunkVerifyResult = {
    ok: true, done, checked, chunks, firstId, lastId, lastHash,
    brokenAtId: null, reason: checked ? "Taranan pencere bütün." : "Doğrulanacak satır yok.",
    nextFromId: done ? null : cursor,
  };
  await remember(result);
  return result;
}

async function remember(r: ChunkVerifyResult): Promise<void> {
  const state: LastVerifyState = {
    at: new Date().toISOString(),
    ok: r.ok,
    checked: r.checked,
    firstId: r.firstId,
    lastId: r.lastId,
    lastHash: r.lastHash,
    brokenAtId: r.brokenAtId,
    reason: r.reason,
    chunks: r.chunks,
    done: r.done,
  };
  try {
    await setSetting(LAST_KEY, JSON.stringify(state));
  } catch {
    // Doğrulama sonucu, ayar yazımı başarısız diye kaybolmaz (yanıtta döner).
  }
}

export async function lastVerifyState(): Promise<LastVerifyState | null> {
  try {
    const raw = await getSetting(LAST_KEY);
    return raw ? (JSON.parse(raw) as LastVerifyState) : null;
  } catch {
    return null;
  }
}
