import "./happy-dom-shim";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "bun:test";
import { getLocaleSnapshot, setLocale } from "@musepi/client-core";
import {
	canSplitDropSession,
	computeSplitDropZone,
	SplitDropOverlay,
} from "@musepi/client-core/src/components/shell/SplitDropOverlay";
import {
	CHAT_WIDTH_STORAGE_KEY,
	computeTabDropInsertIndex,
	getActiveSidebarSessionDrag,
	hasSidebarSessionDrag,
	readChatReadingWidth,
	readSidebarSessionDragData,
	SessionTabsWorkbenchContext,
	setActiveSidebarSessionDrag,
	TAB_DROP_HYSTERESIS_PX,
	tabDropInsertToOverId,
	toggleChatReadingWidth,
	WORKBENCH_SESSION_DRAG_MIME,
	writeChatReadingWidth,
	writeSidebarSessionDragData,
} from "@musepi/client-core/src/lib/session-tabs";
import {
	canSplitPaneWithSession,
	collectLeafPanes,
	countLeafPanes,
	createSinglePane,
	isSelfSplitBlocked,
	splitPane,
	swapPanes,
} from "@musepi/client-core/src/lib/split-tree";
import { withSessionReferences } from "@musepi/client-ui-composer/src/composer/session-references";
import { SplitPaneContainer, SplitPaneHeader } from "@musepi/client-ui-conversation/src/client/SplitPaneContainer";
import { type SessionTabRow, SessionTabsStrip } from "@musepi/client-ui-sidebar/src/client/SessionTabsStrip";
import { act, useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { appendSessionReferenceToken, Composer } from "../src/components/Composer";
import {
	type SessionEngineResponse,
	WorkbenchEngineSwitcher,
} from "../src/components/composer/WorkbenchEngineSwitcher";
import type { RpcClient } from "../src/lib/rpc";

const previousLocale = getLocaleSnapshot();
const roots = new Set<Root>();

beforeEach(() => {
	setLocale("en-US");
	setActiveSidebarSessionDrag(null);
	localStorage.removeItem(CHAT_WIDTH_STORAGE_KEY);
});

afterEach(async () => {
	for (const root of roots) await act(async () => root.unmount());
	roots.clear();
	document.body.innerHTML = "";
	setActiveSidebarSessionDrag(null);
});

afterAll(() => {
	setLocale(previousLocale);
});

async function flush(frames = 4): Promise<void> {
	await act(async () => {
		for (let i = 0; i < frames; i++) await Bun.sleep(8);
	});
}

async function mount(node: React.ReactNode): Promise<HTMLElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	roots.add(root);
	await act(async () => {
		root.render(node);
	});
	await flush();
	return host;
}

function makeStubRpc(initialEngine = "native") {
	let engine = initialEngine;
	const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
	const rows = [
		{
			id: "opencode",
			name: "OpenCode",
			kind: "acp",
			command: "/usr/local/bin/opencode",
			version: "2.4.6",
			detected: true,
			signedIn: true,
			loginState: true,
			drivable: true,
		},
		{
			id: "codex",
			name: "Codex",
			kind: "codex",
			command: "/usr/local/bin/codex",
			version: "0.9.1",
			detected: true,
			signedIn: true,
			loginState: true,
			drivable: true,
		},
	];
	const rpc = {
		request: async (method: string, params: Record<string, unknown> = {}) => {
			calls.push({ method, params });
			if (method === "localAgents.list" || method === "localAgents.refresh") return rows;
			if (method === "session.getEngine") {
				return {
					ok: true,
					sessionId: String(params.sessionId ?? "sess-1"),
					engine,
					localAgent:
						engine === "native"
							? null
							: {
									route: engine,
									engineId: "opencode",
									bindingId: "opencode",
									name: "OpenCode",
									kind: "acp",
									driver: "acp",
									capabilities: {
										streaming: true,
										tools: true,
										mcp: true,
										models: true,
										modes: true,
										effort: true,
									},
									connected: true,
								},
				} satisfies SessionEngineResponse;
			}
			if (method === "session.setEngine") {
				engine = String(params.engine ?? "native");
				return { ok: true, sessionId: String(params.sessionId ?? "sess-1"), engine, localAgent: null };
			}
			if (method === "models.listAvailable") return [];
			if (method === "settings.get") return {};
			if (method === "connectors.list") return { connectors: [] };
			if (method === "plugins.slots") return { components: [] };
			return {};
		},
		addEventListener: () => () => {},
	} as unknown as RpcClient;
	return { rpc, calls };
}

