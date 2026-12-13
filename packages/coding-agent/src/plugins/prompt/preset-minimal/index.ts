/**
 * The minimal preset's persona, owned by its own plugin package (the
 * minimal preset contract: one complete persona line, no runtime context).
 *
 * The preset declares this package as a composition row; mounting the row
 * is what registers the section. Unmounting the preset removes it with the
 * fiber — there is no static fallback in `presets/resolve.ts`, so a
 * disabled row cannot leave the persona behind. Unlike chat there is no
 * per-turn date line: minimal's surface is the persistent shell plus
 * readImage, and the persona is the whole of its prompt contribution.
 *
 * `presetOnly` in `package.json` keeps the package out of ambient extension
 * discovery: it is a preset contribution, not something every session
 * should load and then ignore.
 */
import type { PluginAPI } from "@musepi/pi-coding-agent/extensibility/extensions/types";
import persona from "./persona.md" with { type: "text" };

/** Plugin identity in the Cordis runtime. */
export const name = "musepi-preset-minimal";

/** No host services required; the contribution is registration-only. */
export const inject = ["systemPrompt"] as const;
export const provide = [] as const;

/** The section this package owns. Exported so callers/tests can see the owner. */
export const minimalPersonaSections = [
	{
		name: "mode:minimal:persona",
		order: 0,
		text: persona.replace(/\r?\n$/, ""),
	},
] as const;

/** Cordis entry: register the persona section. */
export function apply(ctx: PluginAPI): void {
	for (const section of minimalPersonaSections) ctx.systemPrompt.section(section);
}
