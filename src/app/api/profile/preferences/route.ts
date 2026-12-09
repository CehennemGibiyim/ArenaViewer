import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { userPreferences } from "@/db/schema";
import { audit } from "@/lib/server/audit";
import { authorize } from "@/lib/server/auth";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { scopeForUser } from "@/lib/server/tenantRepo";
import { DEFAULT_PREFS, mergePrefs, sanitizePrefs, type UserPrefs } from "@/lib/prefs";
import { DEFAULT_SHORTCUTS, SHORTCUT_ACTIONS } from "@/lib/shortcuts";
import {
  conflictMessage, mergeShortcutPatch, sanitizeShortcutPatch, shortcutMapConflicts, shortcutMapFromStored,
  type ShortcutMap,
} from "@/lib/prefsShortcuts";
import {
  DEFAULT_WORKLIST_PREFS, mergeWorklistPrefs, sanitizeWorklistPrefs, worklistPrefsFromStored,
  type WorklistPrefs,
} from "@/lib/worklistPrefs";
import {
  applyShortcutLock, effectiveShortcuts, ORG_SHORTCUT_POLICY_KEY, policyFromRow,
} from "@/lib/orgShortcutPolicy";
import {
  ORG_DISPLAY_POLICY_KEY, applyDisplayLock, displayPolicyFromRow, displayValuesFromPrefs, effectiveDisplay,
  storedDisplayFields, type DisplayField,
} from "@/lib/displayPolicy";
import { safeGetOrgPolicy } from "@/lib/server/orgPolicyRepo";

export const dynamic = "force-dynamic";

/** Kısayol haritası tercih JSON'unda ayrı anahtar; bilinmeyen alanlar korunur. */
function readShortcuts(prefs: unknown): ShortcutMap {
  const rec = prefs && typeof prefs === "object" ? (prefs as Record<string, unknown>) : {};
  return shortcutMapFromStored(rec.shortcuts);
}

/** Çalışma listesi görünüm tercihi (prefs JSON'unda ayrı anahtar). */
function readWorklist(prefs: unknown): WorklistPrefs {
  const rec = prefs && typeof prefs === "object" ? (prefs as Record<string, unknown>) : {};
  return worklistPrefsFromStored(rec.worklist);
}