describe("Wave 8.1 — Empty-state ACP runtime switcher vs locked started session", () => {
	it("allows selecting pending runtime on empty draft (sessionId = null) without calling session.setEngine", async () => {
		const { rpc, calls } = makeStubRpc("native");
		const picked: string[] = [];
		const host = await mount(
			<WorkbenchEngineSwitcher
				rpc={rpc}
				sessionId={null}
				engine="native"
				onEngineChange={next => picked.push(next.engine)}
			/>,
		);

		const trigger = host.querySelector<HTMLButtonElement>("[data-workbench-engine-trigger]");
		expect(trigger?.getAttribute("data-locked")).toBe("false");

		await act(async () => trigger?.click());
		await flush();

		const opencodeOption = document.body.querySelector<HTMLButtonElement>(
			"[data-workbench-engine-option='local:opencode']",
		);
		expect(opencodeOption !== null).toBe(true);
		await act(async () => opencodeOption?.click());
		await flush();

		expect(picked).toEqual(["local:opencode"]);
		expect(calls.some(c => c.method === "session.setEngine")).toBe(false);
	});

	it("locks runtime switcher when hasMessages=true and offers Start new session instead of mutating session.setEngine", async () => {
		const { rpc, calls } = makeStubRpc("local:opencode");
		const startedNewWith: Array<string | undefined> = [];
		const host = await mount(
			<WorkbenchEngineSwitcher
				rpc={rpc}
				sessionId="sess-started"
				hasMessages
				onStartNewSession={nextEngine => startedNewWith.push(nextEngine)}
			/>,
		);

		const trigger = host.querySelector<HTMLButtonElement>("[data-workbench-engine-trigger]");
		expect(trigger?.getAttribute("data-locked")).toBe("true");
		expect(trigger?.getAttribute("aria-readonly")).toBe("true");

		await act(async () => trigger?.click());
		await flush();

		const lockedBanner = document.body.querySelector("[data-workbench-engine-locked='true']");
		expect(lockedBanner !== null).toBe(true);
		expect(lockedBanner?.textContent ?? "").toContain("locked");

		// Clicking another runtime while locked triggers onStartNewSession rather than session.setEngine.
		const codexOption = document.body.querySelector<HTMLButtonElement>(
			"[data-workbench-engine-option='local:codex']",
		);
		await act(async () => codexOption?.click());
		await flush();
		expect(calls.some(c => c.method === "session.setEngine")).toBe(false);
		expect(startedNewWith).toEqual(["local:codex"]);

		// Clicking explicit "Start new session with another runtime" button starts a fresh session.
		await act(async () => trigger?.click());
		await flush();
		const startNewBtn = document.body.querySelector<HTMLButtonElement>("[data-workbench-engine-start-new]");
		expect(startNewBtn !== null).toBe(true);
		await act(async () => startNewBtn?.click());
		expect(startedNewWith).toEqual(["local:codex", undefined]);
	});
});

