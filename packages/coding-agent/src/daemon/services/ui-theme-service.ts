/**
 * UiThemeService — declarative GUI theme plugin discovery, security validation,
 * import/export persistence, and live reload broadcasting.
 *
 * Seam:
 * - Input: RPCs `themes.list`, `themes.import`, `themes.remove`; scans:
 *   1. Enabled plugins under `getPluginsDir()` (both Antigravity layout
 *      `plugin.json` + `themes/*.json` + `assets/*` and MusePi package layout
 *      `package.json` `musepi.themes`), plus `node_modules/*` packages that
 *      explicitly declare `musepi.themes`.
 *   2. Standalone user GUI themes under `<agentDir>/themes/gui/*.json` (and
 *      nested bundle folders `<agentDir>/themes/gui/<dir>/themes/*.json`).
 * - Output: `{ themes, errors }` with sanitized SVG / magic-byte-verified
 *   raster data URLs. Never executes JS, never switches the active theme, and
 *   isolates per-file/per-surface errors so one bad file cannot break the list.
 * - Lifecycle: cached snapshot invalidated on `invalidate()`, imports, removes,
 *   and daemon HMR reloads (`themes.changed` event fanout).
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { getAgentDir, getPluginsDir, logger } from "@musepi/pi-utils";
import { SVG_MAX_BYTES_SINGLE, sanitizeWallpaperSvg, svgDataUrl } from "@musepi/pi-utils/svg-sanitize";
import {
	normalizeSyntaxTokens,
	normalizeThemeMode,
	normalizeThemeSeeds,
	parseThemeJsonc,
	parseWallpaperSpec,
	RESERVED_THEME_IDS,
	RESERVED_THEME_LABELS,
	type ResolvedPluginTheme,
	type ResolvedThemeWallpapers,
	type ResolvedWallpaperSurface,
	type ThemeLoadError,
	type ThemeMode,
	type ThemeSeeds,
	type ThemeSwatches,
	type WallpaperSurfaceName,
} from "@musepi/pi-utils/ui-theme-schema";
import type { Settings } from "../../config/settings";
import type { DaemonService } from "./types";

const MAX_THEME_FILE_BYTES = 64 * 1024;
const MAX_THEMES_PER_PLUGIN = 32;
const MAX_RASTER_BYTES = 4 * 1024 * 1024;
const WALLPAPER_SURFACES: readonly WallpaperSurfaceName[] = ["home", "chat", "chatColumn"] as const;
const SAFE_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const WINDOWS_RESERVED_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const MODE_FALLBACK_SWATCHES: Record<ThemeMode, ThemeSwatches> = {
	dark: { bg: "#181715", card: "#22201d", fg: "#ede7db", accent: "#d9a441" },
	light: { bg: "#faf8f5", card: "#ffffff", fg: "#2b2118", accent: "#9e6b1e" },
};

export interface UiThemeServiceDeps {
	pluginsDir?(): string;
	agentDir?(): string;
	settings?(): Settings | null;
	onChanged?(): void;
	/** Active Cordis plugin themes (`ctx.ui.theme` / `registerUiTheme`). */
	cordisThemes?(): Promise<UiThemeListResult>;
}

export interface UiThemeListResult {
	themes: ResolvedPluginTheme[];
	errors: ThemeLoadError[];
}

interface DiscoveredBundle {
	pluginId: string;
	pluginName: string;
	rootDir: string;
	source: "plugin" | "user";
	themeFiles: string[];
}

function isContained(rootReal: string, targetReal: string): boolean {
	return targetReal === rootReal || targetReal.startsWith(rootReal + path.sep);
}

export function sanitizeThemeSlug(raw: string): string {
	const cleaned = raw
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9._-]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 64);
	if (!cleaned || !SAFE_ID_RE.test(cleaned) || WINDOWS_RESERVED_RE.test(cleaned)) {
		return "custom-theme";
	}
	return cleaned;
}

const sanitizeSlug = sanitizeThemeSlug;

