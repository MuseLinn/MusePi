import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { sanitizeSvg, svgDataUrl } from "@musepi/pi-utils/svg-sanitize";
import {
	artFormatForPackage,
	companionArtId,
	loadSpritePackages,
	resolveSpriteAnimation,
	resolveSvgSetState,
	type SpritePackage,
	SVG_SET_STATES,
	saveSpritePackages,
	setCompanionArtId,
} from "../src/lib/companion";
import {
	applyCompanionDesign,
	buildCompanionDesignPackage,
	type CompanionDesignCandidate,
	companionDesignPackageId,
	companionDesignPrompt,
	isSafeCompanionDesignSlug,
	parseCompanionDesignCandidate,
	parseCompanionDesignList,
	undoCompanionDesignApplication,
} from "../src/lib/companion-designs";

const PETDEX_KEY = "musepi-gui-petdex";
const PET_ID_KEY = "musepi-gui-pet-id";

class MemoryStorage {
	#items = new Map<string, string>();
	public failOn?: (key: string) => boolean;
	getItem(key: string): string | null {
		return this.#items.get(key) ?? null;
	}
	setItem(key: string, value: string): void {
		if (this.failOn?.(key)) {
			const err = new Error("quota exceeded");
			err.name = "QuotaExceededError";
			throw err;
		}
		this.#items.set(key, value);
	}
	removeItem(key: string): void {
		this.#items.delete(key);
	}
}

const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
let storage: MemoryStorage;
let petChangedEvents = 0;

beforeEach(() => {
	storage = new MemoryStorage();
	Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true, writable: true });
	petChangedEvents = 0;
	Object.defineProperty(globalThis, "window", {
		value: {
			dispatchEvent: () => {
				petChangedEvents += 1;
				return true;
			},
		},
		configurable: true,
		writable: true,
	});
});

afterEach(() => {
	if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
	else Reflect.deleteProperty(globalThis, "localStorage");
	if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
	else Reflect.deleteProperty(globalThis, "window");
});

const IDLE_SVG =
	'<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><circle cx="32" cy="32" r="28" fill="#6a8"/></svg>';
const WORKING_SVG =
	'<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><circle cx="32" cy="32" r="28" fill="#283"/></svg>';
const WAITING_SVG =
	'<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><circle cx="32" cy="32" r="28" fill="#88a"/></svg>';
const FAILED_SVG =
	'<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><circle cx="32" cy="32" r="28" fill="#a44"/></svg>';

function dataUrlFor(svg: string): string {
	const res = sanitizeSvg(svg);
	if (!res.ok) throw new Error(res.error);
	return svgDataUrl(res.svg);
}

function makeCandidate(overrides: Partial<CompanionDesignCandidate> = {}): CompanionDesignCandidate {
	return {
		id: "moss-fox",
		name: "Moss Fox",
		description: "A calm moss fox",
		width: 64,
		height: 64,
		states: {
			idle: dataUrlFor(IDLE_SVG),
			working: dataUrlFor(WORKING_SVG),
			waiting: dataUrlFor(WAITING_SVG),
			failed: dataUrlFor(FAILED_SVG),
		},
		sourcePath: "/tmp/companion-designs/moss-fox",
		createdAt: 1000,
		updatedAt: 2000,
		provenance: { source: "agent", id: "moss-fox" },
		...overrides,
	};
}