describe("Wave 8.2 — Anti-flicker commit-on-drop horizontal tab reorder", () => {
	it("applies midpoint hysteresis so jitter around a tab boundary never oscillates dropInsertIndex", () => {
		const slots = [
			{ id: "a", left: 0, right: 100 }, // mid 50
			{ id: "b", left: 100, right: 200 }, // mid 150
			{ id: "c", left: 200, right: 300 }, // mid 250
		];

		expect(computeTabDropInsertIndex(170, slots, null)).toBe(2);
		// Moving back to 146 is within TAB_DROP_HYSTERESIS_PX (8px) of mid 150 -> holds index 2 without flickering!
		expect(computeTabDropInsertIndex(150 - (TAB_DROP_HYSTERESIS_PX - 2), slots, 2)).toBe(2);
		// Crossing clearly past hysteresis band (150 - 10 = 140) transitions cleanly to index 1.
		expect(computeTabDropInsertIndex(150 - (TAB_DROP_HYSTERESIS_PX + 2), slots, 2)).toBe(1);

		// Mapping insertIndex to overId skips no-op adjacent boundaries and maps real moves accurately.
		expect(tabDropInsertToOverId(["a", "b", "c"], "a", 0)).toBeNull();
		expect(tabDropInsertToOverId(["a", "b", "c"], "a", 1)).toBeNull();
		expect(tabDropInsertToOverId(["a", "b", "c"], "a", 2)).toBe("b");
		expect(tabDropInsertToOverId(["a", "b", "c"], "a", 3)).toBe("c");
		expect(tabDropInsertToOverId(["a", "b", "c"], "c", 0)).toBe("a");
		expect(tabDropInsertToOverId(["a", "b", "c"], "c", 1)).toBe("b");
	});

	it("renders vertical drop-insertion line while dragging horizontally and commits onReorder ONCE on pointerup", async () => {
		const reorders: Array<[string, string]> = [];
		const tabs: SessionTabRow[] = [
			{ id: "t1", label: "First", working: false, unread: false },
			{ id: "t2", label: "Second", working: false, unread: false },
			{ id: "t3", label: "Third", working: false, unread: false },
		];

		const host = await mount(
			<SessionTabsStrip
				tabs={tabs}
				activeId="t1"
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
				onReorder={(a, b) => reorders.push([a, b])}
			/>,
		);

		const scrollEl = host.querySelector<HTMLElement>(".gui-session-tabs-scroll")!;
		scrollEl.getBoundingClientRect = () =>
			({
				left: 0,
				right: 360,
				top: 0,
				bottom: 40,
				width: 360,
				height: 40,
				x: 0,
				y: 0,
				toJSON: () => ({}),
			}) as DOMRect;
		const slotEls = Array.from(host.querySelectorAll<HTMLElement>("[data-session-tab-id]"));
		slotEls.forEach((el, idx) => {
			el.getBoundingClientRect = () =>
				({
					left: idx * 120,
					right: (idx + 1) * 120,
					top: 4,
					bottom: 34,
					width: 120,
					height: 30,
					x: idx * 120,
					y: 4,
					toJSON: () => ({}),
				}) as DOMRect;
		});

		// Begin drag on tab 1 (left: 0..120, mid 60) and move across tab 2 & tab 3 without releasing.
		await act(async () => {
			slotEls[0]!.dispatchEvent(
				new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 1, clientX: 40, clientY: 20 }),
			);
			window.dispatchEvent(
				new PointerEvent("pointermove", { bubbles: true, pointerId: 1, clientX: 195, clientY: 20 }),
			);
			window.dispatchEvent(
				new PointerEvent("pointermove", { bubbles: true, pointerId: 1, clientX: 315, clientY: 20 }),
			);
		});

		// ZERO live mutations during pointermove!
		expect(reorders).toHaveLength(0);
		const dropLine = host.querySelector<HTMLElement>(".gui-session-tab-drop-line");
		expect(dropLine !== null).toBe(true);
		expect(dropLine?.getAttribute("data-drop-insert-index")).toBe("3");

		// Release -> commits ONCE cleanly.
		await act(async () => {
			window.dispatchEvent(
				new PointerEvent("pointerup", { bubbles: true, pointerId: 1, clientX: 315, clientY: 20 }),
			);
		});

		expect(reorders).toEqual([["t1", "t3"]]);
		expect(host.querySelector(".gui-session-tab-drop-line") === null).toBe(true);
	});
});

