import { NextResponse } from "next/server";
import { loadVapidConfig } from "@/lib/server/webPushSender";

export const dynamic = "force-dynamic";

/**
 * VAPID **açık** anahtarı (a-notify) — paylaşılabilir (sır değil).
 *
 * Tarayıcı `pushManager.subscribe({ applicationServerKey })` için bu anahtara
 * ihtiyaç duyar. Uç, anahtar tanımlı değilse `configured:false` döner (404
 * değil): istemci "push kapalı" durumunu tek istekle öğrenir ve gereksiz
 * izin istemez. Özel anahtar **hiçbir koşulda** dönmez.
 */
export async function GET() {
  const vapid = await loadVapidConfig();
  const body = vapid.ok && vapid.config
    ? { configured: true, publicKey: vapid.config.publicKey, subject: vapid.config.subject }
    : { configured: false, publicKey: "", errors: vapid.errors };
  return NextResponse.json(body, {
    // Anahtar nadiren değişir; 5 dk tarayıcı önbelleği yeterli (özel anahtar yok).
    headers: { "Cache-Control": "public, max-age=300" },
  });
}