function isSafeRelativeAssetPath(raw: string): boolean {
	if (!raw || raw.includes("\0")) return false;
	if (raw.includes("://") || raw.includes("\\") || raw.startsWith("/")) return false;
	if (path.isAbsolute(raw) || path.win32.isAbsolute(raw)) return false;
	if (/^[A-Za-z]:/.test(raw)) return false;
	const parts = raw.split("/");
	return parts.every(part => part !== "" && part !== "." && part !== "..");
}

function detectRasterMime(buf: Buffer, ext: string): { mime: string; extMatch: boolean } | null {
	const isPng =
		buf.length >= 8 &&
		buf[0] === 0x89 &&
		buf[1] === 0x50 &&
		buf[2] === 0x4e &&
		buf[3] === 0x47 &&
		buf[4] === 0x0d &&
		buf[5] === 0x0a &&
		buf[6] === 0x1a &&
		buf[7] === 0x0a;
	const isJpeg = buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
	const isWebp =
		buf.length >= 12 &&
		buf.subarray(0, 4).toString("ascii") === "RIFF" &&
		buf.subarray(8, 12).toString("ascii") === "WEBP";
	if (ext === ".png") return isPng ? { mime: "image/png", extMatch: true } : null;
	if (ext === ".jpg" || ext === ".jpeg") return isJpeg ? { mime: "image/jpeg", extMatch: true } : null;
	if (ext === ".webp") return isWebp ? { mime: "image/webp", extMatch: true } : null;
	return null;
}

function isJsonThemeFile(name: string): boolean {
	const lower = name.toLowerCase();
	return lower.endsWith(".json") || lower.endsWith(".jsonc");
}

function stemOfThemeFile(filePath: string): string {
	return path.basename(filePath).replace(/\.jsonc?$/i, "");
}

function readJsonObject(filePath: string): Record<string, unknown> | null {
	try {
		const stat = fs.lstatSync(filePath);
		if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_THEME_FILE_BYTES) return null;
		return parseThemeJsonc(fs.readFileSync(filePath, "utf8"));
	} catch {
		return null;
	}
}

function listThemeFilesInDir(dirPath: string): string[] {
	try {
		const stat = fs.lstatSync(dirPath);
		if (!stat.isDirectory() || stat.isSymbolicLink()) return [];
		return fs
			.readdirSync(dirPath)
			.filter(isJsonThemeFile)
			.sort((a, b) => a.localeCompare(b))
			.map(name => path.join(dirPath, name));
	} catch {
		return [];
	}
}

export function fallbackThemeSwatches(seeds: ThemeSeeds, mode: ThemeMode): ThemeSwatches {
	const base = MODE_FALLBACK_SWATCHES[mode];
	const bg = seeds.background ?? base.bg;
	const card = seeds.card && /^#[0-9a-f]{6}$/i.test(seeds.card) ? seeds.card : base.card;
	const fg = seeds.foreground ?? base.fg;
	const accent = seeds.primary ?? base.accent;
	return { bg, card, fg, accent };
}

const fallbackSwatches = fallbackThemeSwatches;

