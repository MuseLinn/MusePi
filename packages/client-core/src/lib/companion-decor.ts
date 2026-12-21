/**
 * Companion decoration prefs — the builtin orb's optional surface detail.
 *
 * The mascot started with every layer the engine could draw switched ON:
 * a beacon mast on the crown, a gold hover-thrust glow under the ball, a
 * bounce light along its bottom edge, a ground shadow, plus the shell's
 * crown gloss / specular sweep / rim light. Several of those only make
 * sense for a body that LEVITATES over a floor — and the pet is nearly
 * always docked on the composer's edge, where there is no floor at all
 * (2026-09-20, user: 「头顶有个小呼吸点，嘴下方有个黄光…莫名其妙的复杂化」).
 *
 * So the decoration set is now a decision, not a default:
 *   - The floor family (thrust / bounce / ground) and the beacon mast are
 *     GONE — they were the "莫名其妙" layers, and no configuration makes a
 *     floor glow correct on an input card's edge.
 *   - The sphere's own surface shading (gloss + specular sweep) is the one
 *     layer that still earns its place in every context: it is what makes
 *     a flat dark circle read as a lit ball. It is therefore an opt-out
 *     switch rather than an opt-in — `gloss: false` flattens the shell to
 *     a plain silhouette for anyone who wants the quieter read.
 *
 * Storage is renderer-local (localStorage), same pattern as the pet's own
 * prefs in lib/companion.ts. Every window that renders the orb re-resolves on
 * `omp-pet-changed` / `storage`, so the settings toggle lands live in the
 * composer, the chat avatar and the floating desktop pet at once.
 *
 * Future accessories (notes, headphones, …) join this record as further
 * keys and are injected into `Silhouette` the same way — see
 * docs/gui/companion.md for the shape/accessory split.
 */

import { BEAD_SIZE_DEFAULT, clampBeadSize } from "@musepi/client-core/src/lib/companion-beads";
import { dispatchPetChanged } from "@musepi/client-core/src/lib/companion-events";
import { PET_BODY_IDS, type PetBodyId } from "@musepi/client-core/src/lib/pet-bodies";

export const COMPANION_DECOR_KEY = "musepi-gui-pet-decor";

/** Wearable accessories on the builtin orb (blobstudio's accessory slot,
 *  minimized: one pick, not a wardrobe). Drawn in orb-local coordinates by
 *  Silhouette — they scale with the ball and ride its body motion.
 *  - `note`       a gold eighth-note mark on the shell's upper right
 *  - `headphones` a band over the crown + a cup on each side */
export type CompanionAccessory = "none" | "note" | "headphones";

export const COMPANION_ACCESSORIES: readonly CompanionAccessory[] = ["none", "note", "headphones"];

/** The builtin companion's resolved prefs. Add new keys here; storage
 *  resolution degrades key by key (see companionDecor). */
export interface CompanionDecor {
	/** Crown gloss + specular sweep on the shell. On by default — see the
	 *  module note: this is the layer that makes the ball read as lit. */
	gloss: boolean;
	/** The wearable accessory. `none` = bare orb. */
	accessory: CompanionAccessory;
	/** The r22 body silhouette for the builtin companion (desktop pet and
	 *  composer orb). The default gold sphere; an unknown or removed id
	 *  resolves back to it. Bot avatars carry their own body — this pref
	 *  never overrides a bot's chosen style. */
	body: PetBodyId;
	/** Bead (拼豆) paint mode: the shell renders as a sampled bead grid
	 *  instead of the smooth path (companion-beads.ts). Off by default —
	 *  with it off, rendering is exactly the smooth shell. */
	bead: boolean;
	/** Bead cell size in face units, clamped to the preview range 6–28
	 *  (default 6). Only meaningful while `bead` is on. */
	beadSize: number;
}

/** Everything ON — the shape of a fresh install, and the resolve target
 *  for any key missing from storage. */
export const COMPANION_DECOR_DEFAULT: CompanionDecor = {
	gloss: true,
	accessory: "none",
	body: "sphere",
	bead: false,
	beadSize: BEAD_SIZE_DEFAULT,
};
/** Mirror of CompanionDecor for the settings UI: one switch per flag, so the
 *  appearance section can map over it instead of hand-writing rows.
 *  `accessory`, `body`, `bead` and `beadSize` are excluded — they are
 *  pick-one / numeric controls, not boolean rows (see
 *  CompanionDecorSection and the companion settings body/bead controls). */
