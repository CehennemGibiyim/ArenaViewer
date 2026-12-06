import type { StudyRow } from "./types";
import {
  DEFAULT_TRIAGE_POLICY, triageCountsWithPolicy, triageGroupWithPolicy,
  type TriageGroup, type TriagePolicy,
} from "./triagePolicy";

export type { TriageGroup, TriagePolicy };

/**
 * Kategori adları analiz motorunun mevcut skorlarına dayanır; tanı değildir.
 *
 * Eşikler artık **kurum politikasından** gelir (`triagePolicy.ts`); politika
 * verilmezse sabit varsayılan (0,8 / 0,6) kullanılır — eski çağrılar bozulmaz.
 */
export function triageGroup(
  s: Pick<StudyRow, "triageLevel" | "triageScore" | "aiEngine">,
  policy: TriagePolicy = DEFAULT_TRIAGE_POLICY
): TriageGroup {
  return triageGroupWithPolicy(s, policy);
}

export function triageCounts(rows: StudyRow[], policy: TriagePolicy = DEFAULT_TRIAGE_POLICY) {
  return triageCountsWithPolicy(rows, policy);
}