/** Oturumdaki kullanıcının tercihleri; kayıt yoksa varsayılanlar döner. */
export async function GET(req: NextRequest) {
  const a = await authorize(req);
  if ("error" in a) return a.error;
  enterTenantScope(scopeForUser(a.user)); // kurum kapsamı → bağlantı GUC'u (RLS)
  const row = (await db.select().from(userPreferences).where(eq(userPreferences.userId, a.user.id)).limit(1))[0];
  const prefs = row ? mergePrefs(DEFAULT_PREFS, row.prefs as object) : { ...DEFAULT_PREFS };
  const stored = row?.prefs as Record<string, unknown> | undefined;
  const hasStoredShortcuts = Boolean(stored && typeof stored === "object" && "shortcuts" in stored);
  // f-prefs: kişisel kayıt > kurum politikası > yerleşik varsayılan. Politika
  // okunamazsa (eski şema/DDL yetkisi) kullanıcıya varsayılan gösterilir ama
  // bunun **kurum politikası olmadığı** yanıtta bildirilir.
  const org = a.user.org ?? "";
  const policyRead = await safeGetOrgPolicy(org, ORG_SHORTCUT_POLICY_KEY);
  const policy = policyRead.row ? policyFromRow(policyRead.row) : null;
  const effective = effectiveShortcuts({
    personal: hasStoredShortcuts ? readShortcuts(stored) : null,
    policy: policy?.shortcuts ?? null,
    locked: policy?.locked ?? [],
  });
  const shortcuts = effective.shortcuts;
  const worklist = readWorklist(stored);
  const hasStoredWorklist = Boolean(stored && typeof stored === "object" && "worklist" in stored);
  // f-prefs: görünüm politikası (tema/ölçek/kontrast). Kilitli alanlar kişisel
  // kayıttan ezilemez; `display.sources` alan bazında «hesap»/«kurum» söyler.
  const displayPolicyRead = await safeGetOrgPolicy(org, ORG_DISPLAY_POLICY_KEY);
  const displayPolicy = displayPolicyRead.row ? displayPolicyFromRow(displayPolicyRead.row) : null;
  const display = effectiveDisplay({
    personal: displayValuesFromPrefs(prefs),
    personalFields: storedDisplayFields(stored),
    policy: displayPolicy,
  });
  return NextResponse.json({
    prefs,
    defaults: DEFAULT_PREFS,
    display,
    displayPolicy,
    displayPolicyAvailable: displayPolicyRead.ok,
    displayLocked: display.locked,
    shortcuts,
    shortcutsDefault: DEFAULT_SHORTCUTS,
    shortcutsSource: effective.source,
    shortcutsPolicy: policy,
    shortcutsPolicyAvailable: policyRead.ok,
    // Kurum kilidi: bu eylemler kişisel kayıttan ezilemez (panel kilidi gösterir).
    shortcutsLocked: effective.locked,
    worklist,
    worklistDefault: DEFAULT_WORKLIST_PREFS,
    worklistSource: hasStoredWorklist ? "hesap" : "varsayilan",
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
  enterTenantScope(scopeForUser(a.user)); // kurum kapsamı → bağlantı GUC'u (RLS)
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

  let worklistPatch: Partial<WorklistPrefs> | null = null;
  if ("worklist" in body) {
    worklistPatch = sanitizeWorklistPrefs(body.worklist);
    if (!worklistPatch) {
      return NextResponse.json(
        { error: "Geçerli çalışma listesi tercihi yok", allowed: { tabs: ["liste", "triaj", "mwl", "pacs"], statuses: ["", "bekliyor", "okunuyor", "taslak", "onayli"] } },
        { status: 400 },
      );
    }
  }

  const displayFields = (["theme", "fontScale", "contrast"] as const).filter((f) => f in patch);
  if (Object.keys(patch).length === 0 && !shortcutPatch && !worklistPatch) {
    return NextResponse.json({ error: "Geçerli tercih alanı yok" }, { status: 400 });
  }

  const org = a.user.org ?? "";
  // Kurum kilidi: kilitli eylemler kişisel kayıtta da kurum değerini korur.
  const policyRead = shortcutPatch ? await safeGetOrgPolicy(org, ORG_SHORTCUT_POLICY_KEY) : { ok: true, row: null } as const;
  const policy = shortcutPatch && policyRead.row ? policyFromRow(policyRead.row) : null;
  const locked = policy?.locked ?? [];

  const currentShortcuts = readShortcuts(current?.prefs);
  const merged = shortcutPatch ? mergeShortcutPatch(currentShortcuts, shortcutPatch) : currentShortcuts;
  const lockApplied = policy
    ? applyShortcutLock(merged, policy.shortcuts, locked)
    : { shortcuts: merged, ignored: [] as typeof locked };
  const nextShortcuts = lockApplied.shortcuts;
  const lockedIgnored = lockApplied.ignored;

  if (shortcutPatch && lockedIgnored.length === 0) {
    const conflicts = shortcutMapConflicts(nextShortcuts);
    if (conflicts.length > 0) {
      // Sessizce «ilk eylem kazanır» uygulanmaz; kullanıcı düzeltmeli.
      return NextResponse.json(
        { error: `Kısayol çakışması: ${conflictMessage(conflicts)}`, conflicts },
        { status: 409 },
      );
    }
  }

  const currentWorklist = readWorklist(current?.prefs);
  const nextWorklist = worklistPatch ? mergeWorklistPrefs(currentWorklist, worklistPatch) : currentWorklist;

  // f-prefs: kilitli görünüm alanları kişisel kayıtta kurum değerini korur.
  const displayPolicyRead = displayFields.length > 0
    ? await safeGetOrgPolicy(org, ORG_DISPLAY_POLICY_KEY)
    : { ok: true, row: null } as const;
  const displayPolicy = displayFields.length > 0 && displayPolicyRead.row ? displayPolicyFromRow(displayPolicyRead.row) : null;
  const displayLock = applyDisplayLock(
    Object.fromEntries(displayFields.map((f) => [f, (patch as Record<string, unknown>)[f]])),
    displayPolicy,
  ) as { values: Partial<typeof patch>; ignored: DisplayField[] };
  const next = mergePrefs(base, { ...patch, ...displayLock.values });
  const displayLockedIgnored = displayLock.ignored;
  // Açıkça seçilen alanlar kalıcı işaretlenir; kayıt tam nesne olduğu için bu
  // işaret olmadan kurum varsayılanı her kayıttan sonra kapanırdı.
  const nextDisplaySet = [...new Set([...storedDisplayFields(current?.prefs), ...displayFields])];
  const payload = { ...next, shortcuts: nextShortcuts, worklist: nextWorklist, displaySet: nextDisplaySet };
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
      lockedIgnored,
    });
  }
  if (displayFields.length > 0) {
    // Yalnız alan adları ve seçilen değerler; hasta bağlamı yok.
    await audit(a.user, "profile.display", "user", a.user.id, {
      fields: displayFields,
      theme: next.theme,
      fontScale: next.fontScale,
      contrast: next.contrast,
      lockedIgnored: displayLockedIgnored,
    });
  }
  if (worklistPatch) {
    // Yalnız görünüm alanları; arama metni uzunluğu dışında içerik yazılmaz.
    await audit(a.user, "profile.worklist", "user", a.user.id, {
      fields: Object.keys(worklistPatch),
      tab: nextWorklist.tab,
      status: nextWorklist.status,
      searchChars: nextWorklist.q.length,
      mwlModality: nextWorklist.mwlModality,
      mwlOpen: nextWorklist.mwlOpen,
    });
  }
  // Kaynak: kişisel kayıt (ya da bu istekteki yama) → hesap; politika varsa kurum.
  const hasPersonal = Boolean(current && (current.prefs as Record<string, unknown> | undefined)?.shortcuts);
  const shortcutsSource = hasPersonal || shortcutPatch ? "hesap" : policy ? "kurum" : "varsayilan";
  return NextResponse.json({
    ok: true, prefs: next, shortcuts: nextShortcuts,
    shortcutsSource,
    shortcutsLocked: locked,
    // Kilit nedeniyle yok sayılan eylemler **açıkça** döner (sessiz yutma yok).
    ...(lockedIgnored.length > 0 ? { lockedIgnored } : {}),
    ...(lockedIgnored.length > 0 ? { note: "Kilitli eylemlerin tuşu kurum politikasından gelir; kişisel atama uygulanmadı." } : {}),
    // Kilit nedeniyle yok sayılan görünüm alanları da **açıkça** döner.
    ...(displayLockedIgnored.length > 0
      ? {
        displayLockedIgnored,
        displayNote: "Kilitli görünüm alanları kurum politikasından gelir; kişisel seçim uygulanmadı.",
      }
      : {}),
    worklist: nextWorklist,
  });
}

