/**
 * CompanionDesignService — read-only discovery of agent-proposed companion
 * designs (W556).
 *
 * Seam:
 * - Input: `companion.designList` / `companion.designRead` RPCs and the
 *   `<agentDir>/companion-designs/<slug>/` staging directory that the bundled
 *   `companion-design` skill writes (`pet.json` + per-state SVG files).
 * - Output: validated design candidates with sanitized SVG data URLs (never
 *   raw untrusted bytes, never localStorage writes). Malformed entries are
 *   reported per slug in `errors` and skipped; one bad directory cannot fail
 *   the list.
 * - Lifecycle: stateless; every call re-scans the staging directory. The
 *   service never writes files and never applies a design — the settings page
 *   asks the user to try on / confirm / undo.
 *
 * Trust boundary: agent output is untrusted. Slugs are checked against the
 * directory-name contract (including Windows reserved device names), entries
 * and referenced files must be regular files (no symlinks) contained under
 * the design directory, sizes are bounded (manifest 32KB, per-state SVG 256KB,
 * package 1MB), and every SVG goes through the shared allowlist sanitizer.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { getAgentDir } from "@musepi/pi-utils";
import {
	SVG_MAX_BYTES_STATE,
	SVG_SET_STATES,
	type SvgSetState,
	sanitizeSvg,
	svgDataUrl,
} from "@musepi/pi-utils/svg-sanitize";
import type { DaemonService } from "./types";

export interface CompanionDesignView {
	id: string;
	name: string;
	description?: string;
	width: number;
	height: number;
	states: Record<string, string>;
	sourcePath: string;
	createdAt: number;
	updatedAt: number;
	provenance: { source: "agent"; id: string };
}

export interface CompanionDesignErrorView {
	id: string;
	error: string;
}

const DESIGNS_DIR = "companion-designs";
const MANIFEST_FILE = "pet.json";
const MAX_MANIFEST_BYTES = 32 * 1024;
const MAX_PACKAGE_BYTES = 1024 * 1024;
const MAX_SLUG_LENGTH = 64;
const MAX_DIMENSION = 2048;
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const ALLOWED_STATES = new Set<string>(SVG_SET_STATES);

/** Safe staging-directory slug (also validates Windows device-name clashes). */
export function isSafeCompanionDesignSlug(slug: unknown): slug is string {
	if (typeof slug !== "string") return false;
	if (slug.length === 0 || slug.length > MAX_SLUG_LENGTH) return false;
	if (!SLUG_RE.test(slug)) return false;
	return !WINDOWS_RESERVED.test(slug);
}

function isAllowedState(name: string): name is SvgSetState {
	return ALLOWED_STATES.has(name);
}

function isContained(rootReal: string, targetReal: string): boolean {
	return targetReal === rootReal || targetReal.startsWith(rootReal + path.sep);
}

function safeRelativeStatePath(dir: string, relative: string): string | null {
	if (relative === "" || relative.includes("\0")) return null;
	if (
		relative.includes("\\") ||
		relative.startsWith("/") ||
		path.isAbsolute(relative) ||
		path.win32.isAbsolute(relative)
	) {
		return null;
	}
	if (/^[A-Za-z]:/.test(relative)) return null;
	const segments = relative.split("/");
	if (segments.some(segment => segment === "" || segment === "." || segment === "..")) return null;
	const dirResolved = path.resolve(dir);
	const abs = path.resolve(dirResolved, relative);
	if (abs !== dirResolved && !abs.startsWith(dirResolved + path.sep)) return null;
	return abs;
}

type LoadResult = { ok: true; design: CompanionDesignView } | { ok: false; error: string };

export class CompanionDesignService implements DaemonService {
	readonly key = "companion-designs";
	readonly routes = {
		"companion.designList": "designList",
		"companion.designRead": "designRead",
	} as const;

	constructor(private readonly deps: { agentDir?: () => string } = {}) {}

	private root(): string {
		return path.join(this.deps.agentDir?.() ?? getAgentDir(), DESIGNS_DIR);
	}

	private loadDesign(slug: string): LoadResult {
		if (!isSafeCompanionDesignSlug(slug)) return { ok: false, error: "invalid-id" };
		const root = this.root();
		let rootReal: string;
		try {
			rootReal = fs.realpathSync(root);
		} catch {
			return { ok: false, error: "not-found" };
		}
		const dir = path.join(root, slug);
		let dirStat: fs.Stats;
		try {
			dirStat = fs.lstatSync(dir);
		} catch {
			return { ok: false, error: "not-found" };
		}
		if (dirStat.isSymbolicLink()) return { ok: false, error: "symlink" };
		if (!dirStat.isDirectory()) return { ok: false, error: "not-a-directory" };
		let dirReal: string;
		try {
			dirReal = fs.realpathSync(dir);
		} catch {
			return { ok: false, error: "not-found" };
		}
		if (!isContained(rootReal, dirReal)) return { ok: false, error: "path-escape" };

		// Manifest -----------------------------------------------------------------
		const manifestPath = path.join(dir, MANIFEST_FILE);
		let manifestStat: fs.Stats;
		try {
			manifestStat = fs.lstatSync(manifestPath);
		} catch {
			return { ok: false, error: "missing-manifest" };
		}
		if (manifestStat.isSymbolicLink()) return { ok: false, error: "symlink" };
		if (!manifestStat.isFile()) return { ok: false, error: "missing-manifest" };
		if (manifestStat.size > MAX_MANIFEST_BYTES) return { ok: false, error: "manifest-too-large" };
		let manifest: Record<string, unknown>;
		try {
			const parsed: unknown = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
			if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
				return { ok: false, error: "invalid-manifest" };
			}
			manifest = parsed as Record<string, unknown>;
		} catch {
			return { ok: false, error: "invalid-json" };
		}
		if (manifest.format !== "svgset") return { ok: false, error: "unsupported-format" };
		if (typeof manifest.id !== "string" || manifest.id !== slug) return { ok: false, error: "id-mismatch" };
		const name = typeof manifest.name === "string" ? manifest.name.trim() : "";
		if (!name || name.length > 80) return { ok: false, error: "invalid-name" };
		const description =
			typeof manifest.description === "string" && manifest.description.trim() !== ""
				? manifest.description.trim().slice(0, 300)
				: undefined;
		if (typeof manifest.states !== "object" || manifest.states === null || Array.isArray(manifest.states)) {
			return { ok: false, error: "invalid-states" };
		}
		const rawStates = manifest.states as Record<string, unknown>;
		if (typeof rawStates.idle !== "string" || rawStates.idle.trim() === "") {
			return { ok: false, error: "missing-idle" };
		}