export const COMPANION_DECOR_FLAGS: readonly {
	key: Exclude<keyof CompanionDecor, "accessory" | "body" | "bead" | "beadSize">;
	labelKey: string;
	descKey: string;
}[] = [{ key: "gloss", labelKey: "pet decor gloss", descKey: "pet decor gloss description" }];
/** Narrow a stored value into the accessory union — an unknown string
 *  (older build, hand-edited storage) falls back to `none`. */
function asAccessory(value: unknown): CompanionAccessory {
	return typeof value === "string" && (COMPANION_ACCESSORIES as readonly string[]).includes(value)
		? (value as CompanionAccessory)
		: "none";
}

/** Narrow a stored value onto the r22 body catalogue — an unknown or
 *  removed id (older build, hand-edited storage) falls back to the sphere. */
export function asPetBody(value: unknown): PetBodyId {
	return typeof value === "string" && (PET_BODY_IDS as readonly string[]).includes(value)
		? (value as PetBodyId)
		: "sphere";
}

/** Resolve the stored decoration set. Unknown/garbled storage degrades to
 *  the defaults key-by-key rather than dropping the whole record — a
 *  malformed value must never blank the mascot. */
export function companionDecor(): CompanionDecor {
	const out: CompanionDecor = { ...COMPANION_DECOR_DEFAULT };
	let raw: string | null = null;
	try {
		raw = localStorage.getItem(COMPANION_DECOR_KEY);
	} catch {
		return out;
	}
	if (!raw) return out;
	try {
		const parsed: unknown = JSON.parse(raw);
		if (!parsed || typeof parsed !== "object") return out;
		const rec = parsed as Record<string, unknown>;
		// Key by key: a malformed value degrades alone (see module note).
		if (typeof rec.gloss === "boolean") out.gloss = rec.gloss;
		out.accessory = asAccessory(rec.accessory);
		out.body = asPetBody(rec.body);
		if (typeof rec.bead === "boolean") out.bead = rec.bead;
		out.beadSize = clampBeadSize(rec.beadSize);
	} catch {
		// Unparseable — defaults already in `out`.
	}
	return out;
}

/** Persist one flag and notify every mounted orb. */
export function setCompanionDecorFlag(
	key: Exclude<keyof CompanionDecor, "accessory" | "body" | "bead" | "beadSize">,
	value: boolean,
): void {
	try {
		localStorage.setItem(COMPANION_DECOR_KEY, JSON.stringify({ ...companionDecor(), [key]: value }));
	} catch {
		// Storage unavailable — the toggle is a no-op this session.
	}
	notifyPetDecorChanged();
}

/** Persist the accessory pick and notify every mounted orb. */
export function setCompanionAccessory(value: CompanionAccessory): void {
	try {
		localStorage.setItem(COMPANION_DECOR_KEY, JSON.stringify({ ...companionDecor(), accessory: value }));
	} catch {
		// Storage unavailable — the pick is a no-op this session.
	}
	notifyPetDecorChanged();
}

/** Persist the body pick and notify every mounted orb. An unknown id
 *  stores the sphere fallback, never the raw value. */
export function setCompanionBody(value: string): void {
	try {
		localStorage.setItem(COMPANION_DECOR_KEY, JSON.stringify({ ...companionDecor(), body: asPetBody(value) }));
	} catch {
		// Storage unavailable — the pick is a no-op this session.
	}
	notifyPetDecorChanged();
}

/** Persist the bead paint switch and notify every mounted orb. */
export function setCompanionBead(value: boolean): void {
	try {
		localStorage.setItem(COMPANION_DECOR_KEY, JSON.stringify({ ...companionDecor(), bead: value === true }));
	} catch {
		// Storage unavailable — the switch is a no-op this session.
	}
	notifyPetDecorChanged();
}

/** Persist the bead cell size (clamped to the preview range 6–28) and
 *  notify every mounted orb. */
export function setCompanionBeadSize(value: number): void {
	try {
		localStorage.setItem(
			COMPANION_DECOR_KEY,
			JSON.stringify({ ...companionDecor(), beadSize: clampBeadSize(value) }),
		);
	} catch {
		// Storage unavailable — the slider is a no-op this session.
	}
	notifyPetDecorChanged();
}

/** Broadcast to mounted renderers (the settings page is a different tree
 *  than the composer; a storage event alone would not reach it). */
export function notifyPetDecorChanged(): void {
	if (typeof window !== "undefined") dispatchPetChanged();
}