/** Varsayılanlara dön (tercih satırı silinir; kısayollar da hesap kopyasından silinir). */
export async function DELETE(req: NextRequest) {
  const a = await authorize(req);
  if ("error" in a) return a.error;
  enterTenantScope(scopeForUser(a.user)); // kurum kapsamı → bağlantı GUC'u (RLS)
  await db.delete(userPreferences).where(eq(userPreferences.userId, a.user.id));
  await audit(a.user, "profile.preferences.reset", "user", a.user.id, {});
  // Kişisel kayıt silindikten sonra etkin harita kurum politikasına döner.
  const policyRead = await safeGetOrgPolicy(a.user.org ?? "", ORG_SHORTCUT_POLICY_KEY);
  const policy = policyRead.row ? policyFromRow(policyRead.row) : null;
  const effective = effectiveShortcuts({ personal: null, policy: policy?.shortcuts ?? null, locked: policy?.locked ?? [] });
  // Görünüm: kişisel kayıt silindiği için etkin değerler kurum politikasından gelir.
  const displayPolicyRead = await safeGetOrgPolicy(a.user.org ?? "", ORG_DISPLAY_POLICY_KEY);
  const displayPolicy = displayPolicyRead.row ? displayPolicyFromRow(displayPolicyRead.row) : null;
  const display = effectiveDisplay({
    personal: displayValuesFromPrefs(null), personalFields: [], policy: displayPolicy,
  });
  return NextResponse.json({
    ok: true, prefs: { ...DEFAULT_PREFS }, shortcuts: effective.shortcuts,
    shortcutsDefault: DEFAULT_SHORTCUTS, shortcutsSource: effective.source,
    shortcutsPolicy: policy, shortcutsLocked: effective.locked,
    display, displayPolicy, displayPolicyAvailable: displayPolicyRead.ok, displayLocked: display.locked,
    worklist: DEFAULT_WORKLIST_PREFS,
  });
}
