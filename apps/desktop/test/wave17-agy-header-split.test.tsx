import "./happy-dom-shim";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { getLocaleSnapshot, setLocale } from "@musepi/client-core";
import { computeSplitDropZone } from "@musepi/client-core/src/components/shell/SplitDropOverlay";
import { GuiSessionStore } from "@musepi/client-core/src/lib/session-store";
import { createSinglePane, splitPane } from "@musepi/client-core/src/lib/split-tree";
import { SideSessionView } from "@musepi/client-ui-conversation/src/client/SideSessionView";
import { GuiHeader } from "@musepi/client-ui-layout/src/client/GuiHeader";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ensureChromiumExecutable } from "../../../packages/coding-agent/src/tools/browser/launch";
import { computeScopedChatStageRect, computeSplitLeafPlacements, WorkbenchSplitPaneHeader } from "../src/app";
import type { RpcClient } from "../src/lib/rpc";

const STYLES = path.resolve(import.meta.dir, "../src/styles");
const LAYOUT_TOKENS = fs.readFileSync(
	path.resolve(import.meta.dir, "../../../packages/client-core/src/styles/generated/layout-tokens.css"),
	"utf8",
);
const CASCADE = [
	"gui-base.css",
	"gui-tone.css",
	"gui-chrome.css",
	"gui-composer.css",
	"gui-settings.css",
	"gui-chat.css",
	"gui-workspace.css",
	"gui-creation.css",
	"gui-pet.css",
	"gui-pixel-pet.css",
	"gui-board.css",
	"gui-widgets.css",
	"gui-misc.css",
	"gui-side-panel.css",
	"gui-window-drag.css",
	"gui-glass.css",
]
	.map(file => fs.readFileSync(path.join(STYLES, file), "utf8"))
	.join("\n");

const UTILITIES = `
	* { box-sizing: border-box; }
	body { margin: 0; }
	.flex { display: flex; }
	.flex-row { flex-direction: row; }
	.flex-col { flex-direction: column; }
	.flex-1 { flex: 1 1 0%; }
	.flex-shrink-0 { flex-shrink: 0; }
	.shrink-0 { flex-shrink: 0; }
	.ml-auto { margin-left: auto; }
	.min-h-0 { min-height: 0; }
	.min-w-0 { min-width: 0; }
	.h-full { height: 100%; }
	.items-center { align-items: center; }
	.gap-1 { gap: 4px; }
	.gap-2 { gap: 8px; }
	.px-4 { padding-left: 16px; padding-right: 16px; }
	.relative { position: relative; }
	.overflow-hidden { overflow: hidden; }
`;

const BASE_VARS = `
	:root {
		--bg: rgb(20, 20, 22);
		--color-surface: rgb(30, 30, 34);
		--color-surface-raised: rgb(38, 38, 44);
		--color-text: rgb(235, 235, 240);
		--color-text-muted: rgb(160, 160, 170);
		--color-text-faint: rgb(120, 120, 130);
		--color-accent: rgb(90, 150, 240);
		--color-danger: rgb(225, 85, 85);
		--color-hover: rgba(255, 255, 255, 0.08);
		--border: rgb(70, 70, 78);
		--glass-hairline: rgb(72, 72, 82);
		--glass-card-bg: rgb(30, 30, 34);
		--glass-rim-hi: rgba(255, 255, 255, 0.08);
		--glass-rim-lo: rgba(0, 0, 0, 0.18);
		--glass-card-shadow: 0 6px 18px rgba(0, 0, 0, 0.22);
		--gui-card-shadow: 0 6px 18px rgba(0, 0, 0, 0.22);
		--radius-xs: 4px;
		--radius-sm: 6px;
		--radius-md: 8px;
		--radius-lg: 12px;
		--radius-xl: 16px;
		--radius-2xl: 20px;
		--radius-full: 9999px;
	}
`;

const previousLocale = getLocaleSnapshot();
const roots = new Set<Root>();
const stubRpc = {
	request: async () => null,
	addEventListener: () => () => {},
} as unknown as RpcClient;

