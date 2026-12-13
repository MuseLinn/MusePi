import { describe, expect, it } from "bun:test";
import {
	activatePanelTab,
	closePanelTab,
	closePanelTabs,
	duplicatePanelTab,
	EMPTY_PANEL_TAB_STATE,
	movePanelTabToColumn,
	type PanelColumn,
	type PanelTab,
	type PanelTabDescriptor,
	type PanelTabState,
	panelTabId,
	reorderPanelTabs,
	restorePanelTabs,
	serializePanelTabs,
	setPanelSplit,
	setPanelTabDirty,
	tabsInColumn,
	toolPanelTabDescriptor,
	upsertPanelTab,
} from "@musepi/client-core/src/lib/panel-tabs";
import { compactionTabDescriptor } from "@musepi/client-core/src/lib/surfaces/registry";

// Panel-level heterogeneous tab model (openchamber ContextPanel parity): one
// strip hosts every surface's instances, the rail launches tabs. The
// invariants under test are identity/dedupe, placeholder replacement,
// background (reveal:false) registration, the per-surface eviction budget,
// and label-only persistence.

const desc = (surface: string, target?: string | null, extra?: Partial<PanelTabDescriptor>): PanelTabDescriptor => ({
	surface,
	target: target ?? null,
	...extra,
});

const state = (tabs: PanelTab[], activeId: string | null = null): PanelTabState => ({
	tabs,
	activeId,
	split: false,
	columnActive: [activeId, null],
	splitRatio: 0.5,
});
const ids = (s: PanelTabState): string[] => s.tabs.map(t => t.id);

describe("panelTabId", () => {
	it("prefers the dedupe key, then surface+target, then the surface placeholder", () => {
		expect(panelTabId(desc("chat", undefined, { dedupeKey: "sess-1" }))).toBe("chat::sess-1");
		expect(panelTabId(desc("files", "/a.md"))).toBe("files::/a.md");
		expect(panelTabId(desc("files"))).toBe("files::");
	});
});

describe("upsertPanelTab", () => {
	it("appends and activates by default", () => {
		const s = upsertPanelTab(state([]), desc("files", "/a.md", { label: "a.md" }));
		expect(ids(s)).toEqual(["files::/a.md"]);
		expect(s.activeId).toBe("files::/a.md");
	});

	it("dedupes by id: re-opening updates label/touch instead of duplicating", () => {
		const first = upsertPanelTab(state([]), desc("files", "/a.md", { label: "a.md" }), { now: 1 });
		const second = upsertPanelTab(first, desc("files", "/a.md", { label: "A.md" }), { now: 2 });
		expect(ids(second)).toEqual(["files::/a.md"]);
		expect(second.tabs[0]?.label).toBe("A.md");
		expect(second.tabs[0]?.touchedAt).toBe(2);
	});

	it("replaces the surface's placeholder when a real instance opens", () => {
		const withPlaceholder = upsertPanelTab(state([]), desc("browser"));
		expect(ids(withPlaceholder)).toEqual(["browser::"]);
		const opened = upsertPanelTab(withPlaceholder, desc("browser", "https://x.dev"));
		expect(ids(opened)).toEqual(["browser::https://x.dev"]);
	});

	it("turns the files placeholder into the first file instead of leaving an orphan tree tab", () => {
		const withPlaceholder = upsertPanelTab(state([]), desc("files"));
		expect(ids(withPlaceholder)).toEqual(["files::"]);
		const opened = upsertPanelTab(withPlaceholder, desc("files", "/a.md"));
		expect(ids(opened)).toEqual(["files::/a.md"]);
		expect(opened.activeId).toBe("files::/a.md");
	});

	it("keeps placeholders of other surfaces intact", () => {
		const s = upsertPanelTab(state([]), desc("files"), { now: 1 });
		const s2 = upsertPanelTab(s, desc("notes", "note-1"), { now: 2 });
		expect(ids(s2)).toEqual(["files::", "notes::note-1"]);
	});

	it("reveal:false registers in the background without stealing focus", () => {
		const viewing = upsertPanelTab(state([]), desc("files", "/a.md"), { now: 1 });
		const s = upsertPanelTab(viewing, desc("browser", "https://x.dev", { label: "x.dev" }), {
			reveal: false,
			now: 2,
		});
		expect(s.activeId).toBe("files::/a.md");
		expect(ids(s)).toEqual(["files::/a.md", "browser::https://x.dev"]);
	});

	it("reveal:false still seeds an active tab when none was open", () => {
		const s = upsertPanelTab(state([]), desc("files", "/a.md"), { reveal: false, now: 1 });
		expect(s.activeId).toBe("files::/a.md");
	});
});