export function resolveWallpaperSurface(
	rootReal: string,
	rawSpec: unknown,
	surface: WallpaperSurfaceName,
	source: string,
	file: string,
	errors: ThemeLoadError[],
): ResolvedWallpaperSurface | undefined {
	const spec = parseWallpaperSpec(rawSpec);
	if (!spec) return undefined;
	if (!isSafeRelativeAssetPath(spec.src)) {
		errors.push({ source, file, error: `wallpaper.${surface}: invalid relative path "${spec.src}"` });
		return undefined;
	}
	const abs = path.resolve(rootReal, spec.src);
	let real: string;
	let stat: fs.Stats;
	try {
		stat = fs.lstatSync(abs);
		if (!stat.isFile()) {
			errors.push({ source, file, error: `wallpaper.${surface}: asset is not a regular file` });
			return undefined;
		}
		real = fs.realpathSync(abs);
	} catch {
		errors.push({ source, file, error: `wallpaper.${surface}: missing asset "${spec.src}"` });
		return undefined;
	}
	if (!isContained(rootReal, real)) {
		errors.push({ source, file, error: `wallpaper.${surface}: path escapes plugin directory` });
		return undefined;
	}
	const ext = path.extname(real).toLowerCase();
	if (ext === ".gif") {
		errors.push({ source, file, error: `wallpaper.${surface}: .gif wallpapers are not supported` });
		return undefined;
	}
	if (ext === ".svg") {
		if (stat.size > SVG_MAX_BYTES_SINGLE) {
			errors.push({ source, file, error: `wallpaper.${surface}: SVG exceeds 512 KiB limit` });
			return undefined;
		}
		const text = fs.readFileSync(real, "utf8");
		const sanitized = sanitizeWallpaperSvg(text);
		if (!sanitized.ok) {
			errors.push({ source, file, error: `wallpaper.${surface}: rejected SVG (${sanitized.error})` });
			return undefined;
		}
		return {
			dataUrl: svgDataUrl(sanitized.svg),
			rendering: spec.rendering ?? "auto",
			opacity: spec.opacity ?? 1,
			kind: "svg",
		};
	}
	if (ext === ".png" || ext === ".jpg" || ext === ".jpeg" || ext === ".webp") {
		if (stat.size > MAX_RASTER_BYTES) {
			errors.push({ source, file, error: `wallpaper.${surface}: raster exceeds 4 MiB limit` });
			return undefined;
		}
		const buf = fs.readFileSync(real);
		const detected = detectRasterMime(buf, ext);
		if (!detected) {
			errors.push({ source, file, error: `wallpaper.${surface}: invalid image signature for ${ext}` });
			return undefined;
		}
		return {
			dataUrl: `data:${detected.mime};base64,${buf.toString("base64")}`,
			rendering: spec.rendering ?? "auto",
			opacity: spec.opacity ?? 1,
			kind: "raster",
		};
	}
	errors.push({ source, file, error: `wallpaper.${surface}: unsupported extension "${ext}"` });
	return undefined;
}

function readDisabledPlugins(settings: Settings | null): Set<string> {
	const disabled = new Set<string>();
	if (!settings) return disabled;
	try {
		const raw = (settings.get as (key: string) => unknown)("disabledExtensions");
		if (Array.isArray(raw)) {
			for (const item of raw) {
				if (typeof item === "string" && item.trim()) disabled.add(item.trim().toLowerCase());
			}
		}
	} catch {
		// settings lookup optional
	}
	return disabled;
}

function readInstalledPluginDisabledMap(pluginsDir: string): Set<string> {
	const disabled = new Set<string>();
	const regPath = path.join(pluginsDir, "installed_plugins.json");
	const reg = readJsonObject(regPath);
	if (!reg || typeof reg.plugins !== "object" || reg.plugins === null) return disabled;
	for (const [id, entries] of Object.entries(reg.plugins as Record<string, unknown>)) {
		if (
			Array.isArray(entries) &&
			entries.length > 0 &&
			entries.every(e => (e as { enabled?: boolean })?.enabled === false)
		) {
			disabled.add(id.toLowerCase());
		}
	}
	return disabled;
}

function resolveDeclaredThemeFiles(pkgRoot: string, rawDecl: unknown): string[] {
	if (typeof rawDecl === "string" && isSafeRelativeAssetPath(rawDecl)) {
		const abs = path.resolve(pkgRoot, rawDecl);
		try {
			const stat = fs.lstatSync(abs);
			if (stat.isDirectory()) return listThemeFilesInDir(abs);
			if (stat.isFile() && isJsonThemeFile(abs)) return [abs];
		} catch {
			return [];
		}
	}
	if (Array.isArray(rawDecl)) {
		const files: string[] = [];
		for (const item of rawDecl) {
			if (typeof item !== "string" || !isSafeRelativeAssetPath(item)) continue;
			const abs = path.resolve(pkgRoot, item);
			try {
				const stat = fs.lstatSync(abs);
				if (stat.isFile() && isJsonThemeFile(abs)) files.push(abs);
				else if (stat.isDirectory()) files.push(...listThemeFilesInDir(abs));
			} catch {
				// skip missing entry
			}
		}
		return files;
	}
	return [];
}