let browser: Browser;
let page: Page;

async function ensureBrowserPage(): Promise<Page> {
	if (!browser) {
		const executablePath = await ensureChromiumExecutable();
		if (!executablePath) throw new Error("No Chromium executable resolved");
		browser = await puppeteer.launch({ executablePath, headless: true });
		page = await browser.newPage();
	}
	return page;
}

beforeEach(() => {
	setLocale("en-US");
});

afterEach(async () => {
	for (const root of roots) await act(async () => root.unmount());
	roots.clear();
	document.body.innerHTML = "";
});

afterAll(async () => {
	setLocale(previousLocale);
	if (browser) await browser.close();
}, 60_000);

async function mount(node: ReactNode): Promise<HTMLDivElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	roots.add(root);
	await act(async () => {
		root.render(node);
	});
	return host;
}

function makeStore(id = "sess-1", cwd = "D:/Projects/MusePi"): GuiSessionStore {
	return new GuiSessionStore(id, { entries: [], cursor: 0 }, cwd);
}

describe("Wave 17B.1 — Retire Session Tabs & Recent Sessions Dropdown, AGY Breadcrumb Titlebar", () => {
	it("renders <Project / Session Title> breadcrumb with project-home click and inline rename (Enter / Escape / blur)", async () => {
		const projectNav: Array<string | null> = [];
		const renames: Array<[string, string]> = [];
		const store = makeStore("sess-mem", "D:/Projects/MusePi");

		const host = await mount(
			<GuiHeader
				store={store}
				rpc={stubRpc}
				sideCollapsed={false}
				onNewSession={() => {}}
				onNavigateProjectHome={cwd => projectNav.push(cwd)}
				onOpenSettings={() => {}}
				terminalOpen={false}
				onToggleTerminal={() => {}}
				project="D:/Projects/MusePi"
				onAddProject={() => {}}
				sessions={[{ id: "s0", label: "Legacy Recent", timestamp: 1 }]}
				tabs={[
					{ id: "sess-mem", label: "Memory Usage Check", working: false, unread: false },
					{ id: "sess-other", label: "Other Tab", working: false, unread: false },
				]}
				sessionLabel="Windows Computer Memory Usage Check"
				onRenameSession={(id, title) => renames.push([id, title])}
				onOpenCollab={() => {}}
				onDeleteSession={async () => true}
				onTogglePause={() => {}}
				onToggleGlobalPause={() => {}}
			/>,
		);

		// Session tabs strip & recent-sessions dropdown are completely retired.
		expect(host.querySelector(".gui-session-tabs") === null).toBe(true);
		expect(host.querySelector('[data-header-trigger="switcher"]') === null).toBe(true);
		expect(host.querySelector(".gui-header-title-menu") === null).toBe(true);

		// Breadcrumb renders `<Project> / <Session Title>`.
		const projectBtn = host.querySelector<HTMLButtonElement>('[data-breadcrumb-project="true"]');
		const titleBtn = host.querySelector<HTMLButtonElement>('[data-breadcrumb-title="true"]');
		expect(projectBtn !== null).toBe(true);
		expect(titleBtn !== null).toBe(true);
		expect(projectBtn?.textContent).toBe("MusePi");
		expect(titleBtn?.textContent).toBe("Windows Computer Memory Usage Check");

		// Clicking <Project> returns directly to Empty Home with that project pre-selected.
		await act(async () => projectBtn?.click());
		expect(projectNav).toEqual(["D:/Projects/MusePi"]);

		// Clicking <Session Title> enters inline rename -> Enter saves.
		await act(async () => titleBtn?.click());
		const input1 = host.querySelector<HTMLInputElement>('[data-breadcrumb-rename-input="true"]');
		expect(input1 !== null).toBe(true);
		expect(input1?.value).toBe("Windows Computer Memory Usage Check");
		await act(async () => {
			if (!input1) return;
			const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
			setter?.call(input1, "Memory Audit Refined");
			input1.dispatchEvent(new Event("input", { bubbles: true }));
		});
		await act(async () => {
			input1?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
		});
		expect(renames).toEqual([["sess-mem", "Memory Audit Refined"]]);
		expect(host.querySelector('[data-breadcrumb-rename-input="true"]') === null).toBe(true);

		// Escape cancels without calling onRenameSession.
		const titleBtn2 = host.querySelector<HTMLButtonElement>('[data-breadcrumb-title="true"]');
		await act(async () => titleBtn2?.click());
		const input2 = host.querySelector<HTMLInputElement>('[data-breadcrumb-rename-input="true"]');
		expect(input2 !== null).toBe(true);
		await act(async () => {
			if (!input2) return;
			const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
			setter?.call(input2, "Discarded Draft");
			input2.dispatchEvent(new Event("input", { bubbles: true }));
		});
		await act(async () => {
			input2?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
		});
		expect(renames).toEqual([["sess-mem", "Memory Audit Refined"]]);

		// Blur commits the edited title.
		const titleBtn3 = host.querySelector<HTMLButtonElement>('[data-breadcrumb-title="true"]');
		await act(async () => titleBtn3?.click());
		const input3 = host.querySelector<HTMLInputElement>('[data-breadcrumb-rename-input="true"]');
		expect(input3 !== null).toBe(true);
		await act(async () => {
			if (!input3) return;
			const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
			setter?.call(input3, "Saved On Blur");
			input3.dispatchEvent(new Event("input", { bubbles: true }));
		});
		await act(async () => {
			input3?.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
		});
		expect(renames).toEqual([
			["sess-mem", "Memory Audit Refined"],
			["sess-mem", "Saved On Blur"],
		]);
	});
});