describe("file preview tabs", () => {
	it("replaces only the same column's preview and preserves pinned tabs", () => {
		let s = upsertPanelTab(state([]), desc("files"), { now: 1 });
		s = upsertPanelTab(s, desc("files", "/pinned.md", { label: "pinned.md" }), { now: 2 });
		s = upsertPanelTab(s, desc("files", "/a.md", { label: "a.md", preview: true }), { now: 3 });
		s = upsertPanelTab(s, desc("files", "/b.md", { label: "b.md", preview: true }), { now: 4 });

		expect(ids(s)).toEqual(["files::/pinned.md", "files::/b.md"]);
		expect(s.activeId).toBe("files::/b.md");
		expect(s.tabs.find(t => t.id === "files::/b.md")?.preview).toBe(true);
	});

	it("never downgrades a pinned tab and pins a preview on a non-preview open", () => {
		const pinned = upsertPanelTab(state([]), desc("files", "/a.md"));
		expect(upsertPanelTab(pinned, desc("files", "/a.md", { preview: true })).tabs[0]?.preview).toBe(false);

		const preview = upsertPanelTab(state([]), desc("files", "/a.md", { preview: true }));
		const opened = upsertPanelTab(preview, desc("files", "/a.md", { preview: false }));
		expect(opened.tabs).toHaveLength(1);
		expect(opened.tabs[0]?.preview).toBe(false);
	});

	it("pins a dirty preview permanently, including after the buffer becomes clean", () => {
		const preview = upsertPanelTab(state([]), desc("files", "/a.md", { preview: true }));
		const dirty = setPanelTabDirty(preview, "files::/a.md", true);
		expect(dirty.tabs[0]?.preview).toBe(false);
		expect(setPanelTabDirty(dirty, "files::/a.md", false).tabs[0]?.preview).toBe(false);
	});

	it("keeps preview replacement isolated between split columns", () => {
		let s = upsertPanelTab(state([]), desc("files", "/a.md", { preview: true }), { now: 1, column: 0 });
		s = upsertPanelTab(s, desc("files", "/other.md", { preview: true }), { now: 2, column: 1 });
		s = { ...s, split: true };
		s = upsertPanelTab(s, desc("files", "/b.md", { preview: true }), { now: 3, column: 0 });

		expect(ids(s)).toEqual(["files::/b.md", "files::/other.md"]);
		expect(s.columnActive).toEqual(["files::/b.md", "files::/other.md"]);
	});

	it("does not replace a preview when forcing an independent copy", () => {
		const preview = upsertPanelTab(state([]), desc("files", "/a.md", { preview: true }));
		const copied = upsertPanelTab(preview, desc("files", "/a.md", { preview: true }), { forceNew: true });
		expect(copied.tabs).toHaveLength(2);
		expect(copied.tabs[0]?.preview).toBe(true);
		expect(copied.tabs[1]?.preview).toBe(false);
	});

	it("round-trips preview state while keeping dirty runtime-only", () => {
		const preview = upsertPanelTab(state([]), desc("files", "/a.md", { preview: true }));
		const restored = restorePanelTabs(JSON.parse(JSON.stringify(serializePanelTabs(preview))));
		expect(restored).toEqual(preview);
	});
});