describe("svgset package contract", () => {
	it("treats svgset as vector art and resolves per-state images with idle fallback", () => {
		expect(artFormatForPackage({ format: "svgset" })).toBe("vector");
		expect(artFormatForPackage({ format: "svg" })).toBe("vector");
		expect(artFormatForPackage({ format: "atlas" })).toBe("sprite");
		const states = {
			idle: "idle-url",
			working: "working-url",
			waiting: "waiting-url",
			failed: "failed-url",
			running_left: "left-url",
			running_right: "right-url",
		};
		expect(resolveSvgSetState(states, "rest")).toEqual({ name: "idle", src: "idle-url" });
		expect(resolveSvgSetState(states, "hover")).toEqual({ name: "idle", src: "idle-url" });
		expect(resolveSvgSetState(states, "working")).toEqual({ name: "working", src: "working-url" });
		expect(resolveSvgSetState(states, "analyzing")).toEqual({ name: "working", src: "working-url" });
		expect(resolveSvgSetState(states, "waiting")).toEqual({ name: "waiting", src: "waiting-url" });
		expect(resolveSvgSetState(states, "error")).toEqual({ name: "failed", src: "failed-url" });
		expect(resolveSvgSetState(states, "dragging", null, null, "right")).toEqual({
			name: "running_right",
			src: "right-url",
		});
		expect(resolveSvgSetState(states, "dragging", null, null, "left")).toEqual({
			name: "running_left",
			src: "left-url",
		});
		// 31-state axis overrides a coarse rest mood on the capsule/composer.
		expect(resolveSvgSetState(states, "rest", "writing")).toEqual({ name: "working", src: "working-url" });
		expect(resolveSvgSetState(states, "rest", "alerting")).toEqual({ name: "failed", src: "failed-url" });
		expect(resolveSvgSetState(states, "rest", "notifying")).toEqual({ name: "waiting", src: "waiting-url" });
		// Action overrides everything, then falls back to idle per state.
		expect(resolveSvgSetState(states, "working", null, "running_right")).toEqual({
			name: "running_right",
			src: "right-url",
		});
		expect(resolveSvgSetState({ idle: "idle-url", working: "working-url" }, "error")).toEqual({
			name: "idle",
			src: "idle-url",
		});
		expect(resolveSvgSetState({ idle: "idle-url" }, "dragging", null, null, "right")).toEqual({
			name: "idle",
			src: "idle-url",
		});
		expect(resolveSvgSetState(undefined, "rest")).toBeNull();
		expect(resolveSvgSetState({}, "rest")).toBeNull();
		expect(SVG_SET_STATES).toHaveLength(8);
	});

	it("resolveSpriteAnimation returns a single static frame for svgset like svg", () => {
		const descriptor = resolveSpriteAnimation({ width: 64, height: 64, format: "svgset" }, "working");
		expect(descriptor).toMatchObject({
			frameW: 64,
			frameH: 64,
			columns: 1,
			rowCount: 1,
			row: 0,
			valid: 1,
			loop: true,
		});
	});
});

describe("companion design candidate parsing", () => {
	it("accepts valid slugs and rejects Windows reserved or malformed slugs", () => {
		expect(isSafeCompanionDesignSlug("moss-fox")).toBe(true);
		expect(isSafeCompanionDesignSlug("Moss-Fox")).toBe(false);
		expect(isSafeCompanionDesignSlug("../evil")).toBe(false);
		for (const reserved of ["con", "prn", "aux", "nul", "com1", "lpt9"]) {
			expect(isSafeCompanionDesignSlug(reserved)).toBe(false);
		}
	});

	it("re-sanitizes state data URLs and drops active content", () => {
		const parsed = parseCompanionDesignCandidate(makeCandidate());
		expect(parsed).not.toBeNull();
		expect(Object.keys(parsed!.states).sort()).toEqual(["failed", "idle", "waiting", "working"]);
		expect(parsed!.states.idle).toStartWith("data:image/svg+xml;base64,");
		expect(parsed!.provenance).toEqual({ source: "agent", id: "moss-fox" });

		// A script-bearing state that bypassed the daemon is rejected here too.
		const evil = Buffer.from(
			'<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script></svg>',
		).toString("base64");
		const bad = makeCandidate({ states: { idle: `data:image/svg+xml;base64,${evil}` } });
		expect(parseCompanionDesignCandidate(bad)).toBeNull();
		// Missing idle / bad dims / unknown states only.
		expect(parseCompanionDesignCandidate(makeCandidate({ states: { working: dataUrlFor(WORKING_SVG) } }))).toBeNull();
		expect(parseCompanionDesignCandidate(makeCandidate({ width: 4096 }))).toBeNull();
		expect(parseCompanionDesignCandidate(makeCandidate({ id: "con" }))).toBeNull();
		const extra = makeCandidate({
			states: {
				idle: dataUrlFor(IDLE_SVG),
				unknown: dataUrlFor(WORKING_SVG),
			},
		});
		expect(Object.keys(parseCompanionDesignCandidate(extra)!.states)).toEqual(["idle"]);
	});

	it("parses list payloads and preserves per-entry errors", () => {
		const parsed = parseCompanionDesignList({
			designs: [makeCandidate(), { id: "../bad", name: "bad" }, null],
			errors: [{ id: "broken", error: "invalid-svg:forbidden-element" }, { nope: true }],
		});
		expect(parsed.designs.map(d => d.id)).toEqual(["moss-fox"]);
		expect(parsed.errors).toEqual([{ id: "broken", error: "invalid-svg:forbidden-element" }]);
	});
});

