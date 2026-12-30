#!/usr/bin/env bun
/**
 * Standalone MusePi GUI theme validator (zero workspace dependencies).
 *
 * Runs cleanly from both a source checkout and a staged desktop release tree:
 *   bun run <skill-dir>/scripts/validate-theme.ts <path/to/theme.jsonc>
 */
import * as fs from "node:fs";
import * as path from "node:path";

const MAX_THEME_FILE_BYTES = 64 * 1024;
const MAX_SVG_BYTES = 512 * 1024;
const MAX_RASTER_BYTES = 4 * 1024 * 1024;
const WALLPAPER_SURFACES = ["home", "chat", "chatColumn"] as const;
const SAFE_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const HEX6_RE = /^#[0-9a-f]{6}$/i;
const HEX3_RE = /^#[0-9a-f]{3}$/i;
const SYNTAX_KEYS = [
	"comment",
	"keyword",
	"function",
	"variable",
	"string",
	"number",
	"type",
	"operator",
	"punctuation",
	"codeBg",
	"codeFg",
	"className",
	"constant",
	"builtin",
	"property",
	"tag",
	"attrName",
	"attrValue",
	"regex",
] as const;

const RESERVED_THEME_IDS = new Set([
	"default",
	"warm",
	"cool",
	"midnight",
	"graphite",
	"anthro",
	"openchamber",
	"catppuccin",
	"nord",
	"tokyonight",
	"aura",
	"ayu",
	"dracula",
	"gruvbox",
	"kanagawa",
	"monokai",
	"solarized",
	"vesper",
	"plugin",
]);

function stripJsonc(raw: string): string {
	let out = "";
	let inString = false;
	for (let i = 0; i < raw.length; i++) {
		const ch = raw[i]!;
		if (inString) {
			out += ch;
			if (ch === "\\" && i + 1 < raw.length) {
				out += raw[i + 1]!;
				i++;
				continue;
			}
			if (ch === '"') inString = false;
			continue;
		}
		if (ch === '"') {
			inString = true;
			out += ch;
			continue;
		}
		if (ch === "/" && raw[i + 1] === "/") {
			i += 2;
			while (i < raw.length && raw[i] !== "\n" && raw[i] !== "\r") i++;
			continue;
		}
		if (ch === "/" && raw[i + 1] === "*") {
			i += 2;
			while (i < raw.length && !(raw[i] === "*" && raw[i + 1] === "/")) i++;
			i++;
			continue;
		}
		out += ch;
	}
	let cleaned = "";
	inString = false;
	for (let i = 0; i < out.length; i++) {
		const ch = out[i]!;
		if (inString) {
			cleaned += ch;
			if (ch === "\\" && i + 1 < out.length) {
				cleaned += out[i + 1]!;
				i++;
				continue;
			}
			if (ch === '"') inString = false;
			continue;
		}
		if (ch === '"') {
			inString = true;
			cleaned += ch;
			continue;
		}
		if (ch === ",") {
			let k = i + 1;
			while (k < out.length && /\s/.test(out[k]!)) k++;
			if (out[k] === "}" || out[k] === "]") continue;
		}
		cleaned += ch;
	}
	return cleaned;
}

function normalizeHex(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const trimmed = value.trim().toLowerCase();
	if (HEX6_RE.test(trimmed)) return trimmed;
	if (HEX3_RE.test(trimmed)) {
		const [, r, g, b] = trimmed;
		return `#${r}${r}${g}${g}${b}${b}`;
	}
	return null;
}

