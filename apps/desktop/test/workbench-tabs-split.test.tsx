import "./happy-dom-shim";
import { afterEach, describe, expect, test } from "bun:test";
import { getLocaleSnapshot, setLocale } from "@musepi/client-core";
import {
	computeSplitDropZone,
	SplitDropOverlay,
	splitDropPreviewStyle,
} from "@musepi/client-core/src/components/shell/SplitDropOverlay";
import { GuiSessionStore } from "@musepi/client-core/src/lib/session-store";
import {
	closeOtherTabIds,
	closeTabsToRight,
	isPinnedTab,
	loadPinnedTabIds,
	orderTabsWithPinned,
	savePinnedTabIds,
	SessionTabsWorkbenchContext,
	togglePinTabId,
} from "@musepi/client-core/src/lib/session-tabs";
import {
	getSideSessionStore,
	registerSideSessionStore,
	subscribeSideSessionStoreRegistry,
	unregisterSideSessionStore,
} from "@musepi/client-core/src/lib/side-session-stores";
import {
	clampSplitRatio,
	closePane,
	collectLeafPanes,
	countLeafPanes,
	createSinglePane,
	DEFAULT_SPLIT_RATIO,
	findSiblingPaneId,
	MAX_SPLIT_RATIO,
	MIN_SPLIT_RATIO,
	movePaneToEdge,
	moveSessionToPane,
	resetRatio,
	setSplitRatio,
	splitPane,
	swapPanes,
} from "@musepi/client-core/src/lib/split-tree";
import { SplitPaneContainer, SplitPaneHeader } from "@musepi/client-ui-conversation/src/client/SplitPaneContainer";
import {
	SessionList,
	type SessionListNode,
	SplitGroupHoverContext,
	SplitVisibleSessionsContext,
} from "@musepi/client-ui-sidebar/src/client/SessionList";
import { type SessionTabRow, SessionTabsStrip } from "@musepi/client-ui-sidebar/src/client/SessionTabsStrip";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { appendSessionReferenceToken } from "../src/components/Composer";

const mounted: Root[] = [];
const hosts: HTMLElement[] = [];

function mount(node: React.ReactNode): HTMLElement {
	const host = document.createElement("div");
	host.id = "root";
	document.body.appendChild(host);
	hosts.push(host);
	const root = createRoot(host);
	mounted.push(root);
	act(() => {
		root.render(node);
	});
	return host;
}

function testInLocale(locale: "en-US" | "zh-CN", name: string, run: () => void): void {
	test(name, () => {
		const prev = getLocaleSnapshot();
		setLocale(locale);
		try {
			run();
		} finally {
			setLocale(prev);
		}
	});
}

afterEach(() => {
	while (mounted.length > 0) {
		const root = mounted.pop();
		if (root) act(() => root.unmount());
	}
	while (hosts.length > 0) hosts.pop()?.remove();
});