		let manifestWidth: number | null = null;
		let manifestHeight: number | null = null;
		for (const [key, target] of [
			["width", (v: number) => (manifestWidth = v)],
			["height", (v: number) => (manifestHeight = v)],
		] as const) {
			const raw = manifest[key];
			if (raw === undefined) continue;
			if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0 || raw > MAX_DIMENSION) {
				return { ok: false, error: "invalid-dimensions" };
			}
			target(Math.trunc(raw));
		}

		const states: Record<string, string> = {};
		let totalBytes = 0;
		let idleWidth = 0;
		let idleHeight = 0;
		for (const stateName of SVG_SET_STATES) {
			const rawTarget = rawStates[stateName];
			if (rawTarget === undefined) continue;
			if (!isAllowedState(stateName)) continue;
			if (typeof rawTarget !== "string" || rawTarget.trim() === "") {
				return { ok: false, error: "invalid-state-path" };
			}
			const abs = safeRelativeStatePath(dir, rawTarget.trim());
			if (!abs) return { ok: false, error: "invalid-state-path" };
			let stat: fs.Stats;
			try {
				stat = fs.lstatSync(abs);
			} catch {
				return { ok: false, error: "missing-state-file" };
			}
			if (stat.isSymbolicLink()) return { ok: false, error: "symlink" };
			if (!stat.isFile()) return { ok: false, error: "missing-state-file" };
			if (stat.size > SVG_MAX_BYTES_STATE) return { ok: false, error: "state-too-large" };
			try {
				if (!isContained(dirReal, fs.realpathSync(abs))) return { ok: false, error: "path-escape" };
			} catch {
				return { ok: false, error: "missing-state-file" };
			}
			totalBytes += stat.size;
			if (totalBytes > MAX_PACKAGE_BYTES) return { ok: false, error: "package-too-large" };
			let text: string;
			try {
				text = fs.readFileSync(abs, "utf8");
			} catch {
				return { ok: false, error: "unreadable-state" };
			}
			const sanitized = sanitizeSvg(text, { maxBytes: SVG_MAX_BYTES_STATE, maxDimension: MAX_DIMENSION });
			if (!sanitized.ok) {
				return { ok: false, error: `invalid-svg:${sanitized.error}` };
			}
			if (stateName === "idle") {
				idleWidth = sanitized.width;
				idleHeight = sanitized.height;
			}
			states[stateName] = svgDataUrl(sanitized.svg);
		}
		if (!states.idle) return { ok: false, error: "missing-idle" };
		const width = manifestWidth ?? Math.trunc(idleWidth);
		const height = manifestHeight ?? Math.trunc(idleHeight);
		if (width < 1 || width > MAX_DIMENSION || height < 1 || height > MAX_DIMENSION) {
			return { ok: false, error: "invalid-dimensions" };
		}
		const createdAt = Math.round((dirStat.birthtimeMs || dirStat.mtimeMs) as number);
		const updatedAt = Math.round(dirStat.mtimeMs);
		return {
			ok: true,
			design: {
				id: slug,
				name,
				...(description ? { description } : {}),
				width,
				height,
				states,
				sourcePath: dir,
				createdAt,
				updatedAt,
				provenance: { source: "agent", id: slug },
			},
		};
	}

	async designList(_params: unknown): Promise<unknown> {
		const root = this.root();
		let entries: fs.Dirent[];
		try {
			entries = fs.readdirSync(root, { withFileTypes: true });
		} catch {
			return { designs: [], errors: [] };
		}
		const designs: CompanionDesignView[] = [];
		const errors: CompanionDesignErrorView[] = [];
		for (const entry of entries) {
			if (entry.name.startsWith(".")) continue;
			// Symlinks are rejected explicitly instead of silently followed.
			if (entry.isSymbolicLink()) {
				if (isSafeCompanionDesignSlug(entry.name)) errors.push({ id: entry.name, error: "symlink" });
				continue;
			}
			if (!entry.isDirectory()) continue;
			if (!isSafeCompanionDesignSlug(entry.name)) {
				errors.push({ id: entry.name, error: "invalid-id" });
				continue;
			}
			const result = this.loadDesign(entry.name);
			if (result.ok) designs.push(result.design);
			else errors.push({ id: entry.name, error: result.error });
		}
		designs.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
		return { designs, errors };
	}

	async designRead(params: unknown): Promise<unknown> {
		const p = (params ?? {}) as { id?: unknown };
		const id = typeof p.id === "string" ? p.id.trim() : "";
		if (!id) return { error: "id required" };
		if (!isSafeCompanionDesignSlug(id)) return { error: "invalid-id" };
		const result = this.loadDesign(id);
		if (!result.ok) return { error: result.error };
		return { design: result.design };
	}
}