describe("per-surface eviction budget", () => {
	it("evicts the oldest non-active tab of the over-budget surface only", () => {
		let s = state([]);
		for (let i = 0; i < 13; i++) {
			s = upsertPanelTab(s, desc("files", `/f${i}.md`), { now: i + 1 });
		}
		// 13 opens, budget 12 → /f0.md (oldest, inactive) is spent.
		expect(s.tabs.length).toBe(12);
		expect(ids(s)).not.toContain("files::/f0.md");
		// Another surface's tabs are untouched by the files budget.
		const mixed = upsertPanelTab(s, desc("notes", "n1"), { now: 99 });
		expect(mixed.tabs.filter(t => t.surface === "notes").length).toBe(1);
	});

	it("never evicts the active tab, keeping one over budget instead", () => {
		let s = state([]);
		for (let i = 0; i < 12; i++) s = upsertPanelTab(s, desc("files", `/f${i}.md`), { now: i + 1 });
		// Re-touch the oldest (now:1) as background noise, then reopen f0 so it
		// becomes active while remaining the oldest touched.
		s = upsertPanelTab(s, desc("files", "/f1.md"), { now: 100, reveal: false });
		s = upsertPanelTab(s, desc("files", "/f0.md"), { now: 101 });
		const f0 = s.tabs.find(t => t.id === "files::/f0.md");
		expect(f0?.touchedAt).toBe(101);
		expect(s.tabs.some(t => t.id === "files::/f0.md")).toBe(true);
	});
});

describe("closePanelTab / closePanelTabs", () => {
	const base = state(
		[desc("files", "/a.md"), desc("files", "/b.md"), desc("notes", "n1")].map(d => ({
			id: panelTabId(d),
			surface: d.surface,
			target: d.target ?? null,
			label: d.target ?? d.surface,
			readOnly: false,
			touchedAt: 1,
			dedupeKey: null,
			dirty: false,
			preview: false,
			column: 0 as PanelColumn,
		})),
		"files::/b.md",
	);

	it("activates the right neighbour first", () => {
		const s = closePanelTab(base, "files::/b.md");
		expect(s.activeId).toBe("notes::n1");
	});

	it("falls back to the left neighbour at the tail", () => {
		const s = closePanelTab(base, "notes::n1");
		expect(s.activeId).toBe("files::/b.md");
	});

	it("clears activeId when the last tab closes", () => {
		const s = closePanelTab(state([base.tabs[0]!], "files::/a.md"), "files::/a.md");
		expect(s).toEqual({ tabs: [], activeId: null, split: false, columnActive: [null, null], splitRatio: 0.5 });
	});

	it("is reference-stable for an unknown id", () => {
		expect(closePanelTab(base, "files::/ghost.md")).toBe(base);
	});

	it("closes a batch without resetting the active tab on misses", () => {
		const s = closePanelTabs(base, ["files::/ghost.md", "files::/a.md"]);
		expect(ids(s)).toEqual(["files::/b.md", "notes::n1"]);
		expect(s.activeId).toBe("files::/b.md");
	});
});

