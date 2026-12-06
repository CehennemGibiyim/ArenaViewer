import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { userPreferences } from "@/db/schema";
import { audit } from "@/lib/server/audit";
import { authorize } from "@/lib/server/auth";
import { DEFAULT_PREFS, mergePrefs, sanitizePrefs, type UserPrefs } from "@/lib/prefs";
import { DEFAULT_SHORTCUTS, SHORTCUT_ACTIONS } from "@/lib/shortcuts";
import {
  conflictMessage, mergeShortcutPatch, sanitizeShortcutPatch, shortcutMapConflicts, shortcutMapFromStored,
  type ShortcutMap,
} from "@/lib/prefsShortcuts";

export const dynamic = "force-dynamic";

/** Kısayol haritası tercih JSON'unda ayrı anahtar; bilinmeyen alanlar korunur. */
function readShortcuts(prefs: unknown): ShortcutMap {
  const rec = prefs && typeof prefs === "object" ? (prefs as Record<string, unknown>) : {};
  return shortcutMapFromStored(rec.shortcuts);
}

/** Oturumdaki kullanıcının tercihleri; kayıt yoksa varsayılanlar döner. */
export async function GET(req: NextRequest) {
  const a = await authorize(req);
  if ("error" in a) return a.error;
  const row = (await db.select().from(userPreferences).where(eq(userPreferences.userId, a.user.id)).limit(1))[0];
  const prefs = row ? mergePrefs(DEFAULT_PREFS, row.prefs as object) : { ...DEFAULT_PREFS };
  const stored = row?.prefs as Record<string, unknown> | undefined;
  const shortcuts = readShortcuts(stored);
  const hasStoredShortcuts = Boolean(stored && typeof stored === "object" && "shortcuts" in stored);
  return NextResponse.json({
    prefs,
    defaults: DEFAULT_PREFS,
    shortcuts,
    shortcutsDefault: DEFAULT_SHORTCUTS,
    shortcutsSource: hasStoredShortcuts ? "hesap" : "varsayilan",
  });
}

/**
 * Tercih güncellemesi (beyaz liste ile doğrulanır).
 * `shortcuts` gönderilirse ayrı doğrulanır: çakışan tuş 409 ile reddedilir,
 * diğer eylemlerin atamaları korunur (kısmi yama).
 */
export async function PATCH(req: NextRequest) {
  const a = await authorize(req);
  if ("error" in a) return a.error;
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;

  const current = (await db.select().from(userPreferences).where(eq(userPreferences.userId, a.user.id)).limit(1))[0];
  const base: UserPrefs = current ? mergePrefs(DEFAULT_PREFS, current.prefs as object) : { ...DEFAULT_PREFS };
  const patch = sanitizePrefs(body);

  const wantsShortcuts = "shortcuts" in body;
  let shortcutPatch: Partial<ShortcutMap> | null = null;
  if (wantsShortcuts) {
    shortcutPatch = sanitizeShortcutPatch(body.shortcuts);
    if (!shortcutPatch) {
      return NextResponse.json(
        { error: "Geçerli kısayol ataması yok", allowed: SHORTCUT_ACTIONS },
        { status: 400 },
      );
    }
  }

  if (Object.keys(patch).length === 0 && !shortcutPatch) {
    return NextResponse.json({ error: "Geçerli tercih alanı yok" }, { status: 400 });
  }

  const currentShortcuts = readShortcuts(current?.prefs);
  const nextShortcuts = shortcutPatch ? mergeShortcutPatch(currentShortcuts, shortcutPatch) : currentShortcuts;

  if (shortcutPatch) {
    const conflicts = shortcutMapConflicts(nextShortcuts);
    if (conflicts.length > 0) {
      // Sessizce «ilk eylem kazanır» uygulanmaz; kullanıcı düzeltmeli.
      return NextResponse.json(
        { error: `Kısayol çakışması: ${conflictMessage(conflicts)}`, conflicts },
        { status: 409 },
      );
    }
  }

  const next = mergePrefs(base, patch);
  const payload = { ...next, shortcuts: nextShortcuts };
  if (current) {
    await db.update(userPreferences).set({ prefs: payload, updatedAt: new Date() }).where(eq(userPreferences.userId, a.user.id));
  } else {
    await db.insert(userPreferences).values({ userId: a.user.id, prefs: payload, updatedAt: new Date() });
  }
  if (Object.keys(patch).length > 0) {
    await audit(a.user, "profile.preferences", "user", a.user.id, { fields: Object.keys(patch) });
  }
  if (shortcutPatch) {
    await audit(a.user, "profile.shortcuts", "user", a.user.id, {
      actions: Object.keys(shortcutPatch),
      values: shortcutPatch,
    });
  }
  return NextResponse.json({ ok: true, prefs: next, shortcuts: nextShortcuts });
}

/** Varsayılanlara dön (tercih satırı silinir; kısayollar da hesap kopyasından silinir). */
export async function DELETE(req: NextRequest) {
  const a = await authorize(req);
  if ("error" in a) return a.error;
  await db.delete(userPreferences).where(eq(userPreferences.userId, a.user.id));
  await audit(a.user, "profile.preferences.reset", "user", a.user.id, {});
  return NextResponse.json({ ok: true, prefs: { ...DEFAULT_PREFS }, shortcuts: DEFAULT_SHORTCUTS });
}