function inspectPluginDirectory(
	dir: string,
	source: "plugin" | "user",
	requireExplicitDecl: boolean,
): DiscoveredBundle | null {
	let stat: fs.Stats;
	try {
		stat = fs.lstatSync(dir);
	} catch {
		return null;
	}
	if (!stat.isDirectory() || stat.isSymbolicLink()) return null;
	const dirName = path.basename(dir);
	const pluginJson = readJsonObject(path.join(dir, "plugin.json"));
	const packageJson = readJsonObject(path.join(dir, "package.json"));
	const musepiField =
		packageJson && typeof packageJson.musepi === "object" && packageJson.musepi !== null
			? (packageJson.musepi as Record<string, unknown>)
			: null;
	const declaredThemes = musepiField?.themes;
	if (requireExplicitDecl && declaredThemes === undefined && !pluginJson) return null;

	const themeFiles =
		declaredThemes !== undefined
			? resolveDeclaredThemeFiles(dir, declaredThemes)
			: listThemeFilesInDir(path.join(dir, "themes"));
	if (themeFiles.length === 0) return null;

	const pluginId = sanitizeSlug(
		(typeof pluginJson?.name === "string" && pluginJson.name) ||
			(typeof packageJson?.name === "string" && packageJson.name) ||
			dirName,
	);
	const pluginName =
		(typeof musepiField?.label === "string" && musepiField.label.trim()) ||
		(typeof pluginJson?.name === "string" && pluginJson.name.trim()) ||
		(typeof packageJson?.name === "string" && packageJson.name.trim()) ||
		dirName;
	return { pluginId, pluginName, rootDir: dir, source, themeFiles };
}

export function isReservedThemeName(rawId: string, label: string): boolean {
	if (RESERVED_THEME_IDS.has(rawId.trim().toLowerCase())) return true;
	return RESERVED_THEME_LABELS.has(label.trim().toLowerCase());
}

const isReservedTheme = isReservedThemeName;

export class UiThemeService implements DaemonService {
	readonly key = "ui-themes";
	readonly routes = {
		"themes.list": "list",
		"themes.import": "importTheme",
		"themes.remove": "removeTheme",
	} as const;

	#cache: UiThemeListResult | null = null;
	readonly #deps: UiThemeServiceDeps;

	constructor(deps: UiThemeServiceDeps = {}) {
		this.#deps = deps;
	}

