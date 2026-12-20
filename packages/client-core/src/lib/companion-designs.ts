/**
 * Agent companion designs (W556): runtime validation of the daemon's read-only
 * design candidates, building the `format:"svgset"` package, applying it with
 * one-step undo, and the deterministic "design prompt" helper.
 *
 * Agent output is untrusted: every state data URL is decoded and re-sanitized
 * with the shared SVG allowlist before it can become a package. The host stamps
 * provenance (`source: "agent"`) — manifests cannot spoof it.
 */
import { SVG_MAX_BYTES_STATE, sanitizeSvg, svgDataUrl } from "@musepi/pi-utils/svg-sanitize";
import {
	type CompanionState,
	companionArtId,
	loadSpritePackages,
	type SpritePackage,
	SVG_SET_MAX_STATES,
	SVG_SET_STATES,
	type SvgSetState,
	saveSpritePackages,
	setCompanionArtId,
} from "./companion";
import { dispatchPetChanged } from "./companion-events";

export interface CompanionDesignCandidate {
	/** Directory slug (also the manifest id). */
	id: string;
	name: string;
	description?: string;
	width: number;
	height: number;
	/** State name → sanitized `data:image/svg+xml` URL; always includes idle. */
	states: Record<string, string>;
	sourcePath?: string;
	createdAt: number;
	updatedAt: number;
	provenance: { source: "agent"; id: string };
}

export interface CompanionDesignError {
	id: string;
	error: string;
}

export interface CompanionDesignListResult {
	designs: CompanionDesignCandidate[];
	errors?: CompanionDesignError[];
}

export interface CompanionDesignUndo {
	previousArtId: string;
	previousPackages: SpritePackage[];
	appliedId: string;
	appliedDesignId: string;
}

const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/** A composite design slug safe as a directory name on Windows and POSIX. */
export function isSafeCompanionDesignSlug(slug: unknown): slug is string {
	if (typeof slug !== "string") return false;
	if (!SLUG_RE.test(slug)) return false;
	return !WINDOWS_RESERVED.test(slug);
}

function decodeSvgDataUrl(value: string): string | null {
	if (!value.startsWith("data:image/svg+xml")) return null;
	const comma = value.indexOf(",");
	if (comma < 0) return null;
	const header = value.slice(0, comma).toLowerCase();
	const data = value.slice(comma + 1);
	try {
		if (header.endsWith(";base64")) {
			const binary = atob(data);
			const bytes = new Uint8Array(binary.length);
			for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
			return new TextDecoder().decode(bytes);
		}
		return decodeURIComponent(data);
	} catch {
		return null;
	}
}

/** Runtime-validate + re-sanitize a candidate crossing the RPC boundary.
 *  Returns null for malformed candidates, unsafe SVG, or disallowed state sets. */
export function parseCompanionDesignCandidate(raw: unknown): CompanionDesignCandidate | null {
	if (typeof raw !== "object" || raw === null) return null;
	const value = raw as Record<string, unknown>;
	if (!isSafeCompanionDesignSlug(value.id)) return null;
	const name = typeof value.name === "string" ? value.name.trim() : "";
	if (!name || name.length > 80) return null;
	const description =
		typeof value.description === "string" && value.description.trim() !== ""
			? value.description.trim().slice(0, 300)
			: undefined;
	const width = typeof value.width === "number" && Number.isFinite(value.width) ? Math.trunc(value.width) : 0;
	const height = typeof value.height === "number" && Number.isFinite(value.height) ? Math.trunc(value.height) : 0;
	if (width < 1 || width > 2048 || height < 1 || height > 2048) return null;
	if (typeof value.states !== "object" || value.states === null || Array.isArray(value.states)) return null;
	const states: Record<string, string> = {};
	const rawStates = value.states as Record<string, unknown>;
	const allowed = new Set<string>(SVG_SET_STATES);
	for (const key of Object.keys(rawStates)) {
		if (!allowed.has(key)) continue;
		if (Object.keys(states).length >= SVG_SET_MAX_STATES) break;
		const dataUrl = rawStates[key];
		if (typeof dataUrl !== "string") continue;
		const text = decodeSvgDataUrl(dataUrl);
		if (text === null) continue;
		const sanitized = sanitizeSvg(text, { maxBytes: SVG_MAX_BYTES_STATE });
		if (!sanitized.ok) return null;
		states[key] = svgDataUrl(sanitized.svg);
	}
	if (!states.idle) return null;
	const createdAt =
		typeof value.createdAt === "number" && Number.isFinite(value.createdAt) ? value.createdAt : Date.now();
	const updatedAt =
		typeof value.updatedAt === "number" && Number.isFinite(value.updatedAt) ? value.updatedAt : createdAt;
	return {
		id: value.id,
		name,
		...(description ? { description } : {}),
		width,
		height,
		states,
		...(typeof value.sourcePath === "string" && value.sourcePath !== "" ? { sourcePath: value.sourcePath } : {}),
		createdAt,
		updatedAt,
		provenance: { source: "agent", id: value.id },
	};
}