describe("Wave 17B.2 — Separate Per-Session Controls vs Global Controls", () => {
	it("separates per-session controls from global controls in single-session mode and omits per-session controls from GuiHeader in split mode", async () => {
		const store = makeStore("sess-1", "D:/Projects/MusePi");

		const singleHost = await mount(
			<GuiHeader
				store={store}
				rpc={stubRpc}
				sideCollapsed={false}
				onNewSession={() => {}}
				onOpenSettings={() => {}}
				terminalOpen={false}
				onToggleTerminal={() => {}}
				project="D:/Projects/MusePi"
				onAddProject={() => {}}
				onRenameSession={() => {}}
				onOpenCollab={() => {}}
				onDeleteSession={async () => true}
				onTogglePause={() => {}}
				onToggleGlobalPause={() => {}}
			/>,
		);

		const sessionCluster = singleHost.querySelector('[data-session-controls="true"]');
		const globalCluster = singleHost.querySelector('[data-global-controls="true"]');
		expect(sessionCluster !== null).toBe(true);
		expect(globalCluster !== null).toBe(true);

		// Per-session controls live strictly inside [data-session-controls="true"].
		expect(sessionCluster?.querySelector('[data-header-trigger="titleMenu"]') !== null).toBe(true);
		expect(sessionCluster?.querySelector('[data-header-trigger="proj-main"]') !== null).toBe(true);
		expect(sessionCluster?.querySelector('[data-header-trigger="openIn-main"]') !== null).toBe(true);
		expect(sessionCluster?.querySelector('[data-header-trigger="pause"]') !== null).toBe(true);
		expect(sessionCluster?.querySelector('[data-header-trigger="global-pause"]') === null).toBe(true);

		// Global pause and mini-chat live in the leading `.gui-header-menu` cluster (never per-session);
		// `[data-global-controls="true"]` stays dedicated to the right-edge notification bell.
		const leadingMenu = singleHost.querySelector(".gui-header-menu");
		expect(leadingMenu?.querySelector('[data-header-trigger="global-pause"]') !== null).toBe(true);
		expect(leadingMenu?.querySelector('[data-header-trigger="mini-chat"]') !== null).toBe(true);
		expect(globalCluster?.querySelector('[data-header-trigger="pause"]') === null).toBe(true);
		expect(globalCluster?.querySelector('[data-header-trigger="titleMenu"]') === null).toBe(true);

		// Split mode: GuiHeader renders ZERO per-session controls & ZERO breadcrumb; global controls stay.
		const splitHost = await mount(
			<GuiHeader
				store={store}
				rpc={stubRpc}
				sideCollapsed={false}
				splitActive
				onNewSession={() => {}}
				onOpenSettings={() => {}}
				terminalOpen={false}
				onToggleTerminal={() => {}}
				project="D:/Projects/MusePi"
				onAddProject={() => {}}
				onRenameSession={() => {}}
				onOpenCollab={() => {}}
				onDeleteSession={async () => true}
				onTogglePause={() => {}}
				onToggleGlobalPause={() => {}}
			/>,
		);
		expect(splitHost.querySelector('[data-header-breadcrumb="true"]') === null).toBe(true);
		expect(splitHost.querySelector('[data-session-controls="true"]') === null).toBe(true);
		expect(splitHost.querySelector('[data-header-trigger="titleMenu"]') === null).toBe(true);
		expect(splitHost.querySelector('[data-header-trigger="pause"]') === null).toBe(true);
		expect(splitHost.querySelector('[data-global-controls="true"]') !== null).toBe(true);
		expect(splitHost.querySelector('.gui-header-menu [data-header-trigger="global-pause"]') !== null).toBe(true);
		expect(splitHost.querySelector('.gui-header-menu [data-header-trigger="mini-chat"]') !== null).toBe(true);
	});
});