	#pluginsDir(): string {
		return this.#deps.pluginsDir?.() ?? getPluginsDir();
	}

	#userGuiThemesDir(): string {
		return path.join(this.#deps.agentDir?.() ?? getAgentDir(), "themes", "gui");
	}

	invalidate(): void {
		this.#cache = null;
	}

	#discoverBundles(disabled: Set<string>): DiscoveredBundle[] {
		const bundles: DiscoveredBundle[] = [];
		const pluginsDir = this.#pluginsDir();
		const disabledInstalled = readInstalledPluginDisabledMap(pluginsDir);
		const isDisabled = (name: string): boolean => {
			const lower = name.toLowerCase();
			return disabled.has(lower) || disabledInstalled.has(lower);
		};

		// 1. Direct plugin directories under pluginsDir (Antigravity & local link layout).
		try {
			const entries = fs
				.readdirSync(pluginsDir, { withFileTypes: true })
				.sort((a, b) => a.name.localeCompare(b.name));
			for (const entry of entries) {
				if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
				if (entry.name === "node_modules" || entry.name === "cache") continue;
				if (isDisabled(entry.name)) continue;
				const bundle = inspectPluginDirectory(path.join(pluginsDir, entry.name), "plugin", false);
				if (bundle && !isDisabled(bundle.pluginId) && !isDisabled(bundle.pluginName)) {
					bundles.push(bundle);
				}
			}
		} catch {
			// pluginsDir may not exist yet
		}

		// 2. Installed npm/bun packages under pluginsDir/node_modules with explicit `musepi.themes`.
		const nodeModulesDir = path.join(pluginsDir, "node_modules");
		try {
			const entries = fs
				.readdirSync(nodeModulesDir, { withFileTypes: true })
				.sort((a, b) => a.name.localeCompare(b.name));
			for (const entry of entries) {
				if (entry.name.startsWith(".")) continue;
				if (entry.name.startsWith("@") && entry.isDirectory()) {
					const scopeDir = path.join(nodeModulesDir, entry.name);
					for (const child of fs
						.readdirSync(scopeDir, { withFileTypes: true })
						.sort((a, b) => a.name.localeCompare(b.name))) {
						if (!child.isDirectory()) continue;
						const scopedName = `${entry.name}/${child.name}`;
						if (isDisabled(scopedName)) continue;
						const bundle = inspectPluginDirectory(path.join(scopeDir, child.name), "plugin", true);
						if (bundle) bundles.push(bundle);
					}
					continue;
				}
				if (!entry.isDirectory() || isDisabled(entry.name)) continue;
				const bundle = inspectPluginDirectory(path.join(nodeModulesDir, entry.name), "plugin", true);
				if (bundle) bundles.push(bundle);
			}
		} catch {
			// node_modules may not exist
		}

		// 3. Standalone user GUI themes under <agentDir>/themes/gui/.
		const userDir = this.#userGuiThemesDir();
		const topFiles = listThemeFilesInDir(userDir);
		if (topFiles.length > 0) {
			bundles.push({
				pluginId: "user",
				pluginName: "User Themes",
				rootDir: userDir,
				source: "user",
				themeFiles: topFiles,
			});
		}
		try {
			const entries = fs.readdirSync(userDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
			for (const entry of entries) {
				if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
				const bundle = inspectPluginDirectory(path.join(userDir, entry.name), "user", false);
				if (bundle) bundles.push(bundle);
			}
		} catch {
			// user GUI themes dir may not exist yet
		}

		return bundles;
	}

	#loadBundleThemes(bundle: DiscoveredBundle, errors: ThemeLoadError[]): ResolvedPluginTheme[] {
		let rootReal: string;
		try {
			rootReal = fs.realpathSync(bundle.rootDir);
		} catch {
			return [];
		}

		// Parse headers first so we can sort by id and enforce the 32-per-plugin cap.
		const candidates: Array<{ filePath: string; relFile: string; rawId: string; parsed: Record<string, unknown> }> =
			[];
		for (const filePath of bundle.themeFiles) {
			const relFile = path.relative(rootReal, filePath).replaceAll("\\", "/");
			let stat: fs.Stats;
			let realFile: string;
			try {
				stat = fs.lstatSync(filePath);
				if (!stat.isFile() || stat.isSymbolicLink()) {
					errors.push({ source: bundle.pluginName, file: relFile, error: "theme file must be a regular file" });
					continue;
				}
				realFile = fs.realpathSync(filePath);
			} catch {
				continue;
			}
			if (!isContained(rootReal, realFile)) {
				errors.push({ source: bundle.pluginName, file: relFile, error: "theme file escapes plugin directory" });
				continue;
			}
			if (stat.size > MAX_THEME_FILE_BYTES) {
				errors.push({ source: bundle.pluginName, file: relFile, error: "theme file exceeds 64 KiB limit" });
				continue;
			}
			const parsed = parseThemeJsonc(fs.readFileSync(realFile, "utf8"));
			if (!parsed) {
				errors.push({ source: bundle.pluginName, file: relFile, error: "invalid JSONC theme document" });
				continue;
			}
			const rawId =
				typeof parsed.id === "string" && parsed.id.trim()
					? sanitizeSlug(parsed.id)
					: sanitizeSlug(stemOfThemeFile(filePath));
			candidates.push({ filePath: realFile, relFile, rawId, parsed });
		}

		candidates.sort((a, b) => a.rawId.localeCompare(b.rawId) || a.relFile.localeCompare(b.relFile));

		const seenIds = new Set<string>();
		const loaded: ResolvedPluginTheme[] = [];
		for (const candidate of candidates) {
			if (loaded.length >= MAX_THEMES_PER_PLUGIN) {
				errors.push({
					source: bundle.pluginName,
					file: candidate.relFile,
					error: `exceeded ${MAX_THEMES_PER_PLUGIN} themes per plugin cap`,
				});
				break;
			}
			if (seenIds.has(candidate.rawId)) continue;
			seenIds.add(candidate.rawId);

			const label =
				typeof candidate.parsed.label === "string" && candidate.parsed.label.trim()
					? candidate.parsed.label.trim().slice(0, 64)
					: candidate.rawId;
			if (isReservedTheme(candidate.rawId, label)) {
				errors.push({
					source: bundle.pluginName,
					file: candidate.relFile,
					error: `reserved built-in theme name "${label}"`,
				});
				continue;
			}

			const mode = normalizeThemeMode(candidate.parsed.mode);
			const seeds = normalizeThemeSeeds(candidate.parsed.seeds);
			const syntax = normalizeSyntaxTokens(candidate.parsed.syntax);
			const description =
				typeof candidate.parsed.description === "string" && candidate.parsed.description.trim()
					? candidate.parsed.description.trim().slice(0, 240)
					: undefined;

			let wallpapers: ResolvedThemeWallpapers | undefined;
			if (
				typeof candidate.parsed.wallpapers === "object" &&
				candidate.parsed.wallpapers !== null &&
				!Array.isArray(candidate.parsed.wallpapers)
			) {
				const rawWallpapers = candidate.parsed.wallpapers as Record<string, unknown>;
				const resolved: ResolvedThemeWallpapers = {};
				for (const surface of WALLPAPER_SURFACES) {
					if (rawWallpapers[surface] === undefined) continue;
					const asset = resolveWallpaperSurface(
						rootReal,
						rawWallpapers[surface],
						surface,
						bundle.pluginName,
						candidate.relFile,
						errors,
					);
					if (asset) resolved[surface] = asset;
				}
				if (Object.keys(resolved).length > 0) wallpapers = resolved;
			}

			loaded.push({
				id: bundle.source === "user" ? `user:${candidate.rawId}` : `plugin:${bundle.pluginId}:${candidate.rawId}`,
				rawId: candidate.rawId,
				label,
				mode,
				source: bundle.source,
				pluginId: bundle.pluginId,
				pluginName: bundle.pluginName,
				...(description ? { description } : {}),
				seeds,
				...(syntax ? { syntax } : {}),
				...(wallpapers ? { wallpapers } : {}),
				swatches: fallbackSwatches(seeds, mode),
			});
		}
		return loaded;
	}

	/** Scan plugins + standalone user GUI themes (cached until invalidated). */
	scan(): UiThemeListResult {
		if (this.#cache) return this.#cache;
		const errors: ThemeLoadError[] = [];
		const disabled = readDisabledPlugins(this.#deps.settings?.() ?? null);
		const bundles = this.#discoverBundles(disabled);
		// Later enabled theme with identical (mode, label.toLowerCase()) replaces earlier one.
		const registry = new Map<string, ResolvedPluginTheme>();
		for (const bundle of bundles) {
			for (const theme of this.#loadBundleThemes(bundle, errors)) {
				const key = `${theme.mode}::${theme.label.toLowerCase()}`;
				registry.set(key, theme);
			}
		}
		const result: UiThemeListResult = {
			themes: [...registry.values()].sort((a, b) => a.label.localeCompare(b.label) || a.mode.localeCompare(b.mode)),
			errors,
		};
		this.#cache = result;
		return result;
	}

	/** RPC `themes.list`: merges Cordis plugin themes, declarative plugin packs, and user imports. */
	async list(params: { force?: unknown } = {}): Promise<UiThemeListResult> {
		if (params.force === true) this.invalidate();
		const declarative = this.scan();
		if (!this.#deps.cordisThemes) return declarative;
		let cordis: UiThemeListResult;
		try {
			cordis = await this.#deps.cordisThemes();
		} catch (error) {
			logger.warn("ui-theme: failed to collect Cordis plugin themes", { error: String(error) });
			return declarative;
		}
		if (cordis.themes.length === 0 && cordis.errors.length === 0) return declarative;
		const registry = new Map<string, ResolvedPluginTheme>();
		// Cordis plugin themes load first; later declarative/user packs with the same (mode, label) replace.
		for (const theme of cordis.themes) {
			registry.set(`${theme.mode}::${theme.label.toLowerCase()}`, theme);
		}
		for (const theme of declarative.themes) {
			registry.set(`${theme.mode}::${theme.label.toLowerCase()}`, theme);
		}
		return {
			themes: [...registry.values()].sort((a, b) => a.label.localeCompare(b.label) || a.mode.localeCompare(b.mode)),
			errors: [...cordis.errors, ...declarative.errors],
		};
	}

	/** RPC `themes.import`: validate and save a standalone JSONC theme into `<agentDir>/themes/gui/`. */
	importTheme(params: { filename?: unknown; content?: unknown; overwrite?: unknown }): {
		ok: boolean;
		theme?: ResolvedPluginTheme;
		error?: string;
	} {
		const content = params.content;
		if (typeof content !== "string" || !content.trim()) {
			return { ok: false, error: "Theme content is required" };
		}
		if (Buffer.byteLength(content, "utf8") > MAX_THEME_FILE_BYTES) {
			return { ok: false, error: "Theme file exceeds 64 KiB limit" };
		}
		const parsed = parseThemeJsonc(content);
		if (!parsed) {
			return { ok: false, error: "Invalid JSONC theme document" };
		}
		const fallbackName =
			typeof params.filename === "string" && params.filename.trim()
				? params.filename.replace(/\.jsonc?$/i, "")
				: "custom-theme";
		const rawId =
			typeof parsed.id === "string" && parsed.id.trim() ? sanitizeSlug(parsed.id) : sanitizeSlug(fallbackName);
		const label = typeof parsed.label === "string" && parsed.label.trim() ? parsed.label.trim().slice(0, 64) : rawId;
		if (isReservedTheme(rawId, label)) {
			return { ok: false, error: `Theme name "${label}" is reserved for a built-in theme` };
		}
		const mode = normalizeThemeMode(parsed.mode);
		const seeds = normalizeThemeSeeds(parsed.seeds);
		const syntax = normalizeSyntaxTokens(parsed.syntax);
		const description =
			typeof parsed.description === "string" && parsed.description.trim()
				? parsed.description.trim().slice(0, 240)
				: undefined;

		const userDir = this.#userGuiThemesDir();
		fs.mkdirSync(userDir, { recursive: true });
		const targetPath = path.join(userDir, `${rawId}.json`);
		if (!params.overwrite && fs.existsSync(targetPath)) {
			return { ok: false, error: `A user theme with id "${rawId}" already exists` };
		}
		const canonical = {
			id: rawId,
			label,
			mode,
			...(description ? { description } : {}),
			seeds,
			...(syntax ? { syntax } : {}),
		};
		fs.writeFileSync(targetPath, `${JSON.stringify(canonical, null, 2)}\n`, "utf8");
		this.invalidate();
		this.#deps.onChanged?.();

		const theme: ResolvedPluginTheme = {
			id: `user:${rawId}`,
			rawId,
			label,
			mode,
			source: "user",
			pluginId: "user",
			pluginName: "User Themes",
			...(description ? { description } : {}),
			seeds,
			...(syntax ? { syntax } : {}),
			swatches: fallbackSwatches(seeds, mode),
		};
		logger.info("ui-theme: imported user theme", { id: theme.id, label: theme.label, mode: theme.mode });
		return { ok: true, theme };
	}

	/** RPC `themes.remove`: remove a standalone user theme from `<agentDir>/themes/gui/`. */
	removeTheme(params: { id?: unknown }): { ok: boolean; error?: string } {
		if (typeof params.id !== "string" || !params.id.startsWith("user:")) {
			return { ok: false, error: "Only user-imported themes can be removed here" };
		}
		const rawId = sanitizeSlug(params.id.slice("user:".length));
		const userDir = this.#userGuiThemesDir();
		let userReal: string;
		try {
			userReal = fs.realpathSync(userDir);
		} catch {
			return { ok: false, error: "Theme not found" };
		}
		const candidates = [path.join(userDir, `${rawId}.json`), path.join(userDir, `${rawId}.jsonc`)];
		for (const filePath of candidates) {
			try {
				const stat = fs.lstatSync(filePath);
				if (!stat.isFile() || stat.isSymbolicLink()) continue;
				const real = fs.realpathSync(filePath);
				if (!isContained(userReal, real)) continue;
				fs.unlinkSync(real);
				this.invalidate();
				this.#deps.onChanged?.();
				return { ok: true };
			} catch {
				// try next extension
			}
		}
		return { ok: false, error: "Theme not found" };
	}
}