function srgbToLinear(channel: number): number {
	const c = channel / 255;
	return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number {
	const r = Number.parseInt(hex.slice(1, 3), 16);
	const g = Number.parseInt(hex.slice(3, 5), 16);
	const b = Number.parseInt(hex.slice(5, 7), 16);
	return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
}

function contrastRatio(a: string, b: string): number {
	const l1 = luminance(a);
	const l2 = luminance(b);
	const hi = Math.max(l1, l2);
	const lo = Math.min(l1, l2);
	return (hi + 0.05) / (lo + 0.05);
}

function isSafeRelativeAssetPath(raw: string): boolean {
	if (!raw || raw.includes("\0")) return false;
	if (raw.includes("://") || raw.includes("\\") || raw.startsWith("/")) return false;
	if (path.isAbsolute(raw) || path.win32.isAbsolute(raw) || /^[A-Za-z]:/.test(raw)) return false;
	return raw.split("/").every(part => part !== "" && part !== "." && part !== "..");
}

function detectRasterMime(buf: Buffer, ext: string): boolean {
	if (ext === ".png") {
		return (
			buf.length >= 8 &&
			buf[0] === 0x89 &&
			buf[1] === 0x50 &&
			buf[2] === 0x4e &&
			buf[3] === 0x47 &&
			buf[4] === 0x0d &&
			buf[5] === 0x0a &&
			buf[6] === 0x1a &&
			buf[7] === 0x0a
		);
	}
	if (ext === ".jpg" || ext === ".jpeg") {
		return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
	}
	if (ext === ".webp") {
		return (
			buf.length >= 12 &&
			buf.subarray(0, 4).toString("ascii") === "RIFF" &&
			buf.subarray(8, 12).toString("ascii") === "WEBP"
		);
	}
	return false;
}

function resolveThemeBundleRoot(themeFile: string): string {
	const dir = path.dirname(themeFile);
	if (path.basename(dir).toLowerCase() === "themes") {
		return path.dirname(dir);
	}
	return dir;
}

function validateSvgText(svg: string, surface: string, errors: string[], warnings: string[]): void {
	if (/<!\s*(?:doctype|entity)\b/i.test(svg)) {
		errors.push(`wallpapers.${surface}: SVG must not contain <!DOCTYPE> or <!ENTITY>`);
	}
	if (!/<svg[\s>]/i.test(svg)) {
		errors.push(`wallpapers.${surface}: file does not contain an <svg> root element`);
	}
	if (/<\s*(?:script|foreignobject|iframe|object|embed)\b/i.test(svg)) {
		errors.push(
			`wallpapers.${surface}: SVG contains forbidden active element (<script>/<foreignObject>/<iframe>/<object>/<embed>)`,
		);
	}
	if (/\son[a-z]+\s*=/i.test(svg)) {
		errors.push(`wallpapers.${surface}: SVG contains forbidden event handler attribute (on*=)`);
	}
	if (/(?:javascript|vbscript):/i.test(svg)) {
		errors.push(`wallpapers.${surface}: SVG contains forbidden script URL scheme`);
	}
	if (/@import\b/i.test(svg)) {
		errors.push(`wallpapers.${surface}: SVG contains forbidden @import directive`);
	}
	if (/expression\s*\(/i.test(svg)) {
		errors.push(`wallpapers.${surface}: SVG contains forbidden expression()`);
	}
	for (const match of svg.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
		const styleBody = match[1] ?? "";
		if (/url\s*\(/i.test(styleBody)) {
			errors.push(`wallpapers.${surface}: SVG <style> must not contain url(...)`);
		}
		if (/@keyframes\b/i.test(styleBody) && !/prefers-reduced-motion/i.test(styleBody)) {
			warnings.push(
				`wallpapers.${surface}: animated SVG <style> should include @media (prefers-reduced-motion: reduce)`,
			);
		}
	}
	for (const match of svg.matchAll(/\s(?:href|xlink:href)\s*=\s*["']([^"']*)["']/gi)) {
		const target = (match[1] ?? "").trim();
		if (target && !target.startsWith("#")) {
			errors.push(`wallpapers.${surface}: SVG href must be a local #id reference (got "${target}")`);
		}
	}
}

export interface ThemeValidationResult {
	errors: string[];
	warnings: string[];
}

export function validateThemeFile(filePath: string): ThemeValidationResult {
	const errors: string[] = [];
	const warnings: string[] = [];
	const resolved = path.resolve(filePath);

	let stat: fs.Stats;
	try {
		stat = fs.lstatSync(resolved);
	} catch {
		return { errors: [`Theme file not found: ${resolved}`], warnings };
	}
	if (!stat.isFile() || stat.isSymbolicLink()) {
		return { errors: [`Theme path must be a regular file (not a symlink or directory): ${resolved}`], warnings };
	}
	if (stat.size > MAX_THEME_FILE_BYTES) {
		errors.push(`Theme file exceeds 64 KiB limit (${stat.size} bytes)`);
	}

	let parsed: Record<string, unknown>;
	try {
		const raw = fs.readFileSync(resolved, "utf8");
		const source = raw.startsWith("\ufeff") ? raw.slice(1) : raw;
		const value: unknown = JSON.parse(stripJsonc(source));
		if (typeof value !== "object" || value === null || Array.isArray(value)) {
			return { errors: ["Theme JSONC root must be an object"], warnings };
		}
		parsed = value as Record<string, unknown>;
	} catch (err) {
		return { errors: [`Invalid JSONC: ${err instanceof Error ? err.message : String(err)}`], warnings };
	}

	const id = typeof parsed.id === "string" ? parsed.id.trim() : "";
	if (!id || !SAFE_ID_RE.test(id)) {
		errors.push(`Missing or invalid "id" (expected 1-64 chars matching ${SAFE_ID_RE.source})`);
	} else if (RESERVED_THEME_IDS.has(id.toLowerCase())) {
		errors.push(`Reserved built-in theme id "${id}" cannot be reused`);
	}

	const label = typeof parsed.label === "string" ? parsed.label.trim() : "";
	const name = typeof parsed.name === "string" ? parsed.name.trim() : "";
	if (!label && !name) {
		errors.push(`Missing "label" (display name shown in Settings -> Appearance)`);
	}

	if (parsed.mode !== "dark" && parsed.mode !== "light") {
		errors.push(`"mode" must be "dark" or "light"`);
	}

	const seeds =
		typeof parsed.seeds === "object" && parsed.seeds !== null && !Array.isArray(parsed.seeds)
			? (parsed.seeds as Record<string, unknown>)
			: null;
	if (!seeds) {
		errors.push(`Missing "seeds" object`);
	} else {
		const bg = normalizeHex(seeds.background);
		const fg = normalizeHex(seeds.foreground);
		const primary = normalizeHex(seeds.primary);
		const card = seeds.card !== undefined ? normalizeHex(seeds.card) : null;

		if (!bg) errors.push(`"seeds.background" must be an opaque #rrggbb hex color`);
		if (!fg) errors.push(`"seeds.foreground" must be an opaque #rrggbb hex color`);
		if (!primary) errors.push(`"seeds.primary" must be an opaque #rrggbb hex color`);

		if (bg && fg) {
			const ratio = contrastRatio(fg, bg);
			if (ratio < 4.5) {
				errors.push(
					`Low contrast: seeds.foreground on seeds.background is ${ratio.toFixed(2)}:1 (require >= 4.5:1)`,
				);
			}
		}
		if (card && fg) {
			const ratio = contrastRatio(fg, card);
			if (ratio < 4.5) {
				errors.push(`Low contrast: seeds.foreground on seeds.card is ${ratio.toFixed(2)}:1 (require >= 4.5:1)`);
			}
		}
		if (bg && primary) {
			const ratio = contrastRatio(primary, bg);
			if (ratio < 3.0) {
				warnings.push(
					`Low accent contrast: seeds.primary on seeds.background is ${ratio.toFixed(2)}:1 (recommended >= 3.0:1)`,
				);
			}
		}
	}

	if (parsed.syntax !== undefined) {
		if (typeof parsed.syntax !== "object" || parsed.syntax === null || Array.isArray(parsed.syntax)) {
			errors.push(`"syntax" must be an object when provided`);
		} else {
			const syntax = parsed.syntax as Record<string, unknown>;
			for (const key of SYNTAX_KEYS) {
				if (syntax[key] !== undefined && !normalizeHex(syntax[key])) {
					errors.push(`"syntax.${key}" must be an opaque #rrggbb hex color`);
				}
			}
		}
	}

	if (parsed.wallpapers !== undefined) {
		if (typeof parsed.wallpapers !== "object" || parsed.wallpapers === null || Array.isArray(parsed.wallpapers)) {
			errors.push(`"wallpapers" must be an object when provided`);
		} else {
			const wallpapers = parsed.wallpapers as Record<string, unknown>;
			const bundleRoot = fs.realpathSync(resolveThemeBundleRoot(resolved));
			for (const surface of WALLPAPER_SURFACES) {
				const rawSpec = wallpapers[surface];
				if (rawSpec === undefined) continue;
				if (typeof rawSpec !== "object" || rawSpec === null || Array.isArray(rawSpec)) {
					errors.push(`wallpapers.${surface} must be an object { src, rendering?, opacity? }`);
					continue;
				}
				const spec = rawSpec as Record<string, unknown>;
				const src = typeof spec.src === "string" ? spec.src.trim() : "";
				if (!isSafeRelativeAssetPath(src)) {
					errors.push(`wallpapers.${surface}: invalid relative path "${src}"`);
					continue;
				}
				const abs = path.resolve(bundleRoot, src);
				let assetStat: fs.Stats;
				let assetReal: string;
				try {
					assetStat = fs.lstatSync(abs);
					assetReal = fs.realpathSync(abs);
				} catch {
					errors.push(`wallpapers.${surface}: missing asset "${src}"`);
					continue;
				}
				if (!assetStat.isFile()) {
					errors.push(`wallpapers.${surface}: asset is not a regular file`);
					continue;
				}
				if (assetReal !== bundleRoot && !assetReal.startsWith(bundleRoot + path.sep)) {
					errors.push(`wallpapers.${surface}: asset path escapes theme bundle directory`);
					continue;
				}
				const ext = path.extname(assetReal).toLowerCase();
				if (ext === ".gif") {
					errors.push(`wallpapers.${surface}: .gif wallpapers are not supported`);
					continue;
				}
				if (ext === ".svg") {
					if (assetStat.size > MAX_SVG_BYTES) {
						errors.push(`wallpapers.${surface}: SVG exceeds 512 KiB limit (${assetStat.size} bytes)`);
						continue;
					}
					validateSvgText(fs.readFileSync(assetReal, "utf8"), surface, errors, warnings);
				} else if (ext === ".png" || ext === ".jpg" || ext === ".jpeg" || ext === ".webp") {
					if (assetStat.size > MAX_RASTER_BYTES) {
						errors.push(`wallpapers.${surface}: raster exceeds 4 MiB limit (${assetStat.size} bytes)`);
						continue;
					}
					const buf = fs.readFileSync(assetReal);
					if (!detectRasterMime(buf, ext)) {
						errors.push(`wallpapers.${surface}: invalid image signature for ${ext}`);
					}
				} else {
					errors.push(`wallpapers.${surface}: unsupported extension "${ext}"`);
				}
			}
		}
	}

	return { errors, warnings };
}

function main(): void {
	const target = process.argv[2];
	if (!target) {
		process.stderr.write("Usage: bun run validate-theme.ts <path/to/theme.jsonc>\n");
		process.exit(1);
	}
	const { errors, warnings } = validateThemeFile(target);
	for (const warning of warnings) {
		process.stdout.write(`WARN: ${warning}\n`);
	}
	if (errors.length > 0) {
		for (const error of errors) {
			process.stderr.write(`ERROR: ${error}\n`);
		}
		process.exit(1);
	}
	process.stdout.write(`OK: ${path.resolve(target)}\n`);
}

if (import.meta.main) {
	main();
}
