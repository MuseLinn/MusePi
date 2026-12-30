import "./happy-dom-shim";
import { afterEach, beforeEach, describe, expect, test, vi } from "bun:test";
import { getLocaleSnapshot, type RpcClient, setLocale, t } from "@musepi/client-core";
import type { PanelShellProps } from "@musepi/client-core/src/lib/panel-shell";
import { EMPTY_PANEL_TAB_STATE, serializePanelTabs, upsertPanelTab } from "@musepi/client-core/src/lib/panel-tabs";
import { usePanelTabs, type UsePanelTabsResult } from "@musepi/client-core/src/lib/use-panel-tabs";
import { BLANK_PANEL_SURFACE } from "@musepi/client-ui-panel/src/client/ContextPanel";
import { act, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import RightPanelPage, {
	computeLeftPortalTooltipPosition,
	RightPanelEmptyHome,
	RightPanelPortalTooltip,
	shouldShowPortalTooltip,
} from "../src/plugins/panel/page";

let host: HTMLDivElement;
let root: Root;
let previousLocale: ReturnType<typeof getLocaleSnapshot>;
const OriginalResizeObserver = globalThis.ResizeObserver;
const originalInnerWidth = window.innerWidth;
const originalInnerHeight = window.innerHeight;
let storageSeq = 0;

beforeEach(() => {
	previousLocale = getLocaleSnapshot();
	setLocale("zh-CN");
	localStorage.clear();
	delete document.documentElement.dataset.guiModalOpen;
	Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1280 });
	Object.defineProperty(window, "innerHeight", { configurable: true, writable: true, value: 800 });
	globalThis.ResizeObserver = class {
		observe(): void {}
		unobserve(): void {}
		disconnect(): void {}
	};
	host = document.createElement("div");
	host.id = "root";
	document.body.appendChild(host);
	root = createRoot(host);
});

afterEach(() => {
	act(() => root.unmount());
	host.remove();
	localStorage.clear();
	delete document.documentElement.dataset.guiModalOpen;
	Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: originalInnerWidth });
	Object.defineProperty(window, "innerHeight", { configurable: true, writable: true, value: originalInnerHeight });
	globalThis.ResizeObserver = OriginalResizeObserver;
	setLocale(previousLocale);
	vi.restoreAllMocks();
});

async function flush(): Promise<void> {
	await act(async () => {
		await Promise.resolve();
		await Promise.resolve();
	});
}

function makeRpc(): RpcClient {
	return {
		request: async (method: string) => {
			if (method === "artifact.list") {
				return {
					rootPath: "/repo",
					truncated: false,
					artifacts: [
						{
							dir: "specs/design-deck",
							dirName: "design-deck",
							title: "Architecture Deck",
							entry: "slides.md",
							kind: "deck",
							renderer: "markdown",
						},
					],
				};
			}
			if (method === "session.jobs") {
				return { running: [], recent: [] };
			}
			if (method === "session.agents") {
				return { agents: [] };
			}
			if (method === "mcp.apps.list") {
				return { apps: [] };
			}
			return {};
		},
		addEventListener: () => () => {},
	} as unknown as RpcClient;
}

function makeSnap(sessionId: string | null = "sess-1"): PanelShellProps["snap"] {
	return {
		sessionId,
		structureRev: 1,
		working: false,
		state: { cwd: "/repo" },
		entries: [
			{
				id: "e-1",
				type: "message",
				timestamp: new Date().toISOString(),
				message: {
					role: "assistant",
					content: [
						{
							type: "toolCall",
							id: "tc-1",
							name: "write",
							arguments: { path: "apps/desktop/src/plugins/panel/page.tsx" },
						},
					],
				},
			},
		],
		agents: [],
		progress: new Map(),
		lifecycle: new Map(),
		projections: new Map(),
	} as unknown as PanelShellProps["snap"];
}

function makeRect(left: number, top: number, width: number, height: number): DOMRect {
	return {
		x: left,
		y: top,
		left,
		top,
		right: left + width,
		bottom: top + height,
		width,
		height,
		toJSON: () => ({}),
	} as DOMRect;
}