describe("4-way split-tree layout math", () => {
	test("splits in all 4 directions with before/after placement", () => {
		const base = createSinglePane("s-main", "Main", "primary");

		const right = splitPane(base, "primary", "right", "s-right", "Right");
		expect(right.root.kind).toBe("split");
		if (right.root.kind === "split") {
			expect(right.root.direction).toBe("row");
			expect(collectLeafPanes(right.root).map(p => p.sessionId)).toEqual(["s-main", "s-right"]);
		}

		const left = splitPane(base, "primary", "left", "s-left", "Left");
		expect(left.root.kind).toBe("split");
		if (left.root.kind === "split") {
			expect(left.root.direction).toBe("row");
			expect(collectLeafPanes(left.root).map(p => p.sessionId)).toEqual(["s-left", "s-main"]);
		}

		const bottom = splitPane(base, "primary", "bottom", "s-bottom", "Bottom");
		expect(bottom.root.kind).toBe("split");
		if (bottom.root.kind === "split") {
			expect(bottom.root.direction).toBe("col");
			expect(collectLeafPanes(bottom.root).map(p => p.sessionId)).toEqual(["s-main", "s-bottom"]);
		}

		const top = splitPane(base, "primary", "top", "s-top", "Top");
		expect(top.root.kind).toBe("split");
		if (top.root.kind === "split") {
			expect(top.root.direction).toBe("col");
			expect(collectLeafPanes(top.root).map(p => p.sessionId)).toEqual(["s-top", "s-main"]);
		}
	});

	test("clamps ratios strictly to [0.2, 0.8] and resetRatio restores 0.5", () => {
		expect(MIN_SPLIT_RATIO).toBe(0.2);
		expect(MAX_SPLIT_RATIO).toBe(0.8);
		expect(clampSplitRatio(0.05)).toBe(0.2);
		expect(clampSplitRatio(0.95)).toBe(0.8);
		expect(clampSplitRatio(Number.NaN)).toBe(DEFAULT_SPLIT_RATIO);

		const base = createSinglePane("s-1", "One", "primary");
		const { root } = splitPane(base, "primary", "right", "s-2", "Two");
		expect(root.kind).toBe("split");
		if (root.kind !== "split") return;

		const widened = setSplitRatio(root, root.id, 0.74);
		expect(widened.kind).toBe("split");
		if (widened.kind === "split") expect(widened.ratio).toBe(0.74);

		const reset = resetRatio(widened, root.id);
		expect(reset.kind).toBe("split");
		if (reset.kind === "split") expect(reset.ratio).toBe(0.5);
	});

	test("swapPanes swaps leaf positions cleanly and moveSessionToPane updates target leaf", () => {
		const base = createSinglePane("s-1", "Primary", "primary");
		const step1 = splitPane(base, "primary", "right", "s-2", "Second");
		const step2 = splitPane(step1.root, step1.newPaneId!, "bottom", "s-3", "Third");
		const secondId = step1.newPaneId!;
		const thirdId = step2.newPaneId!;

		expect(findSiblingPaneId(step2.root, secondId)).toBe(thirdId);
		expect(findSiblingPaneId(step2.root, thirdId)).toBe(secondId);

		const swapped = swapPanes(step2.root, "primary", thirdId);
		expect(collectLeafPanes(swapped).map(p => p.id)).toEqual([thirdId, secondId, "primary"]);
		expect(collectLeafPanes(swapped).map(p => p.sessionId)).toEqual(["s-3", "s-2", "s-1"]);

		// No-op when either id is missing or identical.
		expect(swapPanes(swapped, "primary", "primary")).toBe(swapped);
		expect(swapPanes(swapped, "primary", "missing")).toBe(swapped);

		const moved = moveSessionToPane(swapped, secondId, "s-99", "Moved");
		expect(collectLeafPanes(moved).find(p => p.id === secondId)).toMatchObject({
			sessionId: "s-99",
			label: "Moved",
		});

		// Collapses cleanly back to 1 leaf when closing panes.
		const twoLeft = closePane(moved, thirdId);
		expect(countLeafPanes(twoLeft)).toBe(2);
		const oneLeft = closePane(twoLeft, secondId);
		expect(oneLeft.kind).toBe("leaf");
		if (oneLeft.kind === "leaf") expect(oneLeft.id).toBe("primary");
	});
});

describe("SplitDropOverlay quadrant hit-testing & preview rendering", () => {
	const rect = { left: 100, top: 50, width: 400, height: 300 };

	test("maps 28% edge zones to 4-way split directions and core to center", () => {
		// Outside bounds -> null.
		expect(computeSplitDropZone(50, 150, rect) === null).toBe(true);
		expect(computeSplitDropZone(200, 20, rect) === null).toBe(true);
		expect(computeSplitDropZone(200, 150, { left: 0, top: 0, width: 0, height: 100 }) === null).toBe(true);

		// Edge zones (28% of 400 = 112px horizontally; 28% of 300 = 84px vertically).
		expect(computeSplitDropZone(140, 200, rect)).toBe("left");
		expect(computeSplitDropZone(470, 200, rect)).toBe("right");
		expect(computeSplitDropZone(300, 80, rect)).toBe("top");
		expect(computeSplitDropZone(300, 320, rect)).toBe("bottom");

		// Middle core -> center.
		expect(computeSplitDropZone(300, 200, rect)).toBe("center");

		// Corner tie-break picks closer normalized edge.
		expect(computeSplitDropZone(108, 120, rect)).toBe("left");
		expect(computeSplitDropZone(180, 56, rect)).toBe("top");
	});

	test("preview inset style covers exact resulting split half", () => {
		expect(splitDropPreviewStyle("left").right).toBe("50%");
		expect(splitDropPreviewStyle("right").left).toBe("50%");
		expect(splitDropPreviewStyle("top").bottom).toBe("50%");
		expect(splitDropPreviewStyle("bottom").top).toBe("50%");
		expect(splitDropPreviewStyle("center")).toEqual({ top: "6px", right: "6px", bottom: "6px", left: "6px" });
	});

	testInLocale("en-US", "renders translucent drop preview only when active with a zone", () => {
		const inactive = mount(<SplitDropOverlay active={false} zone="right" label="Alpha" />);
		expect(inactive.querySelector(".gui-split-drop-overlay") === null).toBe(true);

		const active = mount(<SplitDropOverlay active zone="left" label="Bot Workspace" />);
		const overlay = active.querySelector<HTMLElement>(".gui-split-drop-overlay");
		expect(overlay === null).toBe(false);
		expect(overlay?.getAttribute("data-split-drop-zone")).toBe("left");
		expect(overlay?.textContent).toContain("Split Left");
		expect(overlay?.textContent).toContain("Bot Workspace");
	});
});