describe("Wave 8.3 — Forbid splitting a single session against itself", () => {
	it("blocks self-split in split-tree, SplitDropOverlay, SplitPaneContainer, and single-tab SessionTabsStrip", async () => {
		const single = createSinglePane("s-only", "Only", "primary");
		expect(isSelfSplitBlocked("s-only", "s-only")).toBe(true);
		expect(isSelfSplitBlocked("s-only", "s-other")).toBe(false);
		expect(canSplitPaneWithSession(single, "primary", "s-only")).toBe(false);
		expect(canSplitPaneWithSession(single, "primary", "s-other")).toBe(true);

		// splitPane refuses creating two panes for the same sessionId.
		const blocked = splitPane(single, "primary", "right", "s-only", "Only");
		expect(blocked.newPaneId).toBeNull();
		expect(countLeafPanes(blocked.root)).toBe(1);

		// computeSplitDropZone suppresses directional split when allowDirectionalSplit=false.
		const rect = { left: 0, top: 0, width: 400, height: 300 };
		expect(canSplitDropSession("s-only", "s-only")).toBe(false);
		expect(canSplitDropSession("s-other", "s-only")).toBe(true);
		expect(computeSplitDropZone(20, 150, rect, undefined, { allowDirectionalSplit: false })).toBeNull();

		// SplitDropOverlay renders nothing when draggedSessionId === targetSessionId.
		const selfOverlay = await mount(
			<SplitDropOverlay active zone="right" label="Only" draggedSessionId="s-only" targetSessionId="s-only" />,
		);
		expect(selfOverlay.querySelector(".gui-split-drop-overlay") === null).toBe(true);

		// SplitPaneContainer suppresses overlay on the leaf showing the same sessionId.
		const two = splitPane(single, "primary", "right", "s-2", "Second");
		const splitHost = await mount(
			<SplitPaneContainer
				root={two.root}
				focusedPaneId="primary"
				onFocusPane={() => {}}
				onResizeSplit={() => {}}
				onSplitPane={() => {}}
				onClosePane={() => {}}
				activeDropTarget={{ paneId: "primary", zone: "right", label: "Only", sessionId: "s-only" }}
				renderPane={leaf => <div>{leaf.label}</div>}
			/>,
		);
		expect(splitHost.querySelector(".gui-split-drop-overlay") === null).toBe(true);

		// Single-tab SessionTabsStrip disables Split Right / Split Down actions.
		const stripHost = await mount(
			<SessionTabsStrip
				tabs={[{ id: "s-only", label: "Only", working: false, unread: false }]}
				activeId="s-only"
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
				onSplitRight={() => {}}
				onSplitDown={() => {}}
				onReorder={() => {}}
			/>,
		);
		expect(stripHost.querySelector<HTMLButtonElement>("button[aria-label='Split right']")?.disabled).toBe(true);
		expect(stripHost.querySelector<HTMLButtonElement>("button[aria-label='Split down']")?.disabled).toBe(true);
	});
});

