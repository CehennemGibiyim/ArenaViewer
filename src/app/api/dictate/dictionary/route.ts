import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { loadDictionary, saveDictionary } from "@/lib/server/dictateDictRepo";
import { dictionarySummary, normalizeDictionary } from "@/lib/dictateDictionary";

export const dynamic = "force-dynamic";

/**
 * Dikte kurum sözlüğü (r-dictate).
 *
 * GET — oturumlu herkes (tarayıcı dikte katmanı sözlüğü uygular).
 * PUT — yalnız radyolog/yönetici. Gövde `{ entries: [{ from, to }] }`.
 *       Doğrulama **kırpmaz**: hatalı giriş 400 + kod döner.
 *
 * Denetim: `dictate.dict_save` (yalnız kapsam + giriş sayısı; metin yazılmaz).
 */
const noStore = { "Cache-Control": "no-store" } as const;

export async function GET(req: NextRequest) {
  const a = await authorize(req);
  if ("error" in a) return a.error;
  const loaded = await loadDictionary(a.user.org);
  return NextResponse.json(
    { entries: loaded.entries, summary: dictionarySummary(loaded.entries), skipped: loaded.skipped },
    { headers: noStore },
  );
}

export async function PUT(req: NextRequest) {
  const a = await authorize(req, ["yonetici", "radyolog"]);
  if ("error" in a) return a.error;
  const body = (await req.json().catch(() => null)) as { entries?: unknown } | null;
  if (!body || !("entries" in body)) return NextResponse.json({ error: "entries gerekli" }, { status: 400, headers: noStore });
  const norm = normalizeDictionary(body.entries);
  if (!norm.ok) return NextResponse.json({ error: norm.error, code: norm.code }, { status: 400, headers: noStore });
  const ok = await saveDictionary({ entries: norm.value, actor: { id: a.user.id, username: a.user.username, org: a.user.org }, org: a.user.org });
  if (!ok) return NextResponse.json({ error: "Sözlük yazılamadı" }, { status: 503, headers: noStore });
  return NextResponse.json({ ok: true, summary: dictionarySummary(norm.value) }, { headers: noStore });
}