/** Parse a `companion.designList` RPC payload into validated candidates. */
export function parseCompanionDesignList(raw: unknown): CompanionDesignListResult {
	const value = (typeof raw === "object" && raw !== null ? raw : {}) as {
		designs?: unknown;
		errors?: unknown;
	};
	const designs: CompanionDesignCandidate[] = [];
	if (Array.isArray(value.designs)) {
		for (const entry of value.designs) {
			const parsed = parseCompanionDesignCandidate(entry);
			if (parsed) designs.push(parsed);
		}
	}
	const errors: CompanionDesignError[] = [];
	if (Array.isArray(value.errors)) {
		for (const entry of value.errors) {
			if (typeof entry !== "object" || entry === null) continue;
			const e = entry as { id?: unknown; error?: unknown };
			if (typeof e.id === "string" && typeof e.error === "string") errors.push({ id: e.id, error: e.error });
		}
	}
	return { designs, ...(errors.length > 0 ? { errors } : {}) };
}

/** Stable package id for an agent design (never collides with builtin/preset ids). */
export function companionDesignPackageId(designId: string): string {
	return `agent-${designId}`;
}

/** Build the `format:"svgset"` package stored in localStorage. */
export function buildCompanionDesignPackage(design: CompanionDesignCandidate): SpritePackage | null {
	const parsed = parseCompanionDesignCandidate(design);
	if (!parsed) return null;
	const idle = parsed.states.idle;
	if (!idle) return null;
	return {
		id: companionDesignPackageId(parsed.id),
		displayName: parsed.name,
		description: parsed.description,
		spritesheet: idle,
		width: parsed.width,
		height: parsed.height,
		format: "svgset",
		rows: [1],
		svgStates: { ...parsed.states },
		contentH: parsed.height,
		smooth: true,
		importedAt: Date.now(),
		provenance: { source: "agent", id: parsed.id, createdAt: parsed.createdAt },
	};
}

/**
 * Apply a candidate: persist the package first (storage quota errors propagate
 * and leave the active selection untouched), then switch the active companion
 * and return the snapshot needed for one-step undo.
 */
export function applyCompanionDesign(design: CompanionDesignCandidate): {
	pkg: SpritePackage;
	packages: SpritePackage[];
	undo: CompanionDesignUndo;
} {
	const pkg = buildCompanionDesignPackage(design);
	if (!pkg) throw new Error("invalid-companion-design");
	const previousArtId = companionArtId();
	const previousPackages = loadSpritePackages();
	const next = [...previousPackages.filter(p => p.id !== pkg.id), pkg];
	saveSpritePackages(next);
	setCompanionArtId(pkg.id);
	if (companionArtId() !== pkg.id) {
		try {
			saveSpritePackages(previousPackages);
		} catch {
			// best-effort rollback; the caller reports the selection failure
		}
		throw new Error("companion-selection-failed");
	}
	dispatchPetChanged();
	return {
		pkg,
		packages: next,
		undo: {
			previousArtId,
			previousPackages,
			appliedId: pkg.id,
			appliedDesignId: design.id,
		},
	};
}

/** Restore the snapshot from the most recent apply (session-scoped undo). */
export function undoCompanionDesignApplication(undo: CompanionDesignUndo): void {
	saveSpritePackages(undo.previousPackages);
	setCompanionArtId(undo.previousArtId);
	if (companionArtId() !== undo.previousArtId) throw new Error("companion-selection-failed");
	dispatchPetChanged();
}

/** Preview mapping: the session state used to select each SVG state in the
 *  settings trial preview and capsule preview. */
export const SVG_SET_PREVIEW_STATE: Record<SvgSetState, CompanionState> = {
	idle: "idle",
	working: "working",
	waiting: "notifying",
	failed: "alerting",
	running_left: "dragging",
	running_right: "dragging",
	idle_random_1: "idle",
	idle_random_2: "idle",
};

export interface CompanionDesignBrief {
	brief: string;
	name?: string;
	style?: string;
	palette?: string;
	states?: readonly SvgSetState[];
}

/** Deterministic prompt for the settings page "design with an agent" entry.
 *  It asks the agent to write editable SVG states into the daemon staging
 *  directory and validate them — never to touch localStorage or apply itself. */
export function companionDesignPrompt(input: CompanionDesignBrief): string {
	const selected = new Set(
		input.states && input.states.length > 0 ? input.states : ["idle", "working", "waiting", "failed"],
	);
	selected.add("idle");
	const requested = SVG_SET_STATES.filter(state => selected.has(state));
	const lines = [
		"/skill:companion-design Use the `companion-design` skill to design a MusePi companion and propose it for my review (do not apply it yourself).",
		"",
		`Brief: ${input.brief.trim() || "A friendly small companion that fits my workspace."}`,
	];
	if (input.name?.trim()) lines.push(`Preferred name: ${input.name.trim()}`);
	if (input.style?.trim()) lines.push(`Style: ${input.style.trim()}`);
	if (input.palette?.trim()) lines.push(`Palette: ${input.palette.trim()}`);
	lines.push(
		`States: ${requested.join(", ")}`,
		"",
		"Deliverable: editable SVG files plus a validated `pet.json` inside `<agentDir>/companion-designs/<slug>/` (ask the skill's validator/pack script to check them).",
		"Do not modify MusePi's current companion, localStorage, or any file outside that staging directory; I will preview and apply it from Settings → Companion.",
	);
	return lines.join("\n");
}