describe("Wave-16 Stream 16D — Right Panel Empty-Home Tooltip Cleanup", () => {
	test("suppresses redundant tooltips for fully visible labels with no extra detail", async () => {
		const shell: PanelShellProps = {
			open: true,
			cwd: "/repo",
			rpc: makeRpc(),
			snap: makeSnap("sess-1"),
			panelTabs: {
				tabs: [],
				activeId: null,
				split: false,
				columnActive: [null, null],
				open: () => {},
				close: () => {},
				closeMany: () => {},
				duplicate: () => {},
				activate: () => {},
				pin: () => {},
				reorder: () => {},
				setDirty: () => {},
				setSplit: () => {},
				moveToColumn: () => {},
				setSplitRatio: () => {},
			} as unknown as UsePanelTabsResult,
			onViewChange: () => {},
			agentId: null,
			onAgentSelect: () => {},
		};

		function TooltipHarness() {
			const [panelEl, setPanelEl] = useState<HTMLElement | null>(null);
			return (
				<>
					<aside ref={setPanelEl}>
						<RightPanelEmptyHome panelShell={shell} />
					</aside>
					<RightPanelPortalTooltip container={panelEl} />
				</>
			);
		}

		await act(async () => {
			root.render(<TooltipHarness />);
		});
		await flush();

		const panel = host.querySelector<HTMLElement>("aside");
		expect(panel === null).toBe(false);
		if (!panel) return;
		vi.spyOn(panel, "getBoundingClientRect").mockReturnValue(makeRect(940, 48, 340, 752));

		// Hovering fully visible quick actions ("打开文件", "终端", "浏览器", "插件") must NOT pop any tooltip.
		for (const actionId of ["files", "terminal", "browser", "plugins"]) {
			const row = panel.querySelector<HTMLButtonElement>(`[data-rp-action="${actionId}"]`);
			expect(row === null).toBe(false);
			if (!row) continue;
			const label = row.querySelector<HTMLElement>(".gui-rp-row-label");
			expect(label === null).toBe(false);
			if (label) {
				Object.defineProperty(label, "clientWidth", { configurable: true, value: 200 });
				Object.defineProperty(label, "scrollWidth", { configurable: true, value: 96 });
			}
			vi.spyOn(row, "getBoundingClientRect").mockReturnValue(makeRect(952, 160, 316, 30));
			act(() => {
				row.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
			});
			expect(document.body.querySelector("[data-rp-portal-tip]") === null).toBe(true);
		}

		// Hovering a workspace artifact row carrying extra detail ("specs/design-deck · markdown") MUST show tightly below it.
		const artifactRow = panel.querySelector<HTMLButtonElement>('[data-rp-artifact="specs/design-deck"]');
		expect(artifactRow === null).toBe(false);
		if (artifactRow) {
			vi.spyOn(artifactRow, "getBoundingClientRect").mockReturnValue(makeRect(952, 340, 316, 30));
			act(() => {
				artifactRow.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
			});
			const tip = document.body.querySelector<HTMLElement>("[data-rp-portal-tip]");
			expect(tip === null).toBe(false);
			expect(tip?.textContent).toContain("Architecture Deck");
			expect(tip?.textContent).toContain("specs/design-deck · markdown");
			expect(tip?.dataset.side).toBe("bottom");
			expect(Number.parseInt(tip?.style.top ?? "0", 10)).toBe(376);
			expect(Number.parseInt(tip?.style.left ?? "0", 10)).toBeGreaterThanOrEqual(940);
		}

		// Moving pointer back onto non-truncated "打开文件" immediately dismisses the previous tooltip.
		const filesRow = panel.querySelector<HTMLButtonElement>('[data-rp-action="files"]');
		act(() => {
			filesRow?.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
		});
		expect(document.body.querySelector("[data-rp-portal-tip]") === null).toBe(true);
	});

	test("shows tooltip when label is actually truncated or carries extra detail", () => {
		const row = document.createElement("button");
		row.className = "gui-rp-row";
		const label = document.createElement("span");
		label.className = "gui-rp-row-label";
		label.textContent = "打开文件";
		row.appendChild(label);

		Object.defineProperty(label, "clientWidth", { configurable: true, value: 180 });
		Object.defineProperty(label, "scrollWidth", { configurable: true, value: 180 });
		expect(shouldShowPortalTooltip(row, "打开文件")).toBe(false);

		// Extra detail ("需要活动会话" or "+12 / −4") always allows tooltip.
		expect(shouldShowPortalTooltip(row, "审查变更", "需要活动会话")).toBe(true);
		expect(shouldShowPortalTooltip(row, "打开文件", "+12 / −4")).toBe(true);

		// Truncated label (scrollWidth > clientWidth + 1) allows tooltip even without detail.
		Object.defineProperty(label, "scrollWidth", { configurable: true, value: 240 });
		expect(shouldShowPortalTooltip(row, "打开文件")).toBe(true);

		// Full path tip differing from visible basename allows tooltip even when basename fits.
		Object.defineProperty(label, "scrollWidth", { configurable: true, value: 80 });
		label.textContent = "page.tsx";
		expect(shouldShowPortalTooltip(row, "apps/desktop/src/plugins/panel/page.tsx")).toBe(true);
	});

	test("anchors tooltips tightly adjacent to hovered row and never drifts 80px+ into ChatView", () => {
		const placed = computeLeftPortalTooltipPosition({
			anchorRect: { left: 952, top: 180, right: 1268, bottom: 210, width: 316, height: 30 },
			panelRect: { left: 940, top: 48, right: 1280, bottom: 800, width: 340, height: 752 },
			viewportWidth: 1280,
			viewportHeight: 800,
			tipWidth: 260,
			tipHeight: 44,
		});
		expect(placed.side).toBe("bottom");
		expect(placed.top).toBe(216);
		expect(placed.left).toBe(952);
		expect(Math.abs(placed.left - 952)).toBeLessThanOrEqual(20);

		const bottomEdge = computeLeftPortalTooltipPosition({
			anchorRect: { left: 952, top: 752, right: 1268, bottom: 782, width: 316, height: 30 },
			panelRect: { left: 940, top: 48, right: 1280, bottom: 800, width: 340, height: 752 },
			viewportWidth: 1280,
			viewportHeight: 800,
			tipWidth: 260,
			tipHeight: 44,
		});
		expect(bottomEdge.side).toBe("top");
		expect(bottomEdge.top).toBe(702);
		expect(bottomEdge.left).toBe(952);
	});
});