describe("serializePanelTabs / restorePanelTabs", () => {
	it("round-trips and re-derives ids, preserving dedupe keys", () => {
		const s = upsertPanelTab(state([]), desc("chat", undefined, { dedupeKey: "sess-9", label: "session 9" }), {
			now: 1,
		});
		const back = restorePanelTabs(JSON.parse(JSON.stringify(serializePanelTabs(s))));
		expect(back).toEqual(s);
	});

	it("rejects an unknown schema version and malformed rows", () => {
		expect(restorePanelTabs({ v: 999, tabs: [], activeId: null })).toEqual(EMPTY_PANEL_TAB_STATE);
		expect(restorePanelTabs(null)).toEqual(EMPTY_PANEL_TAB_STATE);
		const raw = {
			v: 1,
			tabs: [{ surface: "files", target: "/a.md", label: "a" }, { target: "/no-surface" }],
			activeId: null,
		};
		expect(restorePanelTabs(raw).tabs.length).toBe(1);
	});

	it("drops retired surfaces instead of restoring a bodyless tab", () => {
		const raw = {
			v: 2,
			split: false,
			tabs: [
				{ surface: "jobs", target: null, label: "Jobs", readOnly: false, touchedAt: 1, dedupeKey: null, column: 0 },
				{
					surface: "widget",
					target: null,
					label: "Widget",
					readOnly: false,
					touchedAt: 2,
					dedupeKey: null,
					column: 0,
				},
				{
					surface: "files",
					target: "/a.md",
					label: "a",
					readOnly: false,
					touchedAt: 3,
					dedupeKey: null,
					column: 0,
				},
			],
			activeId: "jobs::",
			columnActive: ["jobs::", null],
		};
		const restored = restorePanelTabs(raw);
		expect(restored.tabs.map(tab => tab.id)).toEqual(["files::/a.md"]);
		expect(restored.activeId).toBe("files::/a.md");
	});

	it("repairs a dangling activeId by falling back to the newest tab", () => {
		const raw = {
			v: 1,
			tabs: [{ surface: "files", target: "/a.md", label: "a", readOnly: false, touchedAt: 1, dedupeKey: null }],
			activeId: "files::/ghost.md",
		};
		expect(restorePanelTabs(raw).activeId).toBe("files::/a.md");
	});

	it("drops stale browser targets so host restoration remains authoritative", () => {
		const raw = {
			v: 2,
			split: false,
			tabs: [
				{
					surface: "files",
					target: "/a.md",
					label: "a",
					readOnly: false,
					touchedAt: 1,
					dedupeKey: null,
					column: 0,
				},
				{
					surface: "browser",
					target: "stale-peer",
					label: "Stale",
					readOnly: false,
					touchedAt: 2,
					dedupeKey: "stale-peer",
					column: 0,
				},
			],
			activeId: "browser::stale-peer",
			columnActive: ["browser::stale-peer", null],
		};

		const restored = restorePanelTabs(raw);
		expect(restored.tabs.map(tab => tab.id)).toEqual(["files::/a.md"]);
		expect(restored.activeId).toBe("files::/a.md");
		expect(restored.columnActive).toEqual(["files::/a.md", null]);
	});

	it("drops the invalid legacy settings.browser surface during v1 migration", () => {
		const raw = {
			v: 1,
			tabs: [
				{ surface: "files", target: "/a.md", label: "a", readOnly: false, touchedAt: 1, dedupeKey: null },
				{
					surface: "settings.browser",
					target: null,
					label: "Browser",
					readOnly: false,
					touchedAt: 2,
					dedupeKey: null,
				},
			],
			activeId: "settings.browser::",
		};

		const restored = restorePanelTabs(raw);
		expect(restored.tabs.map(tab => tab.id)).toEqual(["files::/a.md"]);
		expect(restored.activeId).toBe("files::/a.md");
	});
});

describe("setPanelTabDirty", () => {
	// The unsaved-content dot drives the close guard: the strip must reflect
	// the editor's buffer exactly, and a no-op report must not churn the tab
	// array (the editor reports on every parent render).
	it("marks the tab and is reference-stable on a repeated identical report", () => {
		const s = upsertPanelTab(state([], null), desc("files", "/a.md"));
		const marked = setPanelTabDirty(s, "files::/a.md", true);
		expect(marked.tabs[0]!.dirty).toBe(true);
		expect(setPanelTabDirty(marked, "files::/a.md", true)).toBe(marked);
		expect(setPanelTabDirty(marked, "files::/a.md", false).tabs[0]!.dirty).toBe(false);
	});

	it("leaves other tabs and an unknown id untouched", () => {
		const s = upsertPanelTab(upsertPanelTab(state([], null), desc("files", "/a.md")), desc("files", "/b.md"));
		const marked = setPanelTabDirty(s, "files::/a.md", true);
		expect(marked.tabs.find(t => t.id === "files::/b.md")!.dirty).toBe(false);
		expect(setPanelTabDirty(s, "files::/ghost.md", true)).toBe(s);
	});

	it("never persists dirty — a restored layout starts clean", () => {
		const s = setPanelTabDirty(upsertPanelTab(state([], null), desc("files", "/a.md")), "files::/a.md", true);
		const restored = restorePanelTabs(serializePanelTabs(s));
		expect(restored.tabs[0]!.dirty).toBe(false);
	});
});

