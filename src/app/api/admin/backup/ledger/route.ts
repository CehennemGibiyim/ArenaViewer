import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { audit } from "@/lib/server/audit";
import { authorize } from "@/lib/server/auth";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { getSetting, setSetting } from "@/lib/server/settings";
import { appendLedgerEntry, ledgerToCsv, ledgerToJsonl, parseLedger, verifyLedger, type LedgerKind } from "@/lib/drLedger";

export const dynamic = "force-dynamic";

const SETTING_KEY = "dr.ledger";
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

async function readLedger() {
  const raw = await getSetting(SETTING_KEY, "");
  return parseLedger(raw);
}

/**
 * DR **defteri** (g-backup-dr kalanı) — yalnız yönetici.
 *
 * GET                 → defter kayıtları + zincir doğrulaması (JSON).
 * GET `?format=csv`   → kurum DR defterine eklenebilir CSV indirir.
 * GET `?format=jsonl` → makine okunur satır kayıtları.
 * POST { note? }      → son tatbikat/doğrulama kaydını deftere **işler** (hash
 *                       zinciriyle); aynı kayıt ikinci kez işlenmez (idempotent).
 *
 * Sınır: zincir uygulama içi bütünlüğü kanıtlar; kurumun kendi (kâğıt/e-imzalı)
 * DR defterine aktarım ve dış zaman damgası kurumun sorumluluğundadır.
 */
export async function GET(req: NextRequest) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;
  enterTenantScope({ mode: "tum" });

  let ledger;
  try {
    ledger = await readLedger();
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Defter okunamadı" }, { status: 500 });
  }
  const verify = verifyLedger(ledger, sha256);
  const format = (req.nextUrl.searchParams.get("format") ?? "").toLowerCase();

  if (format === "csv" || format === "jsonl") {
    const body = format === "csv" ? ledgerToCsv(ledger) : ledgerToJsonl(ledger);
    const name = `DR-defteri-${new Date().toISOString().slice(0, 10)}.${format}`;
    return new NextResponse(body, {
      headers: {
        "Content-Type": format === "csv" ? "text/csv; charset=utf-8" : "application/x-ndjson; charset=utf-8",
        "Content-Disposition": `attachment; filename="${name}"`,
        "Cache-Control": "no-store",
        "X-Ledger-Ok": verify.ok ? "1" : "0",
        "X-Ledger-Entries": String(verify.entries),
      },
    });
  }

  return NextResponse.json({ verify, entries: ledger.entries, at: new Date().toISOString() });
}

export async function POST(req: NextRequest) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;
  enterTenantScope({ mode: "tum" });

  const body = (await req.json().catch(() => ({}))) as { note?: string; kind?: string };
  const lastRaw = (await getSetting("drill.last", "")).trim();
  if (!lastRaw) {
    return NextResponse.json({ error: "Deftere işlenecek tatbikat yok — önce tatbikatı koşun." }, { status: 409 });
  }
  let record: { semanticsVersion?: number; at?: string; ok?: boolean; summary?: string; checked?: number; restoreTrial?: { ran?: boolean; ok?: boolean } | null } = {};
  try {
    record = JSON.parse(lastRaw) as typeof record;
  } catch {
    return NextResponse.json({ error: "Son tatbikat kaydı okunamadı (bozuk ayar)." }, { status: 500 });
  }

  if (!record || typeof record !== "object" || Array.isArray(record) || record.semanticsVersion !== 2) {
    return NextResponse.json({ error: "Eski tatbikat kaydı güvenilir değil; deftere işlemeden önce yeni denetim çalıştırın." }, { status: 409 });
  }

  let ledger;
  try {
    ledger = await readLedger();
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Defter okunamadı" }, { status: 500 });
  }

  const kind: LedgerKind = body.kind === "posture" || body.kind === "backup" ? body.kind : "drill";
  const summary = [
    record.summary ?? "tatbikat",
    `ok=${record.ok ? "evet" : "hayır"}`,
    `denetlenen=${record.checked ?? 0}`,
    record.restoreTrial?.ran ? `geri yükleme provası=${record.restoreTrial.ok ? "başarılı" : "BAŞARISIZ"}` : "prova yok",
    body.note ? `not: ${String(body.note).slice(0, 160)}` : "",
  ].filter(Boolean).join(" · ");

  const out = appendLedgerEntry(ledger, {
    at: new Date().toISOString(),
    by: a.user.username || a.user.fullName || `#${a.user.id}`,
    kind,
    summary,
    // Kaynak özeti: tatbikat kaydının kendisi (alan sırası sabitlenerek).
    reportHash: sha256(JSON.stringify({
      at: record.at ?? "", ok: record.ok === true, summary: record.summary ?? "", checked: record.checked ?? 0,
    })),
  }, { sha256 });

  if (!out.added) {
    return NextResponse.json({ added: false, reason: out.reason, verify: verifyLedger(ledger, sha256), entries: ledger.entries.length });
  }

  await setSetting(SETTING_KEY, JSON.stringify(out.ledger));
  await audit(a.user, "backup.ledger", "storage", "", {
    seq: out.entry?.seq ?? 0,
    kind,
    hash: out.entry?.hash.slice(0, 16) ?? "",
  });

  const verify = verifyLedger(out.ledger, sha256);
  return NextResponse.json({ added: true, entry: out.entry, verify, entries: out.ledger.entries.length });
}
