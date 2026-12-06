import { audit } from "./audit";
import { getSetting, setSetting } from "./settings";
import {
  DEFAULT_TRIAGE_POLICY, isDefaultPolicy, parseTriagePolicy, serializeTriagePolicy, triagePolicyKey,
  type TriagePolicy,
} from "@/lib/triagePolicy";

export interface LoadedTriagePolicy {
  policy: TriagePolicy;
  /** `kurum`: kayıtlı politika geçerli; `varsayilan`: kayıt yok **ya da bozuk**. */
  source: "kurum" | "varsayilan";
  /** Kayıt bozuk/eksikse nedeni (kullanıcıya söylenir; sessiz yutma yok). */
  invalid?: string;
  updatedBy?: string;
  updatedAt?: string;
}

/**
 * Kurumun triyaj eşiklerini okur.
 *
 * Bozuk kayıt **sessizce** kurum politikası sayılmaz: varsayılana düşer ve
 * nedeni döner (`invalid`) — panel «kurum politikası» yalanını söylemez.
 */
export async function loadTriagePolicy(org?: string | null): Promise<LoadedTriagePolicy> {
  let raw = "";
  try {
    raw = await getSetting(triagePolicyKey(org));
  } catch {
    return { policy: DEFAULT_TRIAGE_POLICY, source: "varsayilan", invalid: "Politika okunamadı" };
  }
  if (!raw.trim()) return { policy: DEFAULT_TRIAGE_POLICY, source: "varsayilan" };
  try {
    const parsed = JSON.parse(raw) as { policy?: unknown; updatedBy?: unknown; updatedAt?: unknown };
    const p = parseTriagePolicy(parsed?.policy ?? parsed);
    if (!p.ok) return { policy: DEFAULT_TRIAGE_POLICY, source: "varsayilan", invalid: p.error };
    return {
      policy: p.policy,
      source: isDefaultPolicy(p.policy) ? "varsayilan" : "kurum",
      ...(typeof parsed?.updatedBy === "string" && parsed.updatedBy ? { updatedBy: parsed.updatedBy } : {}),
      ...(typeof parsed?.updatedAt === "string" && parsed.updatedAt ? { updatedAt: parsed.updatedAt } : {}),
    };
  } catch {
    return { policy: DEFAULT_TRIAGE_POLICY, source: "varsayilan", invalid: "Kayıt geçersiz JSON" };
  }
}

/** Politikayı yazar; değişiklik `ai.triage_policy` denetimine yazılır. */
export async function saveTriagePolicy(p: {
  policy: TriagePolicy;
  actor: { id: number | null; username: string; org?: string };
  org?: string | null;
}): Promise<boolean> {
  const updatedAt = new Date().toISOString();
  try {
    await setSetting(
      triagePolicyKey(p.org),
      JSON.stringify({ policy: p.policy, updatedBy: p.actor.username, updatedAt })
    );
  } catch {
    return false;
  }
  await audit(p.actor, "ai.triage_policy", "setting", triagePolicyKey(p.org), {
    org: (p.org ?? "").trim(),
    kritik: p.policy.kritik,
    yuksek: p.policy.yuksek,
  });
  return true;
}

export { serializeTriagePolicy, DEFAULT_TRIAGE_POLICY };
