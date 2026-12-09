/**
 * DR **defteri** (g-backup-dr kalanı) — tatbikat/yedek/duruş sonuçlarının
 * değiştirilemez izini kurumun felaket kurtarma defterine taşır.
 *
 * Neden zincir: DR defteri denetimde "o gün gerçekten tatbikat yapıldı mı?"
 * sorusuna kanıt olarak sunulur. Tek tek satırlar (JSON) sonradan düzenlenebilir;
 * bu yüzden her kayıt **önceki kaydın özetini** taşır (hash chain). Bir satır
 * değişirse sonraki tüm özetler tutmaz ve `verifyLedger` kırılma noktasını verir.
 *
 * Sınır (dürüst): bu bir **kurum DR defteri değildir** — kurumun kendi defterine
 * (kâğıt/e-imzalı sistem) aktarılması gerekir; buradaki zincir yalnız uygulama
 * içi bütünlüğü kanıtlar. Harici zaman damgası/noter yoktur.
 */

export const DR_LEDGER_FORMAT = "atikviewer-dr-defteri/v1";
/** Defterde tutulan en fazla kayıt (eski kayıtlar düşer; zincir kırpılma noktasından doğrulanır). */
export const MAX_LEDGER_ENTRIES = 500;

export type LedgerKind = "drill" | "backup" | "posture";

export interface LedgerEntry {
  /** 1'den başlayan sıra; her eklemede +1. */
  seq: number;
  at: string;
  /** İşlemi yapan kullanıcı (denetim zincirindeki ad). */
  by: string;
  kind: LedgerKind;
  summary: string;
  /** Kaynağın (tatbikat raporu/manifest/duruş yanıtı) özeti — tekrar tespiti için. */
  reportHash: string;
  /** Önceki kaydın `hash`'i; defterin ilk kaydında boş dize. */
  prevHash: string;
  /** Bu kaydın özeti (zincir halkası). */
  hash: string;
}

export interface DrLedger {
  format: typeof DR_LEDGER_FORMAT;
  entries: LedgerEntry[];
}

export function emptyLedger(): DrLedger {
  return { format: DR_LEDGER_FORMAT, entries: [] };
}

/** Hash girdisi: sabit alan sırası + ayırıcı (JSON anahtar sırasına bağlı değil). */
function hashPayload(e: Omit<LedgerEntry, "hash">): string {
  return [DR_LEDGER_FORMAT, e.seq, e.at, e.by, e.kind, e.summary, e.reportHash, e.prevHash].join("\n");
}

export function ledgerEntryHash(e: Omit<LedgerEntry, "hash">, sha256: (s: string) => string): string {
  return sha256(hashPayload(e));
}

export interface AppendResult {
  ledger: DrLedger;
  entry: LedgerEntry | null;
  added: boolean;
  /** added=false ise nedeni (sessiz atlama yok). */
  reason?: string;
}

/**
 * Deftere kayıt ekler. Aynı `kind + reportHash` zaten varsa **eklemez** ve
 * nedenini söyler (idempotent: aynı tatbikat iki kez işlenmez).
 */
export function appendLedgerEntry(
  ledger: DrLedger,
  input: { at: string; by: string; kind: LedgerKind; summary: string; reportHash: string },
  opts: { sha256: (s: string) => string; maxEntries?: number },
): AppendResult {
  const max = opts.maxEntries ?? MAX_LEDGER_ENTRIES;
  const entries = [...ledger.entries];
  const dup = entries.find((e) => e.kind === input.kind && e.reportHash === input.reportHash);
  if (dup) return { ledger, entry: null, added: false, reason: `Aynı kayıt defterde (sıra ${dup.seq}).` };
  if (!input.by.trim()) return { ledger, entry: null, added: false, reason: "İşleyen kullanıcı boş." };
  if (!/^[a-f0-9]{64}$/i.test(input.reportHash)) {
    return { ledger, entry: null, added: false, reason: "Kaynak özeti geçersiz (64 hex bekleniyor)." };
  }
  const seq = entries.length ? entries[entries.length - 1].seq + 1 : 1;
  const base: Omit<LedgerEntry, "hash"> = {
    seq,
    at: input.at,
    by: input.by.slice(0, 120),
    kind: input.kind,
    summary: input.summary.slice(0, 400),
    reportHash: input.reportHash.toLowerCase(),
    prevHash: entries.length ? entries[entries.length - 1].hash : "",
  };
  const entry: LedgerEntry = { ...base, hash: ledgerEntryHash(base, opts.sha256) };
  entries.push(entry);
  // Kırpma: en eski kayıtlar düşer; kalan ilk kaydın prevHash'i kırpılma noktasını taşır.
  while (entries.length > max) entries.shift();
  return { ledger: { format: DR_LEDGER_FORMAT, entries }, entry, added: true };
}

