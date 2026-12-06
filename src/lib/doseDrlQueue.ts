/**
 * DRL onay kuyruğu — saf hesap.
 *
 * Neden ayrı bir kuyruk: «onay zorunlu» modunda kaydedilen DRL canlıya
 * yazılmaz. Bekleyen sürüm kimsenin dikkatini çekmezse kurumun kalite eşiği
 * **sessizce** eski değerde kalır ve kimse fark etmez. Kuyruk, bekleyen
 * sürümleri **yaşıyla** görünür yapar ve «ben mi onaylayacağım, ikinci kişi mi
 * gerekli» sorusunu sunucuda yanıtlar (`canApproveDrl`).
 *
 * Dürüstlük sınırı: kuyruk bir *hatırlatma* yüzeyidir — bildirim göndermez
 * (e-posta/webhook yok), süre dolunca kendiliğinden kimseyi atamaz. Onay
 * iki kişi kuralına bağlıdır; tek kişilik kurulumda satır «ikinci kişi gerekli»
 * olarak kalır.
 */
import { canApproveDrl, type DrlApprovalMode, type DrlHistoryRow } from "./doseDrl";

/** Bu günden eski bekleyenler «gecikmiş» sayılır (pano amber gösterir). */
export const DRL_QUEUE_STALE_DAYS = 3;
/** Kuyrukta listelenen satır üst sınırı (sayaçlar tam sayıyı verir). */
export const DRL_QUEUE_ITEM_LIMIT = 20;

export interface DrlQueueItem {
  id: number;
  savedByName: string;
  savedAt: string;
  /** Tamamlanmış gün (0 = bugün). */
  ageDays: number;
  ageHours: number;
  stale: boolean;
  changeCount: number;
  /** Bu kullanıcı onaylayabilir mi (kendi kaydı değil + bekliyor). */
  canApprove: boolean;
  /** Kaydı bu kullanıcı yaptıysa true — onay için ikinci kişi gerekir. */
  bySelf: boolean;
  /** Onaylanamıyorsa nedeni (kendi kaydı / kullanıcı kimliği yok). */
  blockedReason?: string;
}

export interface DrlQueueSummary {
  /** Onay bekleyen tüm sürümler (liste kırpılsa da sayaç tam). */
  pending: number;
  /** Bu kullanıcının onaylayabilecekleri. */
  mine: number;
  /** İkinci kişi bekleyenler (kendi kaydımız ya da kimlik okunamadı). */
  others: number;
  /** `DRL_QUEUE_STALE_DAYS` günü aşan bekleyenler. */
  stale: number;
  /** En eski bekleyenin yaşı (gün); bekleyen yoksa 0. */
  oldestDays: number;
  oldestAt: string | null;
  /** En eskiden yeniye sıralı, `DRL_QUEUE_ITEM_LIMIT` ile kırpılmış. */
  items: DrlQueueItem[];
  /** Kurumun onay politikası (kuyruğun neden var olduğunu açıklar). */
  mode?: DrlApprovalMode;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Bekleyen sürümlerden kuyruk özeti üretir.
 *
 * - Yalnız `bekliyor` satırlar girer; onaylı/reddedilmiş sürüm kuyrukta kalmaz.
 * - Gelecek tarihli (saat kayması) satır **negatif yaşa** düşmez, 0 olur.
 * - Tarihi okunamayan satır atlanmaz ama yaşı 0 sayılır (`savedAt` alanı
 *   bozuk metin olarak görünür) — «sessizce yok say» yerine görünür kalsın.
 */
export function buildDrlQueue(
  rows: DrlHistoryRow[],
  opts: { actorId: number; now?: Date | string | number; mode?: DrlApprovalMode }
): DrlQueueSummary {
  const nowMsRaw = opts.now === undefined ? Date.now() : typeof opts.now === "string" ? Date.parse(opts.now) : opts.now instanceof Date ? opts.now.getTime() : Number(opts.now);
  const nowMs = Number.isFinite(nowMsRaw) ? nowMsRaw : Date.now();
  const pendingRows = rows.filter((r) => r.status === "bekliyor");

  const items: DrlQueueItem[] = pendingRows.map((r) => {
    const t = Date.parse(r.savedAt);
    const ageMs = Number.isFinite(t) ? Math.max(0, nowMs - t) : 0;
    const ageDays = Math.floor(ageMs / DAY_MS);
    const check = canApproveDrl(opts.actorId, r);
    const bySelf = !!r.savedById && r.savedById === opts.actorId;
    return {
      id: r.id,
      savedByName: r.savedByName,
      savedAt: r.savedAt,
      ageDays,
      ageHours: Math.floor(ageMs / 3_600_000),
      stale: ageDays >= DRL_QUEUE_STALE_DAYS,
      changeCount: r.changeCount,
      canApprove: check.ok,
      bySelf,
      ...(check.ok ? {} : { blockedReason: check.error }),
    };
  });

  items.sort((a, b) => {
    const ta = Date.parse(a.savedAt);
    const tb = Date.parse(b.savedAt);
    return (Number.isFinite(ta) ? ta : 0) - (Number.isFinite(tb) ? tb : 0) || a.id - b.id;
  });

  const mine = items.filter((i) => i.canApprove).length;
  const oldest = items[0];
  return {
    pending: items.length,
    mine,
    others: items.length - mine,
    stale: items.filter((i) => i.stale).length,
    oldestDays: oldest?.ageDays ?? 0,
    oldestAt: oldest?.savedAt ?? null,
    items: items.slice(0, DRL_QUEUE_ITEM_LIMIT),
    ...(opts.mode ? { mode: opts.mode } : {}),
  };
}

/**
 * Kuyruk için tek satırlık dürüst özet (panel/zil metni).
 *
 * Bekleyen yoksa `null` — «0 bekliyor» gürültüsü üretilmez.
 */
export function drlQueueNote(q: DrlQueueSummary): string | null {
  if (q.pending === 0) return null;
  const parcalar = [`${q.pending} DRL sürümü onay bekliyor`];
  if (q.mine > 0) parcalar.push(`${q.mine} tanesini siz onaylayabilirsiniz`);
  else parcalar.push("onay için ikinci kişi gerekli");
  if (q.stale > 0) parcalar.push(`en eskisi ${q.oldestDays} gündür bekliyor`);
  return `${parcalar.join(" · ")}.`;
}
