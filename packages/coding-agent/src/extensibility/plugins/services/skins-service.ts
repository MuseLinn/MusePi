/**
 * `skins` as a Cordis service — floating-rail scrollbar themes contributed by a plugin.
 *
 * A skin is pure data on the plugin's record; the renderer reads the catalog later. The
 * validation is the interesting part: skin colours land in CSS custom properties, so a value
 * that can fetch (`url(...)`, `image(...)`, `expression(...)`) is an execution surface rather
 * than a colour and is refused here.
 */

import type { Context } from "@deepseek-ai/cordis";
import { Service } from "@deepseek-ai/cordis";
import type { Extension, ExtensionScrollbarSkin } from "../../extensions/types";
import { pluginOf } from "./plugin-carrier";

/**
 * Register one scrollbar skin on an extension's record.
 *
 * The size is clamped rather than refused: a renderer that has to trust an arbitrary number
 * would either blur or disappear, and neither is what the contributor meant.
 */
export function registerScrollbarSkinFor(extension: Extension, skin: ExtensionScrollbarSkin): void {
	if (!skin || typeof skin.id !== "string" || skin.id.length === 0) {
		throw new TypeError("registerScrollbarSkin: id is required");
	}
	if (typeof skin.displayName !== "string" || skin.displayName.trim().length === 0) {
		throw new TypeError(`registerScrollbarSkin: displayName required for "${skin.id}"`);
	}
	if (skin.base !== "gummy" && skin.base !== "pacman") {
		throw new TypeError(`registerScrollbarSkin: base must be "gummy" or "pacman" ("${skin.id}")`);
	}
	const color = (key: "accent" | "track" | "eaten"): string => {
		const value = skin.colors?.[key];
		if (typeof value !== "string" || value.length === 0) {
			throw new TypeError(`registerScrollbarSkin: colors.${key} required for "${skin.id}"`);
		}
		// Skin colours land in CSS custom properties: a value that can fetch
		// is a network/execution surface, not a colour.
		if (/url\s*\(|image[-\w]*\s*\(|expression\s*\(/i.test(value)) {
			throw new TypeError(`registerScrollbarSkin: colors.${key} may not fetch ("${skin.id}")`);
		}
		return value;
	};
	if (typeof skin.size !== "number" || !Number.isFinite(skin.size)) {
		throw new TypeError(`registerScrollbarSkin: numeric size required ("${skin.id}")`);
	}
	const pacGlyph = typeof skin.pacGlyph === "string" && skin.pacGlyph.startsWith("data:") ? skin.pacGlyph : null;
	extension.scrollbarSkins.push({
		id: skin.id,
		displayName: skin.displayName,
		base: skin.base,
		colors: { accent: color("accent"), track: color("track"), eaten: color("eaten") },
		size: Math.min(16, Math.max(6, Math.round(skin.size))),
		...(pacGlyph ? { pacGlyph } : {}),
	});
}

/** The `skins` service a plugin resolves. */
export class SkinsService extends Service {
	constructor(ctx: Context) {
		super(ctx, "skins");
	}

	register(skin: ExtensionScrollbarSkin): void {
		registerScrollbarSkinFor(pluginOf(this.ctx, "skins"), skin);
	}
}