describe("split columns (dsh 0.2.0 two-column parity)", () => {
	const splitBase = (): PanelTabState => {
		// Two tabs in column 0, one in column 1 — flat array stays grouped.
		let s = state([], null);
		s = upsertPanelTab(s, desc("files", "/a.md"), { now: 1 });
		s = upsertPanelTab(s, desc("files", "/b.md"), { now: 2 });
		s = upsertPanelTab(s, desc("notes", "n1"), { now: 3, column: 1 });
		return { ...s, split: true, columnActive: ["files::/b.md", "notes::n1"] };
	};

	it("setPanelSplit(true) never moves tabs — column 1 starts empty", () => {
		const s = upsertPanelTab(state([], null), desc("files", "/a.md"));
		const on = setPanelSplit(s, true);
		expect(on.split).toBe(true);
		expect(ids(on)).toEqual(ids(s));
		expect(on.columnActive).toEqual(s.columnActive);
	});

	it("setPanelSplit(false) merges column 1 back into column 0 preserving order", () => {
		const s = splitBase();
		const off = setPanelSplit(s, false);
		expect(off.split).toBe(false);
		expect(off.tabs.every(t => t.column === 0)).toBe(true);
		expect(ids(off)).toEqual(["files::/a.md", "files::/b.md", "notes::n1"]);
		// The globally focused tab (notes, from column 1) stays the single display.
		expect(off.columnActive).toEqual(["notes::n1", null]);
	});

	it("movePanelTabToColumn keeps the flat array column-grouped and focuses the moved tab", () => {
		const s = splitBase();
		const moved = movePanelTabToColumn(s, "files::/a.md", 1);
		// Joins the END of the target column's slice (grouped flat array).
		expect(ids(moved)).toEqual(["files::/b.md", "notes::n1", "files::/a.md"]);
		expect(moved.tabs[2]!.column).toBe(1);
		expect(moved.columnActive[1]).toBe("files::/a.md");
		expect(moved.activeId).toBe("files::/a.md");
		// The vacated column 0 display falls back to its own neighbour.
		expect(moved.columnActive[0]).toBe("files::/b.md");
	});

	it("movePanelTabToColumn is reference-stable for unknown ids and same-column moves", () => {
		const s = splitBase();
		expect(movePanelTabToColumn(s, "files::/ghost.md", 1)).toBe(s);
		expect(movePanelTabToColumn(s, "notes::n1", 1)).toBe(s);
	});

	it("tabsInColumn slices honour the flat-array grouping invariant", () => {
		const s = splitBase();
		expect(tabsInColumn(s.tabs, 0).map(t => t.id)).toEqual(["files::/a.md", "files::/b.md"]);
		expect(tabsInColumn(s.tabs, 1).map(t => t.id)).toEqual(["notes::n1"]);
	});

	it("reorderPanelTabs is a cross-column no-op (the caller routes those to movePanelTabToColumn)", () => {
		const s = splitBase();
		expect(reorderPanelTabs(s.tabs, "files::/a.md", "notes::n1")).toBe(s.tabs);
		// Same-column pairs still reorder.
		const reordered = reorderPanelTabs(s.tabs, "files::/a.md", "files::/b.md");
		expect(ids({ ...s, tabs: reordered })).toEqual(["files::/b.md", "files::/a.md", "notes::n1"]);
	});

	it("activatePanelTab updates only the tab's own column display", () => {
		const s = splitBase();
		const withA = activatePanelTab(s, "files::/a.md");
		expect(withA.activeId).toBe("files::/a.md");
		expect(withA.columnActive).toEqual(["files::/a.md", "notes::n1"]);
		const withN = activatePanelTab(withA, "notes::n1");
		expect(withN.columnActive).toEqual(["files::/a.md", "notes::n1"]);
	});

	it("restores a v1 (pre-split) payload by migrating every tab into column 0", () => {
		const raw = {
			v: 1,
			tabs: [
				{ surface: "files", target: "/a.md", label: "a", readOnly: false, touchedAt: 1, dedupeKey: null },
				{ surface: "notes", target: "n1", label: "n", readOnly: false, touchedAt: 2, dedupeKey: null },
			],
			activeId: "files::/a.md",
		};
		const restored = restorePanelTabs(raw);
		expect(restored.split).toBe(false);
		expect(restored.tabs.every(t => t.column === 0)).toBe(true);
		expect(restored.activeId).toBe("files::/a.md");
		expect(restored.columnActive).toEqual(["files::/a.md", null]);
	});

	it("round-trips a split layout with per-column displays intact", () => {
		const s = splitBase();
		const back = restorePanelTabs(JSON.parse(JSON.stringify(serializePanelTabs(s))));
		expect(back).toEqual(s);
	});
});