describe("Wave 8.4 & 8.5 — Independent right dock outside splits & zero-reload split/swap", () => {
	it("keeps right dock outside SplitPaneContainer and never remounts pane subtrees on split or swap", async () => {
		let primaryMountCount = 0;
		let sideMountCount = 0;

		function TrackedPane({ id, onMount }: { id: string; onMount: () => void }) {
			useEffect(() => {
				onMount();
			}, []);
			return <div data-tracked-pane={id}>{id}</div>;
		}

		function SplitSlot({ host }: { host: HTMLDivElement }) {
			const refCb = useCallback(
				(slot: HTMLDivElement | null) => {
					if (slot && host.parentElement !== slot) slot.appendChild(host);
				},
				[host],
			);
			return <div ref={refCb} className="gui-split-pane-slot" />;
		}

		let triggerSplit!: () => void;
		let triggerSwap!: () => void;

		function Harness() {
			const [root, setRoot] = useState(() => createSinglePane("s-a", "Session A", "primary"));
			const [focusedId, setFocusedId] = useState("primary");
			const hostsRef = useRef<Map<string, HTMLDivElement>>(new Map());
			const getHost = (key: string) => {
				let el = hostsRef.current.get(key);
				if (!el) {
					el = document.createElement("div");
					hostsRef.current.set(key, el);
				}
				return el;
			};
			triggerSplit = () => {
				const res = splitPane(root, "primary", "right", "s-b", "Session B");
				setRoot(res.root);
				if (res.newPaneId) setFocusedId(res.newPaneId);
			};
			triggerSwap = () => {
				const leaves = collectLeafPanes(root);
				if (leaves.length >= 2) setRoot(swapPanes(root, leaves[0]!.id, leaves[1]!.id));
			};
			const isSplit = countLeafPanes(root) > 1;
			const sideLeaves = collectLeafPanes(root).filter(l => l.id !== "primary");
			const primaryHost = getHost("primary");
			return (
				<div className="gui-workbench-stage" data-split-active={isSplit ? "true" : "false"}>
					<div className="gui-workbench-panes">
						{isSplit ? (
							<SplitPaneContainer
								root={root}
								focusedPaneId={focusedId}
								onFocusPane={setFocusedId}
								onResizeSplit={() => {}}
								onSplitPane={() => {}}
								onClosePane={() => {}}
								renderPane={(leaf, ctx) => (
									<div>
										<SplitPaneHeader
											title={leaf.label ?? "Pane"}
											focused={ctx.focused}
											onSplitRight={ctx.onSplitRight}
											onSplitDown={ctx.onSplitDown}
											onSwap={ctx.canSwap ? ctx.onSwap : undefined}
											onClose={ctx.onClose}
										/>
										<SplitSlot
											host={getHost(leaf.id === "primary" ? "primary" : (leaf.sessionId ?? leaf.id))}
										/>
									</div>
								)}
							/>
						) : (
							<SplitSlot host={primaryHost} />
						)}
						{createPortal(
							<TrackedPane id="s-a" onMount={() => (primaryMountCount += 1)} />,
							primaryHost,
							"primary",
						)}
						{sideLeaves.map(leaf => {
							const key = leaf.sessionId ?? leaf.id;
							return createPortal(
								<TrackedPane id={key} onMount={() => (sideMountCount += 1)} />,
								getHost(key),
								key,
							);
						})}
					</div>
					{isSplit ? (
						<aside
							className="gui-workbench-right-dock"
							data-workbench-right-dock="true"
							data-focused={focusedId}
						/>
					) : null}
				</div>
			);
		}

		const host = await mount(<Harness />);
		expect(primaryMountCount).toBe(1);
		expect(sideMountCount).toBe(0);

		await act(async () => triggerSplit());
		await flush();
		// Right dock sits OUTSIDE .gui-split-tree (sibling of .gui-workbench-panes, never trapped in a leaf).
		const rightDock = host.querySelector("[data-workbench-right-dock='true']");
		expect(rightDock !== null).toBe(true);
		expect(rightDock?.closest(".gui-split-tree") === null).toBe(true);
		expect(rightDock?.closest(".gui-split-leaf") === null).toBe(true);
		// Splitting 1 -> 2 did NOT remount primary pane!
		expect(primaryMountCount).toBe(1);
		expect(sideMountCount).toBe(1);

		await act(async () => triggerSwap());
		await flush();
		// Swapping panes did NOT remount EITHER primary OR side pane!
		expect(primaryMountCount).toBe(1);
		expect(sideMountCount).toBe(1);
	});
});