describe("apply / undo helpers and storage quota", () => {
	it("builds a stable svgset package with host-stamped provenance", () => {
		const design = parseCompanionDesignCandidate(makeCandidate())!;
		const pkg = buildCompanionDesignPackage(design)!;
		expect(pkg).toMatchObject({
			id: companionDesignPackageId("moss-fox"),
			displayName: "Moss Fox",
			format: "svgset",
			width: 64,
			height: 64,
			contentH: 64,
			smooth: true,
			provenance: { source: "agent", id: "moss-fox", createdAt: 1000 },
		});
		expect(pkg.id).toBe("agent-moss-fox");
		expect(pkg.spritesheet).toBe(design.states.idle);
		expect(pkg.svgStates).toEqual(design.states);
	});

	it("applies a candidate, switches selection and undoes the last apply", () => {
		const previous: SpritePackage = {
			id: "custom-sheet",
			displayName: "Custom",
			spritesheet: "data:image/webp;base64,AA",
			width: 768,
			height: 936,
			importedAt: 1,
		};
		saveSpritePackages([previous]);
		setCompanionArtId("custom-sheet");
		const design = parseCompanionDesignCandidate(makeCandidate())!;
		const result = applyCompanionDesign(design);
		expect(result.pkg.id).toBe("agent-moss-fox");
		expect(companionArtId()).toBe("agent-moss-fox");
		expect(loadSpritePackages().map(p => p.id)).toEqual(["custom-sheet", "agent-moss-fox"]);
		expect(petChangedEvents).toBeGreaterThanOrEqual(1);

		undoCompanionDesignApplication(result.undo);
		expect(companionArtId()).toBe("custom-sheet");
		expect(loadSpritePackages().map(p => p.id)).toEqual(["custom-sheet"]);
	});

	it("propagates a quota failure from saveSpritePackages and keeps the selection unchanged", () => {
		const design = parseCompanionDesignCandidate(makeCandidate())!;
		const before = companionArtId();
		storage.failOn = key => key === PETDEX_KEY;
		expect(() => saveSpritePackages([buildCompanionDesignPackage(design)!])).toThrow();
		expect(() => applyCompanionDesign(design)).toThrow();
		expect(companionArtId()).toBe(before);
		expect(storage.getItem(PETDEX_KEY)).toBeNull();
		expect(storage.getItem(PET_ID_KEY)).toBeNull();
		// A failed undo restore leaves the current selection intact too.
		storage.failOn = undefined;
		const result = applyCompanionDesign(design);
		storage.failOn = key => key === PETDEX_KEY;
		expect(() => undoCompanionDesignApplication(result.undo)).toThrow();
		expect(companionArtId()).toBe("agent-moss-fox");
	});
});

describe("design prompt", () => {
	it("names the skill, staging directory and selected states without auto-apply", () => {
		const prompt = companionDesignPrompt({
			brief: "A moss-green fox",
			name: "Moss Fox",
			style: "soft flat vector",
			palette: "moss + cream",
			states: ["working", "idle", "failed"],
		});
		expect(prompt).toContain("companion-design");
		expect(prompt).toContain("A moss-green fox");
		expect(prompt).toContain("Moss Fox");
		expect(prompt).toContain("moss + cream");
		expect(prompt).toContain("States: idle, working, failed");
		expect(prompt).toContain("companion-designs/<slug>/");
		expect(prompt).toContain("Do not modify MusePi's current companion");
		// Defaults include all four core states.
		const defaults = companionDesignPrompt({ brief: "" });
		expect(defaults).toContain("States: idle, working, waiting, failed");
	});
});