// M1.12 tab-menu duplicate: same target, an independent instance. The wrinkle
// under test is identity — a copy that kept the source's id would upsert right
// over it, so the copy must derive a fresh dedupeKey while everything the
// surface renders from (surface + target) stays the same.
describe("duplicatePanelTab", () => {
	const oneFileTab = (): PanelTabState => upsertPanelTab(state([], null), desc("files", "/a.md"), { now: 1 });

	it("creates an independent instance with the same target, next to its source", () => {
		const out = duplicatePanelTab(oneFileTab(), "files::/a.md");

		expect(out.tabs).toHaveLength(2);
		const [source, copy] = out.tabs;
		expect(copy?.id).not.toBe(source?.id);
		expect(copy?.target).toBe("/a.md");
		expect(copy?.surface).toBe("files");
		// The copy sits right after its source and takes focus, the same reveal
		// contract a rail open follows.
		expect(ids(out)).toEqual(["files::/a.md", copy?.id]);
		expect(out.activeId).toBe(copy?.id);
	});

	it("never collides while duplicating a copy", () => {
		const once = duplicatePanelTab(oneFileTab(), "files::/a.md");
		const copy = once.tabs.find(t => t.id !== "files::/a.md");
		expect(copy === undefined).toBe(false);
		const twice = duplicatePanelTab(once, copy!.id);

		expect(twice.tabs.map(t => t.target)).toEqual(["/a.md", "/a.md", "/a.md"]);
		expect(new Set(twice.tabs.map(t => t.id)).size).toBe(3);
	});

	it("keeps the copy in the source's column under split", () => {
		let s = upsertPanelTab(state([], null), desc("files", "/a.md"), { now: 1 });
		s = upsertPanelTab(s, desc("notes", "n1"), { now: 2, column: 1 });
		s = { ...s, split: true, columnActive: ["files::/a.md", "notes::n1"] };

		const out = duplicatePanelTab(s, "files::/a.md");
		const source = out.tabs.find(t => t.id === "files::/a.md");
		const copy = out.tabs.find(t => t.id !== "files::/a.md" && t.surface === "files");
		expect(source === undefined).toBe(false);
		expect(copy === undefined).toBe(false);
		expect(copy!.column).toBe(source!.column);
		expect(out.columnActive[copy!.column]).toBe(copy!.id);
	});

	it("is a no-op for an unknown id", () => {
		const s = oneFileTab();
		expect(duplicatePanelTab(s, "nope")).toBe(s);
	});
});