describe("Wave 8.6 — Sidebar drag-to-split bridge & Composer session reference drop", () => {
	it("publishes sidebar drag payload and inserts deduplicated @history:// session reference on Composer drop", async () => {
		const bag = new Map<string, string>();
		const fakeDt = {
			types: [] as string[],
			effectAllowed: "none",
			dropEffect: "none",
			setData(type: string, val: string) {
				bag.set(type, val);
				if (!this.types.includes(type)) this.types.push(type);
			},
			getData(type: string) {
				return bag.get(type) ?? "";
			},
		} as unknown as DataTransfer;

		writeSidebarSessionDragData(fakeDt, {
			sessionId: "sess-ref-42",
			title: "Memory Leak Audit",
			isBot: false,
		});
		expect(hasSidebarSessionDrag(fakeDt)).toBe(true);
		expect(fakeDt.getData(WORKBENCH_SESSION_DRAG_MIME)).toContain("sess-ref-42");
		expect(getActiveSidebarSessionDrag()).toEqual({
			sessionId: "sess-ref-42",
			title: "Memory Leak Audit",
			isBot: false,
		});
		expect(readSidebarSessionDragData(fakeDt)?.title).toBe("Memory Leak Audit");

		// Pure token append helper reuses session-references contract and deduplicates cleanly.
		const first = appendSessionReferenceToken("Compare with", "sess-ref-42");
		expect(first).toBe("Compare with @history://sess-ref-42 ");
		expect(appendSessionReferenceToken(first, "sess-ref-42")).toBe(first);
		expect(withSessionReferences(first, id => (id === "sess-ref-42" ? "Memory Leak Audit" : undefined))).toContain(
			'<session id="sess-ref-42" title="Memory Leak Audit" ref="history://sess-ref-42" />',
		);

		// Composer highlights drop ring on dragover and invokes drop callback on drop.
		const { rpc } = makeStubRpc("native");
		const dropped: string[] = [];
		const host = await mount(
			<SessionTabsWorkbenchContext.Provider value={{ pendingEngine: "native" }}>
				<Composer
					mode="hero"
					rpc={rpc}
					onSubmit={() => {}}
					onSessionReferenceDrop={p => dropped.push(p.sessionId)}
					project={null}
					onProject={() => {}}
				/>
			</SessionTabsWorkbenchContext.Provider>,
		);

		const dropHost = host.querySelector<HTMLElement>("[data-composer-session-drop='true']")!;
		expect(dropHost !== null).toBe(true);

		const overEv = new Event("dragover", { bubbles: true, cancelable: true }) as DragEvent;
		Object.defineProperty(overEv, "dataTransfer", { value: fakeDt });
		await act(async () => {
			dropHost.dispatchEvent(overEv);
		});
		expect(overEv.defaultPrevented).toBe(true);
		const ring = host.querySelector("[data-composer-session-drop-ring]");
		expect(ring !== null).toBe(true);
		expect(ring?.textContent ?? "").toContain("Drop to reference session");
		expect(ring?.textContent ?? "").toContain("Memory Leak Audit");

		const dropEv = new Event("drop", { bubbles: true, cancelable: true }) as DragEvent;
		Object.defineProperty(dropEv, "dataTransfer", { value: fakeDt });
		await act(async () => {
			dropHost.dispatchEvent(dropEv);
		});
		expect(dropped).toEqual(["sess-ref-42"]);
		expect(host.querySelector("[data-composer-session-drop-ring]") === null).toBe(true);
	});
});

describe("Wave 8.7 — Chat Reading Width Toggle persistence & workbench header integration", () => {
	it("defaults to centered, persists full <-> centered toggle, and wires through SessionTabsStrip", async () => {
		const mem = new Map<string, string>();
		const storage = {
			getItem: (k: string) => mem.get(k) ?? null,
			setItem: (k: string, v: string) => void mem.set(k, v),
		};

		expect(readChatReadingWidth(storage)).toBe("centered");
		const next = toggleChatReadingWidth("centered");
		expect(next).toBe("full");
		writeChatReadingWidth(next, storage);
		expect(mem.get(CHAT_WIDTH_STORAGE_KEY)).toBe("full");
		expect(readChatReadingWidth(storage)).toBe("full");

		function WidthStripHarness() {
			const [width, setWidth] = useState<"centered" | "full">(() => readChatReadingWidth());
			return (
				<SessionTabsWorkbenchContext.Provider
					value={{
						chatWidth: width,
						onToggleChatWidth: () => {
							setWidth(prev => {
								const toggled = toggleChatReadingWidth(prev);
								writeChatReadingWidth(toggled);
								return toggled;
							});
						},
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
				</SessionTabsWorkbenchContext.Provider>
			);
		}

		const host = await mount(<WidthStripHarness />);
		const toggleBtn = host.querySelector<HTMLButtonElement>("[data-reading-width-toggle]")!;
		expect(toggleBtn !== null).toBe(true);
		expect(toggleBtn.getAttribute("data-chat-width")).toBe("centered");
		expect(toggleBtn.getAttribute("aria-pressed")).toBe("false");

		await act(async () => toggleBtn.click());
		expect(toggleBtn.getAttribute("data-chat-width")).toBe("full");
		expect(toggleBtn.getAttribute("aria-pressed")).toBe("true");
		expect(localStorage.getItem(CHAT_WIDTH_STORAGE_KEY)).toBe("full");

		await act(async () => toggleBtn.click());
		expect(toggleBtn.getAttribute("data-chat-width")).toBe("centered");
		expect(localStorage.getItem(CHAT_WIDTH_STORAGE_KEY)).toBe("centered");
	});
});
