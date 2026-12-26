import { describe, expect, test } from "bun:test";
import { sanitizeWallpaperSvg } from "@musepi/pi-utils/svg-sanitize";
import { SYNTAX_TOKEN_ROLES } from "@musepi/pi-utils/ui-theme-schema";
import { getBuiltinThemeProfile, getBuiltinThemeSyntax } from "../src/lib/builtin-themes";
import { DARK_THEME_PRESETS, LIGHT_THEME_PRESETS, type UiThemeId, UNIFIED_THEME_PRESETS } from "../src/lib/theme";
import { isBuiltinUiThemeId, THEME_PRESET_LABEL } from "../src/lib/theme-preset-labels";

function decodeSvgDataUrl(dataUrl: string): string {
	expect(dataUrl.startsWith("data:image/svg+xml;base64,")).toBe(true);
	const b64 = dataUrl.slice("data:image/svg+xml;base64,".length);
	return Buffer.from(b64, "base64").toString("utf8");
}

function collectPresetModes(): Array<{ id: UiThemeId; mode: "light" | "dark" }> {
	const out: Array<{ id: UiThemeId; mode: "light" | "dark" }> = [];
	for (const p of LIGHT_THEME_PRESETS) out.push({ id: p.id, mode: "light" });
	for (const p of DARK_THEME_PRESETS) out.push({ id: p.id, mode: "dark" });
	return out;
}