// M1.12 rail modifier-click. An ordinary rail open is open-or-focus; the
// modifier means "another one of these". These cases pin that the difference is
// exactly one new instance and not a re-focus — same surface, same target, and
// a genuinely different id, which is what keeps the two from collapsing back
// into one on the next open.
describe("upsertPanelTab forceNew", () => {
	const oneNotesTab = (): PanelTabState => upsertPanelTab(state([], null), desc("notes"), { now: 1 });

	it("opens a new instance instead of focusing the existing one", () => {
		const first = oneNotesTab();
		expect(first.tabs).toHaveLength(1);

		const again = upsertPanelTab(first, desc("notes"), { now: 2, forceNew: true });

		expect(again.tabs).toHaveLength(2);
		expect(again.tabs[1]?.id).not.toBe(again.tabs[0]?.id);
		expect(again.tabs[1]?.surface).toBe("notes");
		expect(again.activeId).toBe(again.tabs[1]?.id);
	});

	it("behaves as an ordinary open when the instance does not exist yet", () => {
		// forceNew on a surface with nothing open must not invent a `#copy2`.
		const out = upsertPanelTab(state([], null), desc("notes"), { now: 2, forceNew: true });

		expect(out.tabs).toHaveLength(1);
		expect(out.tabs[0]?.id).toBe("notes::");
	});

	it("keeps a plain open an open-or-focus", () => {
		// The default is unchanged: without the modifier a second rail click lands
		// back on the tab already open rather than piling up copies.
		const first = oneNotesTab();
		const again = upsertPanelTab(first, desc("notes"), { now: 2 });

		expect(again.tabs).toHaveLength(1);
		expect(again.activeId).toBe("notes::");
	});

	it("a forced instance is itself duplicable without colliding", () => {
		const forced = upsertPanelTab(oneNotesTab(), desc("notes"), { now: 2, forceNew: true });
		const forcedId = forced.tabs[1]!.id;
		const forcedAgain = upsertPanelTab(forced, desc("notes"), { now: 3, forceNew: true });

		expect(forcedAgain.tabs).toHaveLength(3);
		expect(new Set(forcedAgain.tabs.map(t => t.id)).size).toBe(3);
		expect(forcedAgain.tabs.map(t => t.id)).toContain(forcedId);
	});

	it("carries the source's column and display", () => {
		let s = upsertPanelTab(state([], null), desc("notes"), { now: 1 });
		s = upsertPanelTab(s, desc("git"), { now: 2, column: 1 });
		s = { ...s, split: true, columnActive: ["notes::", "git::"] };

		const out = upsertPanelTab(s, desc("notes"), { now: 3, forceNew: true });

		// The copy joins the source's column, not the focused tab's — those
		// differ under split, which is the case this covers.
		const copy = out.tabs.find(t => t.surface === "notes" && t.id !== "notes::");
		expect(copy === undefined).toBe(false);
		expect(copy!.column).toBe(0);
		expect(out.columnActive[0]).toBe(copy!.id);
		// The flat array stays column-grouped: every column-0 tab before every
		// column-1 tab, which is the invariant the strip's rendering relies on.
		const columns = out.tabs.map(t => t.column);
		expect(columns).toEqual([...columns].sort());
	});
});

describe("compactionTabDescriptor", () => {
	it("persists only the compaction address and restores the same tab", () => {
		const descriptor = compactionTabDescriptor("c1", "压缩摘要");
		const opened = upsertPanelTab(EMPTY_PANEL_TAB_STATE, descriptor, { now: 1 });
		expect(opened.tabs[0]?.id).toBe("ext:panel.tab.compaction::c1");
		expect(opened.tabs[0]?.target).toBe("c1");
		expect(opened.tabs[0]?.readOnly).toBe(true);
		const restored = restorePanelTabs(JSON.parse(JSON.stringify(serializePanelTabs(opened))));
		expect(restored.tabs[0]?.id).toBe(opened.tabs[0]?.id);
		expect(restored.tabs[0]?.target).toBe("c1");
		expect(JSON.stringify(restored)).not.toContain("summary body");
	});
});

describe("toolPanelTabDescriptor", () => {
	it("accepts a successful tool's explicit panel request and rejects malformed or failed results", () => {
		const entry = {
			type: "message",
			id: "m1",
			parentId: null,
			timestamp: new Date(0).toISOString(),
			message: {
				role: "toolResult",
				toolCallId: "call1",
				toolName: "android_emulator",
				content: [],
				isError: false,
				timestamp: 0,
				details: {
					panelTab: {
						surface: "ext:panel.tab.android-emulator",
						target: "emulator-5554",
						dedupeKey: "emulator-5554",
						label: "Android · emulator-5554",
					},
				},
			},
		} as const;
		expect(toolPanelTabDescriptor(entry)).toEqual(entry.message.details.panelTab);
		expect(toolPanelTabDescriptor({ ...entry, message: { ...entry.message, isError: true } }) === null).toBe(true);
		expect(
			toolPanelTabDescriptor({
				...entry,
				message: { ...entry.message, details: { panelTab: { surface: "files", target: "README.md" } } },
			}),
		).toBeNull();
	});
});
