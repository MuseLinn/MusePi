import { describe, expect, test } from "bun:test";
import chromaJs from "chroma-js";
import {
	buildExportableThemeJson,
	computeThemeSwatches,
	deriveThemeTokensFromSeeds,
	normalizeAlphaColor,
	normalizeOpaqueHex,
	normalizeSyntaxTokens,
	parseThemeJsonc,
} from "./theme-plugin";

describe("theme plugin JSONC parser", () => {
	test("strips line comments, block comments, and trailing commas while preserving URLs inside strings", () => {
		const raw = `{
			// single-line comment
			"id": "amber-noir", /* inline block */
			"label": "Amber Noir",
			"mode": "dark",
			"description": "Inspired by https://example.test/palette",
			"seeds": {
				"background": "#121014",
				"foreground": "#f4efe6",
				"primary": "#e2a84b",
			},
		}`;
		const parsed = parseThemeJsonc(raw);
		expect(parsed).not.toBeNull();
		expect(parsed?.id).toBe("amber-noir");
		expect(parsed?.description).toBe("Inspired by https://example.test/palette");
		expect((parsed?.seeds as Record<string, string> | undefined)?.primary).toBe("#e2a84b");
	});

	test("returns null for malformed JSONC or non-object roots", () => {
		expect(parseThemeJsonc("{ broken")).toBeNull();
		expect(parseThemeJsonc("[1, 2, 3]")).toBeNull();
		expect(parseThemeJsonc('"hello"')).toBeNull();
	});
});

describe("color and syntax token normalization", () => {
	test("expands 3-digit opaque hex and rejects alpha in opaque positions", () => {
		expect(normalizeOpaqueHex("#abc")).toBe("#aabbcc");
		expect(normalizeOpaqueHex("#1A2B3C")).toBe("#1a2b3c");
		expect(normalizeOpaqueHex("#11223344")).toBeNull();
		expect(normalizeOpaqueHex("url(https://evil.test/x)")).toBeNull();
	});

	test("allows alpha hex and safe oklch while blocking CSS injection", () => {
		expect(normalizeAlphaColor("#d9a44128")).toBe("#d9a44128");
		expect(normalizeAlphaColor("oklch(0.75 0.12 80 / 20%)")).toBe("oklch(0.75 0.12 80 / 20%)");
		expect(normalizeAlphaColor("url(https://evil.test/bg.png)")).toBeNull();
		expect(normalizeAlphaColor("#fff;background:red")).toBeNull();
	});

	test("maps Antigravity/Prism syntax keys without overriding native MusePi roles", () => {
		const syntax = normalizeSyntaxTokens({
			keyword: "#ff9900",
			tag: "#111111", // alias for keyword — native wins
			className: "#5ad8e6",
			constant: "#f2c14e",
			builtin: "#c792ea",
			property: "#82aaff",
			attrValue: "#a3be8c",
			codeBg: "#111317",
			codeFg: "#e6edf3",
		});
		expect(syntax).toEqual({
			keyword: "#ff9900",
			type: "#5ad8e6",
			number: "#f2c14e",
			function: "#c792ea",
			variable: "#82aaff",
			string: "#a3be8c",
			codeBg: "#111317",
			codeFg: "#e6edf3",
		});
	});
});

describe("deriveThemeTokensFromSeeds", () => {
	test("clamps low-contrast dark foreground seeds to WCAG AA on all derived surfaces", () => {
		const tokens = deriveThemeTokensFromSeeds(
			{
				background: "#1c1b22",
				foreground: "#3f3e4a", // intentionally poor contrast on dark bg
				primary: "#7aa2f7",
			},
			"dark",
			false,
		);
		const surfaces = [tokens["--bg"]!, tokens["--bg-raised"]!, tokens["--bg-inset"]!, tokens["--bg-overlay"]!];
		for (const surface of surfaces) {
			expect(chromaJs.contrast(tokens["--fg"]!, surface)).toBeGreaterThanOrEqual(4.5);
		}
		expect(chromaJs.contrast(tokens["--fg-muted"]!, tokens["--bg"]!)).toBeGreaterThanOrEqual(4.5);
		expect(chromaJs.contrast(tokens["--fg-faint"]!, tokens["--bg"]!)).toBeGreaterThanOrEqual(4.5);
		expect(tokens["--theme-accent"]).toMatch(/^oklch\(/);
		expect(tokens["--theme-home-glow"]).toBeTruthy();
	});

	test("applies strongContrast surface and border overrides", () => {
		const normal = deriveThemeTokensFromSeeds(
			{
				background: "#f8f7f3",
				foreground: "#22201d",
				primary: "#8a5a18",
				card: "#fefefd",
				cardStrong: "#ffffff",
				border: "#00000018",
				borderStrong: "#00000055",
			},
			"light",
			false,
		);
		const strong = deriveThemeTokensFromSeeds(
			{
				background: "#f8f7f3",
				foreground: "#22201d",
				primary: "#8a5a18",
				card: "#fefefd",
				cardStrong: "#ffffff",
				border: "#00000018",
				borderStrong: "#00000055",
			},
			"light",
			true,
		);
		expect(normal["--bg-raised"]).toBe("#fefefd");
		expect(strong["--bg-raised"]).toBe("#ffffff");
		expect(normal["--border"]).toBe("#00000018");
		expect(strong["--border"]).toBe("#00000055");
	});

	test("computes concrete swatches and produces re-parseable export JSON", () => {
		const swatches = computeThemeSwatches({ background: "#141820", primary: "#62b6cb" }, "dark");
		expect(swatches.bg).toBe("#141820");
		expect(swatches.accent).toBe("#62b6cb");
		const json = buildExportableThemeJson({
			id: "arctic-glass",
			label: "Arctic Glass",
			mode: "dark",
			seeds: { background: "#141820", foreground: "#e8eef2", primary: "#62b6cb" },
			syntax: { keyword: "#7ec8e3", string: "#9be5aa" },
		});
		const parsed = parseThemeJsonc(json);
		expect(parsed?.id).toBe("arctic-glass");
		expect(parsed?.label).toBe("Arctic Glass");
	});
});