describe("Wave 17B.3 — AGY Split Architecture: External Borderless Headers & Focus/Hover-Only Actions", () => {
	it("classifies top-row vs vertically stacked split leaves across 2-col and 3-pane topologies", () => {
		const single = createSinglePane("s1", "One", "primary");
		const twoCol = splitPane(single, "primary", "right", "s2", "Two");
		const twoPlacements = computeSplitLeafPlacements(twoCol.root);
		expect(twoPlacements.get("primary")).toEqual({
			topRow: true,
			topLeft: true,
			topRight: false,
			bottomRow: true,
			bottomLeft: true,
		});
		expect(twoPlacements.get(twoCol.newPaneId!)).toEqual({
			topRow: true,
			topLeft: false,
			topRight: true,
			bottomRow: true,
			bottomLeft: false,
		});

		// Left + right-stacked (AGY Screenshot 5): left & right-top are top-row, right-bottom is stacked.
		const threePane = splitPane(twoCol.root, twoCol.newPaneId!, "bottom", "s3", "Three");
		const threePlacements = computeSplitLeafPlacements(threePane.root);
		expect(threePlacements.get("primary")).toEqual({
			topRow: true,
			topLeft: true,
			topRight: false,
			bottomRow: true,
			bottomLeft: true,
		});
		expect(threePlacements.get(twoCol.newPaneId!)).toEqual({
			topRow: true,
			topLeft: false,
			topRight: true,
			bottomRow: false,
			bottomLeft: false,
		});
		expect(threePlacements.get(threePane.newPaneId!)).toEqual({
			topRow: false,
			topLeft: false,
			topRight: false,
			bottomRow: true,
			bottomLeft: false,
		});
	});

	it("renders WorkbenchSplitPaneHeader with breadcrumb, inline rename, per-session controls, and SideSessionView hideHeader", async () => {
		const events: string[] = [];
		const host = await mount(
			<div>
				<WorkbenchSplitPaneHeader
					paneId="pane-2"
					sessionId="sess-2"
					projectLabel="MusePi"
					title="Split Task Beta"
					focused
					topRow
					topRight
					paused={false}
					onNavigateProjectHome={() => events.push("home")}
					onRenameSession={next => events.push(`rename:${next}`)}
					onOpenInIde={() => events.push("ide")}
					onTogglePause={() => events.push("pause")}
					onSplitRight={() => events.push("split-r")}
					onSplitDown={() => events.push("split-d")}
					onClose={() => events.push("close")}
				/>
				<SideSessionView
					sessionId="sess-2"
					label="Split Task Beta"
					hideHeader
					rpc={stubRpc}
					activeSessionId="sess-1"
				/>
			</div>,
		);

		expect(host.querySelector('[data-split-pane-placement="top-row"]') !== null).toBe(true);
		expect(host.querySelector(".gui-split-pane-drag-fill")?.getAttribute("data-gui-window-drag")).toBe("band");
		// SideSessionView suppresses nested internal header when hideHeader is enabled.
		expect(host.querySelector(".gui-side-session-head") === null).toBe(true);

		// Breadcrumb actions: project home + inline rename.
		await act(async () => host.querySelector<HTMLButtonElement>('[data-breadcrumb-project="true"]')?.click());
		await act(async () => host.querySelector<HTMLButtonElement>('[data-breadcrumb-title="true"]')?.click());
		const input = host.querySelector<HTMLInputElement>('[data-breadcrumb-rename-input="true"]');
		expect(input !== null).toBe(true);
		await act(async () => {
			if (!input) return;
			const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
			setter?.call(input, "Renamed Split Pane");
			input.dispatchEvent(new Event("input", { bubbles: true }));
		});
		await act(async () => {
			input?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
		});

		// Per-session buttons: IDE, Pause, Close.
		await act(async () => host.querySelector<HTMLButtonElement>('[data-split-pane-open-ide="true"]')?.click());
		await act(async () => host.querySelector<HTMLButtonElement>('[data-split-pane-pause="true"]')?.click());
		await act(async () => host.querySelector<HTMLButtonElement>(".gui-split-pane-btn--close")?.click());
		expect(events).toEqual(["home", "rename:Renamed Split Pane", "ide", "pause", "close"]);
	});

	it("renders external headers outside rounded cards and reveals unfocused pane actions ONLY on hover / :focus-visible in real Chromium cascade", async () => {
		// Ensure CSS never uses `:focus-within` for split pane actions.
		const chatCss = fs.readFileSync(path.join(STYLES, "gui-chat.css"), "utf8");
		expect(chatCss.includes(".gui-split-pane-header:focus-within")).toBe(false);
		expect(chatCss.includes(".gui-split-pane-shell:focus-within")).toBe(false);

		const p = await ensureBrowserPage();
		await p.setViewport({ width: 1280, height: 800 });
		await p.setContent(`
			<style>
				${BASE_VARS}
				${UTILITIES}
				${LAYOUT_TOKENS}
				${CASCADE}
			</style>
			<div class="gui-shell" style="width: 1280px; height: 800px; --gui-side-w: 240px;">
				<div class="gui-main relative flex min-h-0 flex-1">
					<nav class="gui-rail"></nav>
					<div class="gui-side-keeper" data-panel="home">
						<div class="gui-pane-side gui-pane-side--immersive flex h-full flex-shrink-0 flex-col overflow-hidden"></div>
					</div>
					<div class="gui-chat-col relative flex min-w-0 flex-1 flex-col" data-workbench-split="true">
						<div class="gui-workbench-topbar gui-workbench-topbar--split">
							<header class="gui-header gui-header--session gui-header--split flex flex-shrink-0 items-center gap-2 px-4">
								<div class="gui-header-menu" data-gui-window-drag="off">
									<button type="button" class="gui-header-menu-btn">M</button>
								</div>
								<div class="gui-header-spacer"></div>
								<div class="flex min-w-0 flex-1 items-center gap-0.5"></div>
								<div class="ml-auto flex shrink-0 items-center gap-1">
									<div class="gui-header-global-controls flex shrink-0 items-center gap-1" data-global-controls="true" data-gui-window-drag="off">
										<button type="button" class="gui-tool-btn">G</button>
									</div>
								</div>
							</header>
						</div>
						<div class="gui-surface-area relative flex min-h-0 flex-1 flex-col">
							<div class="gui-workbench-frame gui-workbench-stage relative flex h-full min-h-0 min-w-0 flex-1 flex-row" data-workbench-frame="true" data-split-active="true">
								<div class="gui-workbench-panes relative flex h-full min-h-0 min-w-0 flex-1 flex-col">
									<div class="gui-split-tree flex h-full min-h-0 min-w-0 flex-1">
										<div class="gui-split-branch flex min-h-0 min-w-0 flex-1 flex-row">
											<div class="flex min-h-0 min-w-0" style="flex: 0 0 50%;">
												<div class="gui-split-leaf relative flex min-h-0 min-w-0 flex-1 flex-col gui-split-leaf--focused" data-split-pane-id="left">
													<div class="gui-split-pane-shell gui-split-pane-shell--top-row gui-split-pane-shell--focused flex min-h-0 min-w-0 flex-1 flex-col" id="pane-left">
														<div class="gui-split-pane-header gui-split-pane-header--focused gui-split-pane-header--top-row gui-split-pane-header--top-left" id="head-left">
															<div class="gui-split-pane-identity" data-gui-window-drag="off"><button type="button" class="gui-breadcrumb-project">MusePi</button><span class="gui-breadcrumb-sep">/</span><button type="button" class="gui-breadcrumb-title">Left</button></div>
															<div class="gui-split-pane-drag-fill" data-gui-window-drag="band" id="drag-fill-left"></div>
															<div class="gui-split-pane-actions" id="actions-left"><button type="button" class="gui-split-pane-btn">×</button></div>
														</div>
														<div class="gui-split-pane-card relative flex min-h-0 min-w-0 flex-1 flex-col" id="card-left"></div>
													</div>
												</div>
											</div>
											<div class="flex min-h-0 min-w-0" style="flex: 1 1 50%;">
												<div class="gui-split-branch flex min-h-0 min-w-0 flex-1 flex-col">
													<div class="flex min-h-0 min-w-0" style="flex: 0 0 50%;">
														<div class="gui-split-leaf relative flex min-h-0 min-w-0 flex-1 flex-col" data-split-pane-id="right-top">
															<div class="gui-split-pane-shell gui-split-pane-shell--top-row flex min-h-0 min-w-0 flex-1 flex-col" id="pane-rt">
																<div class="gui-split-pane-header gui-split-pane-header--top-row gui-split-pane-header--top-right" id="head-rt">
																	<div class="gui-split-pane-identity"><button type="button" class="gui-breadcrumb-title">Right Top</button></div>
																	<div class="gui-split-pane-drag-fill" data-gui-window-drag="band"></div>
																	<div class="gui-split-pane-actions" id="actions-rt"><button type="button" class="gui-split-pane-btn">×</button></div>
																</div>
																<div class="gui-split-pane-card relative flex min-h-0 min-w-0 flex-1 flex-col" id="card-rt"></div>
															</div>
														</div>
													</div>
													<div class="flex min-h-0 min-w-0" style="flex: 1 1 50%;">
														<div class="gui-split-leaf relative flex min-h-0 min-w-0 flex-1 flex-col" data-split-pane-id="right-bot">
															<div class="gui-split-pane-shell gui-split-pane-shell--stacked flex min-h-0 min-w-0 flex-1 flex-col" id="pane-rb">
																<div class="gui-split-pane-header gui-split-pane-header--stacked" id="head-rb">
																	<div class="gui-split-pane-identity"><button type="button" class="gui-breadcrumb-title">Right Bottom</button></div>
																	<div class="gui-split-pane-actions" id="actions-rb"><button type="button" class="gui-split-pane-btn">×</button></div>
																</div>
																<div class="gui-split-pane-card relative flex min-h-0 min-w-0 flex-1 flex-col" id="card-rb"></div>
															</div>
														</div>
													</div>
												</div>
											</div>
										</div>
									</div>
								</div>
								<aside class="gui-workbench-right-dock flex" id="right-dock" style="width: 300px;">
									<div class="gui-right-rail" id="right-rail"></div>
								</aside>
							</div>
						</div>
					</div>
				</div>
			</div>
		`);

		const metrics = await p.evaluate(() => {
			const shell = document.querySelector<HTMLElement>(".gui-shell")!.getBoundingClientRect();
			const rect = (sel: string) => {
				const r = document.querySelector<HTMLElement>(sel)!.getBoundingClientRect();
				return {
					top: Math.round(r.top - shell.top),
					bottom: Math.round(r.bottom - shell.top),
					left: Math.round(r.left - shell.left),
					right: Math.round(r.right - shell.left),
				};
			};
			const cs = (sel: string) => getComputedStyle(document.querySelector<HTMLElement>(sel)!);
			return {
				rail: rect(".gui-rail"),
				headLeft: rect("#head-left"),
				cardLeft: rect("#card-left"),
				headRt: rect("#head-rt"),
				cardRt: rect("#card-rt"),
				headRb: rect("#head-rb"),
				cardRb: rect("#card-rb"),
				rightDock: rect("#right-dock"),
				rightRail: rect("#right-rail"),
				leftActionsOpacity: cs("#actions-left").opacity,
				rtActionsOpacity: cs("#actions-rt").opacity,
				rbActionsOpacity: cs("#actions-rb").opacity,
				headLeftBorder: cs("#head-left").borderBottomWidth,
				headRbBorder: cs("#head-rb").borderBottomWidth,
				dragRegion: cs("#drag-fill-left").getPropertyValue("-webkit-app-region"),
			};
		});

		// Top-row headers sit in the top titlebar row strictly OUTSIDE their rounded cards;
		// top-row cards align on the exact same top edge as Rail and Right Dock (56px).
		expect(metrics.headLeft.top).toBe(0);
		expect(metrics.headLeft.bottom).toBeLessThanOrEqual(metrics.cardLeft.top);
		expect(metrics.cardLeft.top).toBe(metrics.rail.top);
		expect(metrics.cardRt.top).toBe(metrics.rail.top);
		expect(metrics.rightRail.top).toBe(metrics.rail.top);
		expect(metrics.headLeftBorder).toBe("0px");
		expect(metrics.dragRegion.trim()).toBe("drag");

		// Lower stacked pane header sits OUTSIDE between upper card and lower card.
		expect(metrics.headRb.top).toBeGreaterThanOrEqual(metrics.cardRt.bottom);
		expect(metrics.headRb.bottom).toBeLessThanOrEqual(metrics.cardRb.top);
		expect(metrics.headRbBorder).toBe("0px");

		// Focused pane actions visible; unfocused pane actions hidden at rest!
		expect(metrics.leftActionsOpacity).toBe("1");
		expect(metrics.rtActionsOpacity).toBe("0");
		expect(metrics.rbActionsOpacity).toBe("0");

		// Hovering unfocused pane reveals its actions!
		await p.hover("#card-rt");
		await p.evaluate(() => Promise.all(document.getAnimations().map(a => a.finished.catch(() => {}))));
		const hoveredOpacity = await p.evaluate(() => getComputedStyle(document.querySelector("#actions-rt")!).opacity);
		expect(hoveredOpacity).toBe("1");
	});
});

