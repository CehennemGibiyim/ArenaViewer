import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { audit } from "@/lib/server/audit";
import { hangingSharedKey, loadMine, loadShared, saveMine, saveShared } from "@/lib/server/hangingProtocolRepo";
import { sanitizeMineForSave, sharedRemove, sharedUpsert } from "@/lib/hangingProtocols";
import type { HangingProtocolShare } from "@/lib/types";

export const dynamic = "force-dynamic";

/**
 * Özel asma protokolleri — kullanıcı listesi + kurum paylaşımı (v-hanging kalanı).
 *
 * Kimlik: oturum (`authorize`). Demo modunda hesap olmadığından uç 401 döner;
 * istemci sessizce yerel kopyaya (localStorage) düşer. Paylaşım, etkin
 * kuruma yapılır ve yalnız sahibi kendi kaydını kaldırabilir/güncelleyebilir.
 * Yanıtlar protokol tanımlarını taşır (kişisel veri yok).
 */
export async function GET(req: NextRequest) {
  const a = await authorize(req);
  if ("error" in a) return a.error;
  const org = a.user.org ?? "";
  const [mine, shared] = await Promise.all([loadMine(a.user.id), loadShared(org)]);
  return NextResponse.json({ ok: true, mine, shared, org });
}

export async function PUT(req: NextRequest) {
  const a = await authorize(req);
  if ("error" in a) return a.error;
  const body = (await req.json().catch(() => ({}))) as { protocols?: unknown };
  const clean = sanitizeMineForSave(body.protocols);
  if (!clean) {
    return NextResponse.json(
      { error: "Protokol listesi geçersiz: en fazla 100 geçerli kural olmalı; sys- öneki kullanılamaz." },
      { status: 400 },
    );
  }
  await saveMine(a.user.id, clean);
  await audit(a.user, "hanging_protocols.save", "hanging_protocols", "", { count: clean.length });
  return NextResponse.json({ ok: true, mine: clean });
}

export async function POST(req: NextRequest) {
  const a = await authorize(req);
  if ("error" in a) return a.error;
  const org = a.user.org ?? "";
  if (!hangingSharedKey(org)) {
    return NextResponse.json({ error: "Paylaşım için etkin bir kurum gerekli." }, { status: 400 });
  }
  const body = (await req.json().catch(() => ({}))) as { action?: unknown; protocolId?: unknown };
  if (body.action !== "share" && body.action !== "unshare") {
    return NextResponse.json({ error: "action share ya da unshare olmalı." }, { status: 400 });
  }
  const protocolId = typeof body.protocolId === "string" ? body.protocolId : "";
  if (!protocolId || protocolId.length > 120) {
    return NextResponse.json({ error: "protocolId gerekli." }, { status: 400 });
  }
  const shared = await loadShared(org);
  if (body.action === "share") {
    const mine = await loadMine(a.user.id);
    const proto = mine.find((p) => p.id === protocolId);
    if (!proto) {
      return NextResponse.json({ error: "Paylaşılacak protokol listenizde bulunamadı." }, { status: 404 });
    }
    const entry: HangingProtocolShare = {
      protocol: proto,
      ownerId: a.user.id,
      ownerName: (a.user.username ?? a.user.fullName ?? String(a.user.id)).slice(0, 120),
      sharedAt: new Date().toISOString(),
    };
    const next = sharedUpsert(shared, entry);
    if (!next) {
      return NextResponse.json({ error: "Kurumun paylaşılan protokol listesi dolu (en fazla 100)." }, { status: 400 });
    }
    await saveShared(org, next);
    await audit(a.user, "hanging_protocols.share", "hanging_protocols", protocolId, { org });
    return NextResponse.json({ ok: true, shared: next });
  }
  const next = sharedRemove(shared, protocolId, a.user.id);
  await saveShared(org, next);
  await audit(a.user, "hanging_protocols.unshare", "hanging_protocols", protocolId, { org });
  return NextResponse.json({ ok: true, shared: next });
}
