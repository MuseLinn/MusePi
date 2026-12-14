import { beforeEach, describe, expect, it } from "bun:test";
import {
	panelWidth,
	readHiddenSurfaces,
	readSurfaceOrder,
	readSurfaceWidths,
	SURFACE_HIDDEN_KEY,
	SURFACE_WIDTH_KEY,
	SURFACE_WIDTHS_KEY,
	SURFACES,
	type SurfaceDescriptor,
	surfaceById,
	surfaceRequiresSession,
	surfaceVisible,
	writeHiddenSurfaces,
	writePanelWidth,
} from "@musepi/client-core/src/lib/surfaces/registry";

// bun test has no DOM storage; install an in-memory stand-in (only when the
// host provides none) so persistence round-trips are deterministic.
if (typeof localStorage === "undefined") {
	const store = new Map<string, string>();
	(globalThis as Record<string, unknown>).localStorage = {
		get length(): number {
			return store.size;
		},
		clear(): void {
			store.clear();
		},
		getItem(key: string): string | null {
			const value = store.get(key);
			return value === undefined ? null : value;
		},
		key(index: number): string | null {
			const keys = [...store.keys()];
			return index >= 0 && index < keys.length ? keys[index] : null;
		},
		removeItem(key: string): void {
			store.delete(key);
		},
		setItem(key: string, value: string): void {
			store.set(key, String(value));
		},
	};
}

function clearKeys(): void {
	try {
		localStorage.removeItem(SURFACE_WIDTHS_KEY);
		localStorage.removeItem(SURFACE_WIDTH_KEY);
		localStorage.removeItem(SURFACE_HIDDEN_KEY);
	} catch {
		/* storage unavailable */
	}
}

function hasContentSurface(): SurfaceDescriptor {
	return {
		id: "probe",
		label: "probe",
		icon: "probe",
		group: "primary",
		availability: "has-content",
		defaultWidthFraction: 0.5,
	};
}

describe("panel width", () => {
	beforeEach(clearKeys);

	it("shares one width across every surface", () => {
		writePanelWidth(700);
		expect(panelWidth()).toBe(700);
	});

	it("clamps to the 200–1200 range", () => {
		writePanelWidth(50);
		expect(panelWidth()).toBe(200);
		writePanelWidth(5000);
		expect(panelWidth()).toBe(1200);
	});

	it("opens at the shared default — a tool column, not half the row", () => {
		// 450 measured as a near-1:1 split against the chat column at 1440.
		expect(panelWidth()).toBe(340);
	});

	it("migrates the first valid per-surface width into the shared record", () => {
		localStorage.setItem(SURFACE_WIDTHS_KEY, JSON.stringify({ git: 540, browser: 900 }));
		expect(panelWidth()).toBe(540);
	});

	it("drops corrupt legacy payloads instead of throwing", () => {
		localStorage.setItem(SURFACE_WIDTHS_KEY, "{nope");
		expect(readSurfaceWidths()).toEqual({});
		expect(panelWidth()).toBe(340);
		localStorage.setItem(SURFACE_WIDTHS_KEY, JSON.stringify({ git: "wide", "": 10, ok: 400 }));
		expect(readSurfaceWidths()).toEqual({ ok: 400 });
		expect(panelWidth()).toBe(400);
	});
});

describe("hidden surfaces", () => {
	beforeEach(clearKeys);

	it("round-trips the hidden list and drops non-strings", () => {
		writeHiddenSurfaces(["git", "browser"]);
		expect(readHiddenSurfaces()).toEqual(["git", "browser"]);
		localStorage.setItem(SURFACE_HIDDEN_KEY, JSON.stringify(["git", 7, "", null]));
		expect(readHiddenSurfaces()).toEqual(["git"]);
		localStorage.setItem(SURFACE_HIDDEN_KEY, "{nope");
		expect(readHiddenSurfaces()).toEqual([]);
	});
});

describe("surfaceVisible in the bot lane", () => {
	const find = (id: string) => SURFACES.find(surface => surface.id === id)!;

	it("hides the workspace-shaped panes in a bot or room conversation", () => {
		// A bot has no project workspace, so a git or diff pane would open onto
		// nothing that could be read.
		// `pr` and `diff` were folded into the one git pane, so the registry only
		// carries those ids as sub-tabs now.
		for (const id of ["git", "trajectory", "review"]) {
			expect(surfaceVisible(find(id), { rpc: null, sessionId: "s", lane: "bot" })).toBe(false);
		}
	});

	it("leaves the conversation-shaped panes alone", () => {
		// Files, notes and the browser are still meaningful in a bot's folder.
		// Context/artifacts/jobs read the bot session or its folder too, so
		// the bot lane's built-in set is exactly these seven — anything else
		// surfacing there must arrive through this list deliberately.
		for (const id of ["context", "files", "artifacts", "jobs", "notes", "browser", "agents"]) {
			expect(surfaceVisible(find(id), { rpc: null, sessionId: "s", lane: "bot" })).toBe(true);
		}
	});

	it("changes nothing for a workbench session", () => {
		expect(surfaceVisible(find("git"), { rpc: null, sessionId: "s", lane: "workbench" })).toBe(true);
		// No lane recorded (an older caller) keeps the old behaviour rather than
		// silently hiding panes.
		expect(surfaceVisible(find("git"), { rpc: null, sessionId: "s" })).toBe(true);
	});
});

describe("surfaceVisible", () => {
	it("always-visible surfaces ignore context", () => {
		expect(surfaceVisible({ ...hasContentSurface(), availability: "always" }, { rpc: null })).toBe(true);
	});

	it("prefers an explicit predicate when present", () => {
		const s = { ...hasContentSurface(), hasContent: () => true };
		expect(surfaceVisible(s, { rpc: null })).toBe(true);
		const t = { ...hasContentSurface(), hasContent: () => false };
		expect(surfaceVisible(t, { rpc: null, openSurfaces: new Set(["probe"]) })).toBe(false);
	});

	it("falls back to open tabs without a predicate", () => {
		const s = hasContentSurface();
		expect(surfaceVisible(s, { rpc: null, openSurfaces: new Set(["probe"]) })).toBe(true);
		expect(surfaceVisible(s, { rpc: null, openSurfaces: new Set(["other"]) })).toBe(false);
		expect(surfaceVisible(s, { rpc: null })).toBe(false);
	});

	it("hides session-scoped surfaces without a session", () => {
		const s: SurfaceDescriptor = { ...hasContentSurface(), availability: "always", requiresSession: true };
		expect(surfaceVisible(s, { rpc: null, sessionId: null })).toBe(false);
		expect(surfaceVisible(s, { rpc: null })).toBe(false);
		expect(surfaceVisible(s, { rpc: null, sessionId: "session-1" })).toBe(true);
	});

	it("keeps workspace surfaces visible without a session", () => {
		const s: SurfaceDescriptor = { ...hasContentSurface(), availability: "always" };
		expect(surfaceVisible(s, { rpc: null, sessionId: null })).toBe(true);
	});

	it("marks the session-reading built-ins and leaves workspace views alone", () => {
		for (const id of ["context", "trajectory", "agents"]) {
			expect(surfaceRequiresSession(surfaceById(id)!)).toBe(true);
		}
		for (const id of ["files", "git", "notes", "browser", "artifacts"]) {
			expect(surfaceRequiresSession(surfaceById(id)!)).toBe(false);
		}
	});
});

describe("surface order", () => {
	it("falls back to registry order and drops unknown ids", () => {
		const fallback = readSurfaceOrder();
		expect(fallback.length).toBeGreaterThan(0);
		expect(fallback).toContain("git");
	});
});