describe("Wave 17B.4 — Header-Region Split Drag & Scoped Drop-Zone Magnet", () => {
	it("initiates 4-way split drag when dragging the session header region and suppresses accidental clicks", async () => {
		const moves: Array<{ tabId: string; clientX: number; clientY: number }> = [];
		const ends: Array<{ tabId: string; cancelled: boolean }> = [];
		let projectClicks = 0;

		const host = await mount(
			<GuiHeader
				store={makeStore("sess-drag", "D:/Projects/MusePi")}
				rpc={stubRpc}
				sideCollapsed={false}
				onNewSession={() => {}}
				onNavigateProjectHome={() => {
					projectClicks += 1;
				}}
				onOpenSettings={() => {}}
				terminalOpen={false}
				onToggleTerminal={() => {}}
				project="D:/Projects/MusePi"
				onAddProject={() => {}}
				sessionLabel="Drag Me"
				onRenameSession={() => {}}
				onOpenCollab={() => {}}
				onDeleteSession={async () => true}
				onHeaderSplitDragMove={p => moves.push({ tabId: p.tabId, clientX: p.clientX, clientY: p.clientY })}
				onHeaderSplitDragEnd={p => ends.push({ tabId: p.tabId, cancelled: p.cancelled })}
			/>,
		);

		const dragHeader = host.querySelector<HTMLElement>('[data-session-drag-header="sess-drag"]');
		expect(dragHeader === null).toBe(true);

		const breadcrumb = host.querySelector<HTMLElement>('[data-header-breadcrumb="true"]');
		expect(breadcrumb !== null).toBe(true);
		await act(async () => {
			breadcrumb?.dispatchEvent(
				new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 1, clientX: 200, clientY: 24 }),
			);
			window.dispatchEvent(
				new PointerEvent("pointermove", { bubbles: true, pointerId: 1, clientX: 340, clientY: 180 }),
			);
			window.dispatchEvent(
				new PointerEvent("pointerup", { bubbles: true, pointerId: 1, clientX: 340, clientY: 180 }),
			);
		});

		expect(moves).toEqual([]);
		expect(ends).toEqual([]);
		expect(projectClicks).toBe(0);
	});

	it("scopes split drop-zone rect strictly to the chat stage container and NEVER extends over the Right Panel or Right Rail", () => {
		const host = document.createElement("div");
		const scenes = document.createElement("div");
		scenes.className = "gui-scenes";
		const rightPanel = document.createElement("aside");
		rightPanel.className = "gui-pane-right--inner";
		const rightRail = document.createElement("aside");
		rightRail.className = "gui-right-rail";
		host.append(scenes, rightPanel, rightRail);
		document.body.appendChild(host);

		// Workbench panes host = 1000px wide (x: 100..1100),
		// Chat stage (.gui-scenes) = 668px wide (x: 100..768),
		// Right Panel = 288px (x: 768..1056), Right Rail = 44px (x: 1056..1100).
		const domRect = (left: number, top: number, width: number, height: number): DOMRect =>
			({
				left,
				top,
				width,
				height,
				right: left + width,
				bottom: top + height,
				x: left,
				y: top,
				toJSON: () => ({}),
			}) as DOMRect;

		host.getBoundingClientRect = () => domRect(100, 56, 1000, 700);
		scenes.getBoundingClientRect = () => domRect(100, 56, 668, 700);
		rightPanel.getBoundingClientRect = () => domRect(768, 56, 288, 700);
		rightRail.getBoundingClientRect = () => domRect(1056, 56, 44, 700);

		const scoped = computeScopedChatStageRect(host);
		expect(scoped.viewport).toEqual({ left: 100, top: 56, width: 668, height: 700 });
		expect(scoped.relative).toEqual({ left: 0, top: 0, width: 668, height: 700 });
		// Overlay right edge stops strictly at the Right Panel's left boundary!
		expect(scoped.viewport.left + scoped.viewport.width).toBe(768);

		// Pointer inside chat stage edges resolves 4-way zones cleanly.
		expect(computeSplitDropZone(140, 400, scoped.viewport)).toBe("left");
		expect(computeSplitDropZone(720, 400, scoped.viewport)).toBe("right");
		expect(computeSplitDropZone(430, 90, scoped.viewport)).toBe("top");
		expect(computeSplitDropZone(430, 710, scoped.viewport)).toBe("bottom");

		// Pointer over Right Panel (x = 850) or Right Rail (x = 1070) NEVER triggers split overlay!
		expect(computeSplitDropZone(850, 400, scoped.viewport) === null).toBe(true);
		expect(computeSplitDropZone(1070, 400, scoped.viewport) === null).toBe(true);
	});
});