export interface LedgerVerify {
  ok: boolean;
  entries: number;
  /** Zincirin koptuğu sıra (varsa). */
  brokenAt: number | null;
  /** Defter kırpılmış mı (ilk kayıt prevHash'i boş değil) — kırpılma hatası değil, bilgi. */
  truncated: boolean;
  reason: string;
}

/** Her kaydı yeniden hesaplayıp zinciri doğrular. */
export function verifyLedger(ledger: DrLedger, sha256: (s: string) => string): LedgerVerify {
  const base = { entries: ledger.entries.length, brokenAt: null as number | null, truncated: false, reason: "" };
  if (ledger.format !== DR_LEDGER_FORMAT) {
    return { ...base, ok: false, reason: `Defter biçimi tanınmıyor: ${String(ledger.format)}` };
  }
  // Kırpılmış defterde ilk kaydın prevHash'i düşen kaydı gösterir; bu, zincirin
  // başlangıcı kabul edilir (kırpılma bir hata değil, bilgi olarak raporlanır).
  let prev = ledger.entries[0]?.prevHash ?? "";
  for (const e of ledger.entries) {
    const { hash, ...rest } = e;
    if (ledgerEntryHash(rest, sha256) !== hash) {
      return { ...base, ok: false, brokenAt: e.seq, reason: `Sıra ${e.seq}: kayıt özeti tutmuyor (satır değiştirilmiş).` };
    }
    if (e.prevHash !== prev) {
      return { ...base, ok: false, brokenAt: e.seq, reason: `Sıra ${e.seq}: önceki kayıt özeti uyuşmuyor (zincir kopuk).` };
    }
    prev = hash;
  }
  return {
    ok: true,
    entries: ledger.entries.length,
    brokenAt: null,
    truncated: ledger.entries.length > 0 && ledger.entries[0].prevHash !== "",
    reason: ledger.entries.length ? "Zincir bütün." : "Defter boş.",
  };
}

/** Defteri JSON'dan okur (bozuk kayıt sessizce atılmaz). */
export function parseLedger(raw: string): DrLedger {
  const text = (raw ?? "").trim();
  if (!text) return emptyLedger();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("DR defteri geçerli JSON değil");
  }
  const l = parsed as Partial<DrLedger>;
  if (!l || l.format !== DR_LEDGER_FORMAT || !Array.isArray(l.entries)) throw new Error("DR defteri biçimi tanınmıyor");
  const entries: LedgerEntry[] = l.entries.map((e) => {
    if (!e || typeof e.seq !== "number" || typeof e.hash !== "string" || !/^[a-f0-9]{64}$/i.test(e.hash)) {
      throw new Error("DR defteri kaydı geçersiz");
    }
    return {
      seq: e.seq,
      at: String(e.at ?? ""),
      by: String(e.by ?? ""),
      kind: (e.kind === "backup" || e.kind === "posture" ? e.kind : "drill") as LedgerKind,
      summary: String(e.summary ?? ""),
      reportHash: String(e.reportHash ?? ""),
      prevHash: String(e.prevHash ?? ""),
      hash: e.hash.toLowerCase(),
    };
  });
  return { format: DR_LEDGER_FORMAT, entries };
}

const csvCell = (v: string) => `"${String(v).replace(/"/g, '""')}"`;

/** Kurum defterine eklemek/Excel'de açmak için CSV (UTF-8, ayırıcı `;`). */
export function ledgerToCsv(ledger: DrLedger): string {
  const head = ["sira", "zaman", "isleyen", "tur", "ozet", "kaynak_ozeti", "onceki_ozet", "kayit_ozeti"];
  const rows = ledger.entries.map((e) => [String(e.seq), e.at, e.by, e.kind, e.summary, e.reportHash, e.prevHash, e.hash].map(csvCell).join(";"));
  return [head.join(";"), ...rows].join("\r\n") + "\r\n";
}

/** Makine okunur dışa aktarım (satır başına bir kayıt). */
export function ledgerToJsonl(ledger: DrLedger): string {
  return ledger.entries.map((e) => JSON.stringify(e)).join("\n") + (ledger.entries.length ? "\n" : "");
}
