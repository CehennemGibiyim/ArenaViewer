/**
 * Paylaşım kurum politikası deposu (f-share).
 *
 * Karar mantığı `src/lib/sharePolicy.ts` içinde (saf, testli). Burada yalnız
 * ayar okuma/yazma + denetim var; politika değişikliği `share.policy` satırına
 * yazılır (yalnız bayraklar; hasta/bağlantı verisi yok).
 */
import { audit } from "./audit";
import { getSetting, setSetting } from "./settings";
import {
  SHARE_POLICY_DEFAULT,
  SHARE_POLICY_KEY,
  parseSharePolicy,
  serializeSharePolicy,
  type SharePolicy,
} from "@/lib/sharePolicy";

export async function loadSharePolicy(): Promise<SharePolicy> {
  try {
    return parseSharePolicy(await getSetting(SHARE_POLICY_KEY));
  } catch {
    return { ...SHARE_POLICY_DEFAULT };
  }
}

export async function saveSharePolicy(p: {
  policy: SharePolicy;
  actor: { id: number; username: string; org?: string | null };
}): Promise<boolean> {
  try {
    await setSetting(SHARE_POLICY_KEY, serializeSharePolicy(p.policy));
  } catch {
    return false;
  }
  await audit(p.actor, "share.policy", "setting", SHARE_POLICY_KEY, {
    requireCode: p.policy.requireCode,
    maxTtlHours: p.policy.maxTtlHours,
    maxViewsCap: p.policy.maxViewsCap ?? null,
  });
  return true;
}