describe("SessionTabsStrip workbench refactor", () => {
	test("pin/unpin, closeTabsToRight, and persistence helpers obey workbench rules", () => {
		const mem = new Map<string, string>();
		const storage = {
			getItem: (k: string) => mem.get(k) ?? null,
			setItem: (k: string, v: string) => void mem.set(k, v),
		};

		let pinned = togglePinTabId([], "b");
		expect(isPinnedTab(pinned, "b")).toBe(true);
		savePinnedTabIds(pinned, storage);
		expect(loadPinnedTabIds(storage)).toEqual(["b"]);

		expect(orderTabsWithPinned(["a", "b", "c", "d"], pinned)).toEqual(["b", "a", "c", "d"]);
		expect(closeTabsToRight(["b", "a", "c", "d"], "a", pinned)).toEqual(["b", "a"]);
		expect(closeOtherTabIds(["b", "a", "c"], "c", pinned)).toEqual(["b", "c"]);

		pinned = togglePinTabId(pinned, "b");
		expect(isPinnedTab(pinned, "b")).toBe(false);
	});

	testInLocale("en-US", "bot tabs never render italic, pinned tabs stay compact, and middle-click closes", () => {
		const events: [string, string][] = [];
		const rows: SessionTabRow[] = [
			{ id: "p1", label: "Pinned Work", working: false, unread: false, pinned: true },
			{
				id: "bot-1",
				label: "Violet Bot",
				working: true,
				unread: false,
				draft: true,
				bot: { face: <span className="test-bot-face" />, tint: "#8b5cf6" },
			},
			{ id: "prev-1", label: "Preview Note", working: false, unread: false },
		];

		const host = mount(
			<SessionTabsStrip
				tabs={rows}
				activeId="bot-1"
				previewTabId="prev-1"
				pinnedIds={["p1"]}
				onSelect={id => events.push(["select", id])}
				onKeepOpen={id => events.push(["keep", id])}
				onRename={id => events.push(["rename", id])}
				onCopyId={id => events.push(["copy", id])}
				onExport={id => events.push(["export", id])}
				onOpenMiniChat={id => events.push(["mini", id])}
				onMoveToWorktree={id => events.push(["worktree", id])}
				onArchive={id => events.push(["archive", id])}
				onDelete={id => events.push(["delete", id])}
				onCloseOthers={id => events.push(["closeOthers", id])}
				onClose={id => events.push(["close", id])}
				onCloseToRight={id => events.push(["closeToRight", id])}
				onTogglePin={id => events.push(["togglePin", id])}
				onNewSession={() => events.push(["new", ""])}
				onSplitRight={id => events.push(["splitRight", id])}
				onSplitDown={id => events.push(["splitDown", id])}
				onReorder={() => {}}
			/>,
		);

		const slots = Array.from(host.querySelectorAll<HTMLElement>(".gui-session-tab-slot"));
		expect(slots).toHaveLength(3);
		expect(slots[0]?.getAttribute("data-pinned")).toBe("true");
		// Pinned tab hides the direct close button so accidental clicks don't dismiss it.
		expect(slots[0]?.querySelector("button[aria-label='Close tab']") === null).toBe(true);

		// Bot tab carries --tab-tint, avatar + bot dot, live pulse dot, and is NOT italic.
		const botTab = slots[1]!.querySelector<HTMLElement>(".gui-session-tab")!;
		expect(botTab.getAttribute("data-bot-tab")).toBe("");
		expect(botTab.style.getPropertyValue("--tab-tint")).toBe("#8b5cf6");
		expect(botTab.querySelector(".gui-session-tab-label--preview") === null).toBe(true);
		expect(botTab.querySelector(".gui-session-tab-bot-dot") === null).toBe(false);
		expect(botTab.querySelector(".gui-session-tab-working") === null).toBe(false);

		// Unpinned non-bot preview tab IS italic.
		const previewTab = slots[2]!.querySelector<HTMLElement>(".gui-session-tab")!;
		expect(previewTab.querySelector(".gui-session-tab-label--preview") === null).toBe(false);

		// Middle-click closes cleanly.
		act(() => {
			previewTab.dispatchEvent(new MouseEvent("auxclick", { bubbles: true, button: 1 }));
		});
		expect(events).toContainEqual(["close", "prev-1"]);

		// Strip trailing quick actions fire + New, Split Right, Split Down.
		const newBtn = host.querySelector<HTMLButtonElement>("button[aria-label='New session']")!;
		const splitRightBtn = host.querySelector<HTMLButtonElement>("button[aria-label='Split right']")!;
		const splitDownBtn = host.querySelector<HTMLButtonElement>("button[aria-label='Split down']")!;
		act(() => {
			newBtn.click();
			splitRightBtn.click();
			splitDownBtn.click();
		});
		expect(events).toContainEqual(["new", ""]);
		expect(events).toContainEqual(["splitRight", "bot-1"]);
		expect(events).toContainEqual(["splitDown", "bot-1"]);

		// Context menu includes Pin/Unpin, Split Right, Split Down, and Close Tabs to Right.
		act(() => {
			botTab.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 40, clientY: 40 }));
		});
		const menuButtons = Array.from(host.querySelectorAll<HTMLButtonElement>("[role='menuitem']"));
		const labels = menuButtons.map(b => b.textContent);
		expect(labels).toContain("Pin tab");
		expect(labels).toContain("Split right");
		expect(labels).toContain("Split down");
		expect(labels).toContain("Close tabs to the right");

		const closeRightItem = menuButtons.find(b => b.textContent === "Close tabs to the right")!;
		act(() => closeRightItem.click());
		expect(events).toContainEqual(["closeToRight", "bot-1"]);

		// Context menu on a pinned tab offers Unpin tab.
		const pinnedTab = slots[0]!.querySelector<HTMLElement>(".gui-session-tab")!;
		act(() => {
			pinnedTab.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 20, clientY: 40 }));
		});
		const unpinItem = Array.from(host.querySelectorAll<HTMLButtonElement>("[role='menuitem']")).find(
			b => b.textContent === "Unpin tab",
		);
		expect(unpinItem === undefined).toBe(false);
		act(() => unpinItem!.click());
		expect(events).toContainEqual(["togglePin", "p1"]);
	});

	testInLocale("en-US", "reads workbench callbacks seamlessly through SessionTabsWorkbenchContext", () => {
		const splitCalls: string[] = [];
		const host = mount(
			<SessionTabsWorkbenchContext.Provider
				value={{
					pinnedIds: ["a"],
					onSplitRight: id => splitCalls.push(`right:${id}`),
					onSplitDown: id => splitCalls.push(`down:${id}`),
				}}
			>
				<SessionTabsStrip
					tabs={[
						{ id: "a", label: "Alpha", working: false, unread: false },
						{ id: "b", label: "Beta", working: false, unread: false },
					]}
					activeId="a"
					previewTabId={null}
					onSelect={() => {}}
					onKeepOpen={() => {}}
					onRename={() => {}}
					onCopyId={() => {}}
					onExport={() => {}}
					onOpenMiniChat={() => {}}
					onMoveToWorktree={() => {}}
					onArchive={() => {}}
					onDelete={() => {}}
					onCloseOthers={() => {}}
					onClose={() => {}}
					onReorder={() => {}}
				/>
			</SessionTabsWorkbenchContext.Provider>,
		);

		const firstSlot = host.querySelector<HTMLElement>("[data-session-tab-id='a']");
		expect(firstSlot?.getAttribute("data-pinned")).toBe("true");
		const splitRightBtn = host.querySelector<HTMLButtonElement>("button[aria-label='Split right']")!;
		act(() => splitRightBtn.click());
		expect(splitCalls).toEqual(["right:a"]);
	});
});

