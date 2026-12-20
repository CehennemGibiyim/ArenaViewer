import { ASPECTS_REGIONS } from "./stroke";

/** API sınırı: hiçbir girdiyi sessizce kesmez veya normal kabul etmez. */
export function parseAspectsInput(body: unknown): { abnormal: string[]; assessed: string[] } | null {
  if (!body || typeof body !== "object") return null;
  const { abnormal, assessed } = body as { abnormal?: unknown; assessed?: unknown };
  const known = new Set<string>(ASPECTS_REGIONS);
  const valid = (x: unknown): x is string[] => Array.isArray(x) && x.length <= 10 &&
    x.every((v: unknown) => typeof v === "string" && known.has(v)) && new Set(x).size === x.length;
  return valid(abnormal) && valid(assessed) ? { abnormal, assessed } : null;
}