describe("Wave-16 Stream 16D — 「新建空白标签页」 in Right Panel + Menu", () => {
	function mountRightPanel(seedExisting = true, split = false) {
		const key = `wave16-rp-blank-${Date.now()}-${storageSeq++}`;
		if (seedExisting) {
			let seeded = upsertPanelTab(EMPTY_PANEL_TAB_STATE, { surface: "notes", label: "笔记" });
			seeded = { ...seeded, split };
			localStorage.setItem(key, JSON.stringify(serializePanelTabs(seeded)));
		}
		const latest = { current: null as UsePanelTabsResult | null };
		const rpc = makeRpc();
		const snap = makeSnap("sess-1");

		function Harness() {
			const panelTabs = usePanelTabs(key);
			const ref = useRef<UsePanelTabsResult | null>(null);
			ref.current = panelTabs;
			latest.current = ref.current;
			const panelShell: PanelShellProps = {
				open: true,
				cwd: "/repo",
				rpc,
				snap,
				panelTabs,
				onViewChange: view => {
					if (view) panelTabs.open({ surface: view });
				},
				agentId: null,
				onAgentSelect: () => {},
				extTabs: [
					{ slot: "panel.tab.files", extensionId: "file-workspace", code: "x" },
					{ slot: "panel.tab.notes", extensionId: "panel-notes", code: "x" },
					{ slot: "panel.tab.artifacts", extensionId: "panel-artifacts", code: "x" },
					{ slot: "panel.tab.git", extensionId: "panel-git", code: "x" },
					{ slot: "panel.tab.browser", extensionId: "browser-ui", code: "x" },
					{ slot: "panel.tab.trajectory", extensionId: "panel-trajectory", code: "x" },
				],
			};
			return <RightPanelPage rpc={rpc} panelShell={panelShell} />;
		}

		act(() => {
			root.render(<Harness />);
		});
		return { latest };
	}

	test("lists 新建空白标签页 / New blank tab cleanly separated in + menu and opens RightPanelEmptyHome alongside existing tabs", async () => {
		const { latest } = mountRightPanel(true, false);
		await flush();

		const addBtn = host.querySelector<HTMLButtonElement>(`.gui-pane-tool[aria-label="${t("general.newTab")}"]`);
		expect(addBtn === null).toBe(false);
		act(() => {
			addBtn?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		});
		await flush();

		const menuItems = [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
		expect(menuItems[0]?.textContent?.trim()).toBe("新建空白标签页");
		expect(document.body.querySelector('[role="separator"]') === null).toBe(false);

		// Click 新建空白标签页 → opens a blank tab alongside the existing notes tab and renders RightPanelEmptyHome.
		act(() => {
			menuItems[0]?.click();
		});
		await flush();

		expect(latest.current?.tabs.length).toBe(2);
		expect(latest.current?.tabs.map(tab => tab.surface)).toEqual(["notes", BLANK_PANEL_SURFACE]);
		const blankTab = latest.current?.tabs.find(tab => tab.surface === BLANK_PANEL_SURFACE);
		expect(blankTab?.label).toBe("空白标签页");
		expect(latest.current?.activeId).toBe(blankTab?.id);

		// RightPanelPage upgrades the blank tab's empty container into RightPanelEmptyHome!
		expect(host.querySelector("[data-right-panel-home]") === null).toBe(false);
		expect(host.querySelector(".gui-rp-search-input") === null).toBe(false);
		expect(host.querySelector('[data-rp-section="artifacts"]') === null).toBe(false);
		expect(host.querySelector('[data-rp-section="subagents"]') === null).toBe(false);
		expect(host.querySelector('[data-rp-section="sideQuestions"]') === null).toBe(false);
		expect(host.querySelector('[data-rp-section="tasks"]') === null).toBe(false);

		// Opening a second blank tab creates an independent blank instance instead of colliding.
		act(() => {
			addBtn?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		});
		await flush();
		const secondBlankItem = document.body.querySelector<HTMLButtonElement>('[role="menuitem"]');
		act(() => {
			secondBlankItem?.click();
		});
		await flush();

		expect(latest.current?.tabs.filter(tab => tab.surface === BLANK_PANEL_SURFACE).length).toBe(2);
	});

	test("localizes New blank tab in en-US and opens in clicked split column", async () => {
		setLocale("en-US");
		const { latest } = mountRightPanel(true, true);
		await flush();

		const addButtons = [
			...host.querySelectorAll<HTMLButtonElement>(`.gui-pane-tool[aria-label="${t("general.newTab")}"]`),
		];
		expect(addButtons.length).toBe(2);

		// Open blank tab in column 0 first, then another blank tab in column 1.
		act(() => {
			addButtons[0]?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		});
		await flush();
		const col0Item = document.body.querySelector<HTMLButtonElement>('[role="menuitem"]');
		expect(col0Item?.textContent?.trim()).toBe("New blank tab");
		act(() => {
			col0Item?.click();
		});
		await flush();

		act(() => {
			addButtons[1]?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		});
		await flush();
		const col1Item = document.body.querySelector<HTMLButtonElement>('[role="menuitem"]');
		expect(col1Item?.textContent?.trim()).toBe("New blank tab");
		act(() => {
			col1Item?.click();
		});
		await flush();

		const blanks = (latest.current?.tabs ?? []).filter(tab => tab.surface === BLANK_PANEL_SURFACE);
		expect(blanks.length).toBe(2);
		expect(blanks.map(tab => tab.column)).toEqual([0, 1]);
		expect(blanks.every(tab => tab.label === "Blank tab")).toBe(true);
	});
});
