"use client";

/**
 * Oturum kapatma (w-auth).
 *
 * Yerel oturum her durumda kapatılır (POST /api/auth/logout). Sağlayıcı tek
 * oturum kapatma (SLO) sunuyorsa sunucu `ssoLogoutUrl` döner; o zaman IdP'nin
 * oturumu da kapatılsın diye oraya gidilir. Ağ hatasında yerel çıkış yapılır —
 * kullanıcı asla "yarı çıkış" durumunda bırakılmaz.
 */
import { apiFetch } from "@/lib/csrfClient";

export async function logoutWithSso(): Promise<void> {
  let target = "";
  try {
    const r = await apiFetch("/api/auth/logout", { method: "POST" });
    const d = (await r.json().catch(() => ({}))) as { ssoLogoutUrl?: unknown };
    const url = typeof d?.ssoLogoutUrl === "string" ? d.ssoLogoutUrl : "";
    // Yalnız http(s); sunucu zaten doğrular, istemci de savunmacı davranır.
    if (/^https?:\/\//i.test(url)) target = url;
  } catch {
    /* ağ hatası: yerel çıkış yine yapılır */
  }
  if (target) {
    window.location.href = target;
    return;
  }
  window.location.reload();
}