describe("SplitPaneContainer & SplitPaneHeader interactions", () => {
	testInLocale(
		"en-US",
		"double-click divider resets ratio, header buttons fire split/swap/close, and overlay mounts on target leaf",
		() => {
			const base = createSinglePane("s-1", "Primary", "primary");
			const { root, newPaneId } = splitPane(base, "primary", "right", "s-2", "Secondary");
			expect(root.kind).toBe("split");
			if (root.kind !== "split" || !newPaneId) return;
			const skewed = setSplitRatio(root, root.id, 0.7);

			const actions: string[] = [];
			const host = mount(
				<SplitPaneContainer
					root={skewed}
					focusedPaneId="primary"
					onFocusPane={id => actions.push(`focus:${id}`)}
					onResizeSplit={(splitId, ratio) => actions.push(`resize:${splitId}:${ratio.toFixed(2)}`)}
					onResetSplit={splitId => actions.push(`reset:${splitId}`)}
					onSplitPane={(paneId, dir) => actions.push(`split:${paneId}:${dir}`)}
					onSwapPanes={(a, b) => actions.push(`swap:${a}:${b}`)}
					onClosePane={paneId => actions.push(`close:${paneId}`)}
					activeDropTarget={{ paneId: newPaneId, zone: "bottom", label: "Dragged Session" }}
					renderPane={(leaf, ctx) => (
						<SplitPaneHeader
							title={leaf.label ?? "Pane"}
							focused={ctx.focused}
							onSplitRight={ctx.onSplitRight}
							onSplitDown={ctx.onSplitDown}
							onSwap={ctx.canSwap ? ctx.onSwap : undefined}
							onClose={ctx.onClose}
						/>
					)}
				/>,
			);

			// Double-clicking separator invokes onResetSplit.
			const sep = host.querySelector<HTMLElement>("[role='separator']")!;
			expect(sep.getAttribute("aria-valuenow")).toBe("70");
			act(() => {
				sep.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
			});
			expect(actions).toContain(`reset:${root.id}`);

			// Keyboard ArrowRight nudges ratio by +0.05.
			act(() => {
				sep.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
			});
			expect(actions).toContain(`resize:${root.id}:0.75`);

			// Active drop target renders SplitDropOverlay inside the targeted leaf pane only.
			const targetLeaf = host.querySelector<HTMLElement>(`[data-split-pane-id='${newPaneId}']`)!;
			const primaryLeaf = host.querySelector<HTMLElement>("[data-split-pane-id='primary']")!;
			expect(targetLeaf.querySelector(".gui-split-drop-overlay")?.getAttribute("data-split-drop-zone")).toBe(
				"bottom",
			);
			expect(primaryLeaf.querySelector(".gui-split-drop-overlay") === null).toBe(true);

			// Header quick actions on primary pane trigger split right, split down, swap, close.
			act(() => {
				primaryLeaf.querySelector<HTMLButtonElement>("button[aria-label='Split right']")!.click();
				primaryLeaf.querySelector<HTMLButtonElement>("button[aria-label='Split down']")!.click();
				primaryLeaf.querySelector<HTMLButtonElement>("button[aria-label='Swap panes']")!.click();
				primaryLeaf.querySelector<HTMLButtonElement>("button[aria-label='Close pane']")!.click();
			});
			expect(actions).toContain("split:primary:right");
			expect(actions).toContain("split:primary:bottom");
			expect(actions).toContain(`swap:primary:${newPaneId}`);
			expect(actions).toContain("close:primary");
		},
	);
});

