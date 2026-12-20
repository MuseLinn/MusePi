/**
 * Startup splash mascot preference (renderer-local `localStorage` so frame 1
 * of the splash paints the chosen artwork before the daemon RPC connects).
 *
 * Values:
 *   - `"brand"` (default): the icon-matched `BrandOrb` with pure-CSS blink & sway.
 *   - `"companion"`: follows the currently active companion (`activeCompanionArt()`).
 *   - Any explicit companion id (`pixel:*`, `vector:*`, imported/built-in sprite).
 */
import {
	activeCompanionArt,
	BUILTIN_AORA_ART_ID,
	BUILTIN_SPRITE_PRESETS,
	BUILTIN_VECTOR_ART_ID,
	type CompanionArtDescriptor,
	companionArtForId,
	loadSpritePackages,
} from "./companion";
import { BUILTIN_PIXEL_PETS, loadCustomPixelPets } from "./pixel-pets";

export const SPLASH_MASCOT_KEY = "musepi-gui-splash-mascot";
export const SPLASH_MASCOT_EVENT = "musepi-splash-mascot-changed";

export type SplashMascotMode = "brand" | "companion" | "custom";
export type SplashMascotValue = "brand" | "companion" | (string & {});

export type ResolvedSplashMascot = { kind: "brand" } | { kind: "companion"; descriptor: CompanionArtDescriptor };

export function readSplashMascot(
	storage: Pick<Storage, "getItem"> | null = typeof localStorage === "undefined" ? null : localStorage,
): SplashMascotValue {
	if (!storage) return "brand";
	try {
		const raw = storage.getItem(SPLASH_MASCOT_KEY)?.trim();
		return raw ? raw : "brand";
	} catch {
		return "brand";
	}
}

export function splashMascotModeOf(value: SplashMascotValue): SplashMascotMode {
	if (value === "brand") return "brand";
	if (value === "companion") return "companion";
	return "custom";
}

export function writeSplashMascot(
	value: SplashMascotValue,
	storage: Pick<Storage, "setItem"> | null = typeof localStorage === "undefined" ? null : localStorage,
): SplashMascotValue {
	const clean = value.trim() || "brand";
	if (storage) {
		try {
			storage.setItem(SPLASH_MASCOT_KEY, clean);
		} catch {
			// storage unavailable or quota exceeded
		}
	}
	if (typeof window !== "undefined") {
		window.dispatchEvent(new CustomEvent(SPLASH_MASCOT_EVENT, { detail: { value: clean } }));
	}
	return clean;
}

export function resolveSplashMascotArt(value: SplashMascotValue): ResolvedSplashMascot {
	if (!value || value === "brand") return { kind: "brand" };
	try {
		if (value === "companion") {
			return { kind: "companion", descriptor: activeCompanionArt() };
		}
		const resolved = companionArtForId(value);
		const exists = resolved.kind === "builtin" ? resolved.id === value : resolved.pkg.id === value;
		if (!exists) return { kind: "brand" };
		return { kind: "companion", descriptor: resolved };
	} catch {
		return { kind: "brand" };
	}
}

export interface SplashMascotOption {
	value: string;
	label: string;
	group: "vector" | "pixel" | "sprite";
}

export function listSplashMascotOptions(labels: {
	orb: string;
	aora: string;
	customSuffix: string;
}): SplashMascotOption[] {
	const options: SplashMascotOption[] = [
		{ value: BUILTIN_VECTOR_ART_ID, label: labels.orb, group: "vector" },
		{ value: BUILTIN_AORA_ART_ID, label: labels.aora, group: "vector" },
	];
	for (const pet of BUILTIN_PIXEL_PETS) {
		options.push({ value: pet.id, label: pet.name, group: "pixel" });
	}
	for (const pet of loadCustomPixelPets()) {
		options.push({ value: pet.id, label: `${pet.name} ${labels.customSuffix}`, group: "pixel" });
	}
	for (const preset of BUILTIN_SPRITE_PRESETS) {
		options.push({ value: preset.id, label: preset.displayName, group: "sprite" });
	}
	for (const pkg of loadSpritePackages()) {
		options.push({ value: pkg.id, label: `${pkg.displayName} ${labels.customSuffix}`, group: "sprite" });
	}
	return options;
}