describe("official default themes", () => {
	test("default and default-animated are registered in light, dark, and unified presets", () => {
		for (const list of [LIGHT_THEME_PRESETS, DARK_THEME_PRESETS, UNIFIED_THEME_PRESETS]) {
			const ids = list.map(p => p.id);
			expect(ids).toContain("default");
			expect(ids).toContain("default-animated");
		}
		expect(THEME_PRESET_LABEL.default).toBe("settings.themePresetDefault");
		expect(THEME_PRESET_LABEL["default-animated"]).toBe("settings.themePresetDefaultAnimated");
	});

	test("default (clean) omits both home and chat wallpapers in light and dark", () => {
		for (const mode of ["light", "dark"] as const) {
			const profile = getBuiltinThemeProfile("default", mode);
			expect(profile.homeWallpaper).toBeUndefined();
			expect(profile.chatWallpaper).toBeUndefined();
			expect(profile.homeGlow).toBeTruthy();
		}
	});

	test("default-animated provides ASCII/pixel homeWallpaper with interaction and outer-margin-only chatWallpaper in light and dark", () => {
		for (const mode of ["light", "dark"] as const) {
			const profile = getBuiltinThemeProfile("default-animated", mode);
			expect(profile.homeWallpaper?.kind).toBe("svg");
			expect(profile.chatWallpaper?.kind).toBe("svg");
			expect(profile.homeWallpaper?.interaction).toEqual({
				parallax: 10,
				spotlight: true,
				asciiField: true,
				rippleOnClick: true,
			});

			const homeSvg = decodeSvgDataUrl(profile.homeWallpaper!.dataUrl);
			expect(homeSvg).toContain('shape-rendering="crispEdges"');
			expect(homeSvg).toContain("ui-monospace");
			expect(homeSvg).toContain("steps(");
			expect(homeSvg).toContain("@media (prefers-reduced-motion: reduce)");
			// Ensure <style> contains zero url(...) while <defs> gradients/patterns remain allowed in attributes.
			const styleMatch = homeSvg.match(/<style>([\s\S]*?)<\/style>/);
			expect(styleMatch).toBeTruthy();
			expect(styleMatch![1]).not.toMatch(/url\s*\(/i);

			const chatSvg = decodeSvgDataUrl(profile.chatWallpaper!.dataUrl);
			expect(chatSvg).toContain('shape-rendering="crispEdges"');
			expect(chatSvg).toContain("ui-monospace");
			expect(chatSvg).toContain("steps(2");
			expect(chatSvg).toContain("@media (prefers-reduced-motion: reduce)");
			const chatNoDefs = chatSvg.replace(/<defs>[\s\S]*?<\/defs>/g, "");
			// Verify every positional x coordinate sits strictly in the outer margins (x < 175 or x > 1425).
			for (const m of chatNoDefs.matchAll(/cx="([\d.]+)"/g)) {
				const cx = Number(m[1]);
				expect(cx < 175 || cx > 1425, `${mode} chat cx=${cx} intrudes on center column`).toBe(true);
			}
			for (const m of chatNoDefs.matchAll(/\bx="([\d.-]+)"(?:\s+[^>]*?\bwidth="([\d.-]+)")?/g)) {
				const x = Number(m[1]);
				const w = m[2] ? Number(m[2]) : 0;
				expect(x < 175 || x > 1425, `${mode} chat x=${x} intrudes on center column`).toBe(true);
				if (w > 0) {
					expect(x + w < 175 || x > 1425, `${mode} chat rect x=${x}..${x + w} intrudes on center column`).toBe(
						true,
					);
				}
			}
			for (const m of chatNoDefs.matchAll(/[MLCQ]\s*([\d.-]+)\s+[\d.-]+/g)) {
				const x = Number(m[1]);
				expect(x < 175 || x > 1425, `${mode} chat path x=${x} intrudes on center column`).toBe(true);
			}
		}
	});
});

describe("built-in theme profiles and animated SVG safety", () => {
	test("every LIGHT_THEME_PRESETS and DARK_THEME_PRESETS id has a label, swatches, syntax, and profile", () => {
		const hexRe = /^#[0-9a-f]{6}$/i;
		for (const { id, mode } of collectPresetModes()) {
			expect(isBuiltinUiThemeId(id), `${id} missing from THEME_PRESET_LABEL`).toBe(true);
			const profile = getBuiltinThemeProfile(id, mode);
			expect(profile.swatches.bg).toMatch(hexRe);
			expect(profile.swatches.card).toMatch(hexRe);
			expect(profile.swatches.fg).toMatch(hexRe);
			expect(profile.swatches.accent).toMatch(hexRe);
			expect(profile.homeGlow).toBeTruthy();
			expect(profile.link).toMatch(hexRe);
			expect(profile.codeForeground).toMatch(hexRe);
			const syntax = getBuiltinThemeSyntax(id, mode);
			for (const role of SYNTAX_TOKEN_ROLES) {
				expect(syntax[role], `${id}/${mode} missing syntax.${role}`).toMatch(hexRe);
			}
			expect(syntax.codeBg).toMatch(hexRe);
			expect(syntax.codeFg).toMatch(hexRe);
			if (id !== "default") {
				expect(profile.homeWallpaper, `${id}/${mode} should define atmospheric homeWallpaper`).toBeTruthy();
			}
		}
	});

	test("every built-in SVG wallpaper passes strict sanitization, blocks scripts/http fetches, and honors reduced motion", () => {
		let checked = 0;
		for (const { id, mode } of collectPresetModes()) {
			const profile = getBuiltinThemeProfile(id, mode);
			for (const surface of [profile.homeWallpaper, profile.chatWallpaper]) {
				if (!surface) continue;
				const svg = decodeSvgDataUrl(surface.dataUrl);
				const sanitized = sanitizeWallpaperSvg(svg);
				expect(sanitized.ok, `${id}/${mode} failed sanitizeWallpaperSvg: ${JSON.stringify(sanitized)}`).toBe(true);
				expect(svg.toLowerCase()).not.toContain("<script");
				const withoutNs = svg.replaceAll('xmlns="http://www.w3.org/2000/svg"', "");
				expect(withoutNs).not.toMatch(/https?:\/\//i);
				if (svg.includes("@keyframes")) {
					expect(svg, `${id}/${mode} animated SVG missing prefers-reduced-motion`).toContain(
						"@media (prefers-reduced-motion: reduce)",
					);
				}
				checked++;
			}
		}
		// 16 non-default light + 16 non-default dark + 2 chat wallpapers (default-animated light/dark) = 34
		expect(checked).toBe(34);
	});
});