describe("Split polish regressions", () => {
	test("movePaneToEdge preserves primary identity and session when dragging primary to a sibling edge", () => {
		const base = createSinglePane("s-1", "Initial", "primary");
		const step1 = splitPane(base, "primary", "right", "s-2", "Second");
		const secondId = step1.newPaneId!;
		const moved = movePaneToEdge(step1.root, "primary", secondId, "bottom");
		const leaves = collectLeafPanes(moved);
		expect(leaves.map(l => l.id)).toEqual([secondId, "primary"]);
		expect(leaves.map(l => l.sessionId)).toEqual(["s-2", "s-1"]);
		expect(leaves.find(l => l.id === "primary")?.label).toBe("Initial");
	});

	testInLocale("zh-CN", "SplitDropOverlay center zone defaults to reference and supports swap/replace", () => {
		const refHost = mount(<SplitDropOverlay active zone="center" label="目标会话" />);
		expect(refHost.querySelector("[data-split-center-mode='reference']") === null).toBe(false);
		expect(refHost.textContent).toContain("松手添加会话引用");

		const swapHost = mount(<SplitDropOverlay active zone="center" centerMode="swap" label="目标会话" />);
		expect(swapHost.querySelector("[data-split-center-mode='swap']") === null).toBe(false);
		expect(swapHost.textContent).toContain("交换分栏");

		const replaceHost = mount(<SplitDropOverlay active zone="center" centerMode="replace" label="Bot 会话" />);
		expect(replaceHost.querySelector("[data-split-center-mode='replace']") === null).toBe(false);
		expect(replaceHost.textContent).toContain("在此处打开");
	});

	test("SessionList highlights all visible split sessions while keeping thumb on focused row", () => {
		const ts = new Date().toISOString();
		const nodes: SessionListNode[] = ["s1", "s2", "s3"].map(id => ({
			entry: { type: "session", id, parentId: null, timestamp: ts, updatedAt: ts, label: id },
			children: [],
		}));
		const host = mount(
			<SplitVisibleSessionsContext.Provider value={new Set(["s1", "s2"])}>
				<SessionList nodes={nodes} selectedId="s1" onSelect={() => {}} />
			</SplitVisibleSessionsContext.Provider>,
		);
		expect(host.querySelectorAll(".gui-session-row-active")).toHaveLength(1);
		expect(host.querySelectorAll("[data-thumb-active]")).toHaveLength(1);
		expect(host.querySelectorAll(".gui-session-row-split-visible")).toHaveLength(1);
		expect(host.querySelector("[data-session-id='s2'] .gui-session-row-split-visible") === null).toBe(false);
		expect(host.querySelector("[data-session-id='s3'] .gui-session-row-split-visible") === null).toBe(true);
	});

	test("appendSessionReferenceToken emits exactly one @ prefix and deduplicates", () => {
		const once = appendSessionReferenceToken("", "abc-123");
		expect(once).toBe("@history://abc-123 ");
		expect(appendSessionReferenceToken(once, "abc-123")).toBe(once);
	});

	test("SplitGroupHoverContext highlights all members of a saved split group on hover", () => {
		const ts = new Date().toISOString();
		const nodes: SessionListNode[] = ["s1", "s2", "s3"].map(id => ({
			entry: { type: "session", id, parentId: null, timestamp: ts, updatedAt: ts, label: id },
			children: [],
		}));
		let hovered = false;
		const setHovered = (next: boolean) => {
			hovered = next;
		};
		const host = mount(
			<SplitGroupHoverContext.Provider value={{ memberIds: new Set(["s1", "s2"]), hovered: true, setHovered }}>
				<SessionList nodes={nodes} selectedId="s3" onSelect={() => {}} />
			</SplitGroupHoverContext.Provider>,
		);
		expect(host.querySelectorAll(".gui-session-row-split-group-hover")).toHaveLength(2);
		expect(host.querySelector("[data-session-id='s1'] .gui-session-row-split-group-hover") === null).toBe(false);
		expect(host.querySelector("[data-session-id='s2'] .gui-session-row-split-group-hover") === null).toBe(false);
		expect(host.querySelector("[data-session-id='s3'] .gui-session-row-split-group-hover") === null).toBe(true);
		const row1 = host.querySelector<HTMLElement>("[data-session-id='s1'] .gui-session-row")!;
		act(() => {
			row1.dispatchEvent(new MouseEvent("mouseleave", { bubbles: true }));
		});
		expect(hovered).toBe(false);
	});

	test("side-session store registry exposes live stores and notifies subscribers for right-panel focus sync", () => {
		const store = new GuiSessionStore("side-focus-test", { entries: [], cursor: 0 }, "/work");
		let events = 0;
		const unsub = subscribeSideSessionStoreRegistry(() => {
			events += 1;
		});
		try {
			expect(getSideSessionStore("side-focus-test")).toBeNull();
			registerSideSessionStore(store);
			expect(getSideSessionStore("side-focus-test")).toBe(store);
			expect(events).toBe(1);
			unregisterSideSessionStore("side-focus-test");
			expect(getSideSessionStore("side-focus-test")).toBeNull();
			expect(events).toBe(2);
		} finally {
			unsub();
			store.dispose();
		}
	});
});
