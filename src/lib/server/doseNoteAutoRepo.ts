/**
 * Kümülatif doz notu otomasyonu — kurum politikası deposu (r-dose).
 *
 * Kural `src/lib/doseNoteAuto.ts` içinde (saf, testli). Burada yalnız ayar
 * okuma/yazma + denetim var. Politika değişikliği `dose.cum_note_auto`
 * denetim satırına yazılır (yalnız mod + kapsam; hasta verisi yok).
 */
import { audit } from "./audit";
import { getSetting, setSetting } from "./settings";
import {
  CUM_NOTE_AUTO_DEFAULT,
  cumNoteAutoSettingKey,
  parseCumNoteAuto,
  serializeCumNoteAuto,
  type CumNoteAutoMode,
} from "@/lib/doseNoteAuto";

export async function loadCumNoteAuto(org?: string | null): Promise<CumNoteAutoMode> {
  try {
    return parseCumNoteAuto(await getSetting(cumNoteAutoSettingKey(org)));
  } catch {
    return CUM_NOTE_AUTO_DEFAULT;
  }
}

export async function saveCumNoteAuto(p: {
  mode: CumNoteAutoMode;
  actor: { id: number; username: string; org?: string | null };
  org?: string | null;
}): Promise<boolean> {
  try {
    await setSetting(cumNoteAutoSettingKey(p.org), serializeCumNoteAuto(p.mode));
  } catch {
    return false;
  }
  await audit(p.actor, "dose.cum_note_auto", "setting", cumNoteAutoSettingKey(p.org), {
    scope: (p.org ?? "") ? "kurum" : "genel",
    mode: p.mode,
  });
  return true;
}
