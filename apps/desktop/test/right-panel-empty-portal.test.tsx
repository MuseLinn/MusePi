import "./happy-dom-shim";
import { afterEach, beforeEach, describe, expect, test, vi } from "bun:test";
import { getLocaleSnapshot, type RpcClient, setLocale } from "@musepi/client-core";
import { closeTab, createTab, getHostState, setPaneRect } from "@musepi/client-core/src/lib/managed-browser-host";
import type { PanelShellProps } from "@musepi/client-core/src/lib/panel-shell";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ManagedBrowserHost, PORTAL_OVERLAY_EVENT } from "../src/plugins/browser-ui/ManagedBrowserHost";
import {
	computeLeftPortalTooltipPosition,
	parseQuickUrlInput,
	RIGHT_PANEL_SECTIONS_KEY,
	RightPanelEmptyHome,
	RightPanelPortalTooltip,
} from "../src/plugins/panel/page";
import { ARTIFACT_PREVIEW_EVENT, ArtifactEntryView } from "../src/plugins/panel-artifacts/panel";
import { setFieldValue } from "./input-driver";

let host: HTMLDivElement;
let root: Root;
let previousLocale: ReturnType<typeof getLocaleSnapshot>;
const originalElectronAPI = window.electronAPI;

beforeEach(() => {
	previousLocale = getLocaleSnapshot();
	setLocale("zh-CN");
	localStorage.clear();
	delete document.documentElement.dataset.guiModalOpen;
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
	for (const tab of getHostState().tabs) closeTab(tab.id, { notifyMain: false });
	setPaneRect(null);
	Object.defineProperty(window, "electronAPI", { configurable: true, writable: true, value: originalElectronAPI });
	setLocale(previousLocale);
	vi.restoreAllMocks();
});

async function flush(): Promise<void> {
	await act(async () => {
		await Promise.resolve();
		await Promise.resolve();
	});
}

function makePanelShell(overrides: Partial<PanelShellProps> = {}): {
	shell: PanelShellProps;
	views: string[];
	openedTabs: Array<{ surface: string; target?: string; label?: string }>;
	openedFiles: string[];
	selectedAgents: Array<string | null>;
} {
	const views: string[] = [];
	const openedTabs: Array<{ surface: string; target?: string; label?: string }> = [];
	const openedFiles: string[] = [];
	const selectedAgents: Array<string | null> = [];

	const rpc = {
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
				return {
					running: [
						{
							id: "job-1",
							type: "bash",
							status: "running",
							label: "bun run test:desktop --very-long-command-line-for-portal-tooltip-check",
							startTime: Date.now(),
						},
					],
					recent: [],
				};
			}
			return {};
		},
		addEventListener: () => () => {},
	} as unknown as RpcClient;

	const shell: PanelShellProps = {
		open: true,
		cwd: "/repo",
		rpc,
		snap: {
			sessionId: "sess-1",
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
			agents: [
				{
					id: "sub-1",
					displayName: "desktop-panel-onboard",
					kind: "sub",
					parentId: "sess-1",
					status: "running",
					hasSessionFile: true,
					createdAt: Date.now(),
					lastActivity: Date.now(),
					activity: "Auditing right panel home and portal tooltip geometry",
				},
			],
			progress: new Map(),
			projections: new Map(),
		} as unknown as PanelShellProps["snap"],
		panelTabs: {
			tabs: [],
			activeId: null,
			split: false,
			columnActive: [null, null],
			open: (desc: { surface: string; target?: string; label?: string }) => {
				openedTabs.push(desc);
				return "tab-1";
			},
			close: () => {},
			activate: () => {},
			pin: () => {},
			reorder: () => {},
			setSplit: () => {},
			moveToColumn: () => {},
			setSplitRatio: () => {},
		} as unknown as PanelShellProps["panelTabs"],
		onViewChange: view => {
			if (view) views.push(view);
		},
		agentId: null,
		onAgentSelect: id => selectedAgents.push(id),
		onOpenFileInPanel: path => openedFiles.push(path),
		...overrides,
	};

	return { shell, views, openedTabs, openedFiles, selectedAgents };
}

describe("RightPanelEmptyHome quick search, URL bar, live sections & customization", () => {
	test("recognizes URLs vs plain search queries cleanly", () => {
		expect(parseQuickUrlInput("https://musepi.dev/docs")).toBe("https://musepi.dev/docs");
		expect(parseQuickUrlInput("localhost:5173/demo")).toBe("http://localhost:5173/demo");
		expect(parseQuickUrlInput("github.com/musepi")).toBe("https://github.com/musepi");
		expect(parseQuickUrlInput("审查")).toBeNull();
		expect(parseQuickUrlInput("open file panel")).toBeNull();
	});

	test("renders quick-launch items, live artifacts, subagents, background tasks and filters them", async () => {
		const { shell, openedTabs, selectedAgents } = makePanelShell();
		await act(async () => {
			root.render(<RightPanelEmptyHome panelShell={shell} />);
		});
		await flush();

		const actionButtons = [...host.querySelectorAll<HTMLButtonElement>("[data-rp-action]")];
		expect(actionButtons.map(b => b.dataset.rpAction)).toEqual([
			"review",
			"files",
			"terminal",
			"browser",
			"side-question",
			"plugins",
		]);

		expect(host.querySelector('[data-rp-section="artifacts"]')?.textContent).toContain("Architecture Deck");
		expect(host.querySelector('[data-rp-section="subagents"]')?.textContent).toContain("desktop-panel-onboard");
		expect(host.querySelector('[data-rp-section="tasks"]')?.textContent).toContain("--very-long-command-line");

		// Clicking a workspace artifact dispatches preview event and opens artifacts tab.
		const previewDirs: string[] = [];
		const onPreview = (e: Event): void => {
			previewDirs.push((e as CustomEvent<{ dir: string }>).detail.dir);
		};
		window.addEventListener(ARTIFACT_PREVIEW_EVENT, onPreview);
		const artBtn = host.querySelector<HTMLButtonElement>('[data-rp-artifact="specs/design-deck"]');
		expect(artBtn === null).toBe(false);
		act(() => artBtn?.click());
		window.removeEventListener(ARTIFACT_PREVIEW_EVENT, onPreview);
		expect(previewDirs).toEqual(["specs/design-deck"]);
		expect(openedTabs.some(tab => tab.surface === "artifacts")).toBe(true);

		// Clicking subagent selects it.
		const subBtn = host.querySelector<HTMLButtonElement>('[data-rp-section="subagents"] .gui-rp-row');
		act(() => subBtn?.click());
		expect(selectedAgents).toEqual(["sub-1"]);

		// Typing filters actions/items cleanly.
		const input = host.querySelector<HTMLInputElement>(".gui-rp-search-input");
		expect(input === null).toBe(false);
		await act(async () => {
			if (input) setFieldValue(input, "Architecture");
		});
		expect(host.querySelectorAll("[data-rp-action]").length).toBe(0);
		expect(host.querySelector('[data-rp-artifact="specs/design-deck"]') === null).toBe(false);
	});

	test("pressing Enter on a URL opens Browser directly via musepi-open-url", async () => {
		const { shell, views } = makePanelShell();
		await act(async () => {
			root.render(<RightPanelEmptyHome panelShell={shell} />);
		});
		await flush();

		const openedUrls: string[] = [];
		const onOpenUrl = (e: Event): void => {
			openedUrls.push((e as CustomEvent<{ url: string }>).detail.url);
		};
		window.addEventListener("musepi-open-url", onOpenUrl);

		const input = host.querySelector<HTMLInputElement>(".gui-rp-search-input");
		const form = host.querySelector<HTMLFormElement>(".gui-rp-search-form");
		await act(async () => {
			if (input) setFieldValue(input, "localhost:3000/app");
		});
		expect(host.querySelector(".gui-rp-url-banner")?.textContent).toContain("http://localhost:3000/app");

		await act(async () => {
			form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
		});
		window.removeEventListener("musepi-open-url", onOpenUrl);

		expect(openedUrls).toEqual(["http://localhost:3000/app"]);
		expect(views).toContain("browser");
	});

	test("clicking Plugins quick-action opens launchable plugin panel list and routes Manage plugins to plugins tab", async () => {
		const { shell, openedTabs } = makePanelShell({
			extTabs: [
				{
					slot: "panel.tab.re-craft",
					extensionId: "musepi-re-craft-studio",
					label: "逆向复现",
					code: "",
					availability: "always",
				},
				{
					slot: "panel.tab.hidden",
					extensionId: "hidden-plugin",
					label: "隐藏面板",
					code: "",
					availability: "on-demand",
				},
				{
					slot: "panel.tab.side-question",
					extensionId: "panel-side-question",
					label: "分支提问",
					code: "",
					availability: "always",
				},
			],
		});
		const baseRpc = shell.rpc;
		shell.rpc = {
			...baseRpc,
			request: async (method: string, params?: unknown) => {
				if (method === "mcp.apps.list") {
					return {
						apps: [
							{
								serverName: "demo-mcp",
								toolName: "open_view",
								title: "Demo MCP",
								ui: {
									resourceUri: "ui://demo/view.html",
									entrypoints: [{ type: "aux_pane", title: "Demo View" }],
								},
							},
						],
					};
				}
				return baseRpc.request(method, params);
			},
		} as unknown as RpcClient;

		await act(async () => {
			root.render(<RightPanelEmptyHome panelShell={shell} column={0} />);
		});
		await flush();

		const pluginsBtn = host.querySelector<HTMLButtonElement>('[data-rp-action="plugins"]');
		expect(pluginsBtn === null).toBe(false);
		expect(pluginsBtn?.textContent).toContain("2");

		const capabilityEvents: Array<{ tab?: string } | null> = [];
		const onCap = (e: Event): void => {
			capabilityEvents.push((e as CustomEvent<{ tab?: string }>).detail ?? null);
		};
		window.addEventListener("musepi-open-capability", onCap);

		// Clicking Plugins opens the picker menu instead of jumping to Skills.
		await act(async () => pluginsBtn?.click());
		await flush();
		expect(capabilityEvents.length).toBe(0);

		const items = [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
		expect(items.map(i => i.textContent)).toEqual(["逆向复现", "Demo Viewdemo-mcp", "管理插件…"]);

		// Clicking a plugin panel opens ext:panel.tab.re-craft directly.
		await act(async () => items[0]?.click());
		expect(openedTabs).toEqual([{ surface: "ext:panel.tab.re-craft", label: "逆向复现" }]);

		// Re-open and click Manage plugins… -> jumps to capability center plugins tab (not skills).
		await act(async () => pluginsBtn?.click());
		await flush();
		const reopenItems = [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
		await act(async () => reopenItems[2]?.click());
		window.removeEventListener("musepi-open-capability", onCap);
		expect(capabilityEvents).toEqual([{ tab: "plugins" }]);
	});

	test("persists customize-sections toggles in localStorage", async () => {
		const { shell } = makePanelShell();
		await act(async () => {
			root.render(<RightPanelEmptyHome panelShell={shell} />);
		});
		await flush();

		const customizeBtn = host.querySelector<HTMLButtonElement>(".gui-rp-customize-btn");
		expect(customizeBtn === null).toBe(false);
		await act(async () => customizeBtn?.click());
		await flush();

		const menuItems = [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitemcheckbox"]')];
		expect(menuItems.length).toBe(4);
		const tasksItem = menuItems[3];
		expect(tasksItem?.getAttribute("aria-checked")).toBe("true");

		await act(async () => tasksItem?.click());
		expect(host.querySelector('[data-rp-section="tasks"]') === null).toBe(true);
		const stored = JSON.parse(localStorage.getItem(RIGHT_PANEL_SECTIONS_KEY) ?? "{}") as { tasks?: boolean };
		expect(stored.tasks).toBe(false);
	});

	test("renders multi-slide markdown artifact as interactive carousel", async () => {
		await act(async () => {
			root.render(
				<ArtifactEntryView
					artifact={{
						dir: "deck",
						dirName: "deck",
						title: "Release Deck",
						entry: "slides.md",
						kind: "deck",
						renderer: "markdown",
					}}
					content={{ text: "# Slide One\n<!-- slide -->\n# Slide Two", truncated: false }}
					contentError={null}
				/>,
			);
		});
		expect(host.querySelector("[data-artifact-carousel]") === null).toBe(false);
		expect(host.querySelector(".gui-art-carousel-counter")?.textContent).toBe("1 / 2");
		expect(host.textContent).toContain("Slide One");

		const nextBtn = host.querySelectorAll<HTMLButtonElement>(".gui-art-carousel-bar button")[1];
		act(() => nextBtn?.click());
		expect(host.querySelector(".gui-art-carousel-counter")?.textContent).toBe("2 / 2");
		expect(host.textContent).toContain("Slide Two");
	});
});

describe("Portal Anti-Clip Tooltips & Browser Layering Coordination", () => {
	test("positions portal tooltip tightly below the hovered row and flips/clamps near viewport edges", () => {
		const placed = computeLeftPortalTooltipPosition({
			anchorRect: { left: 960, top: 200, right: 1260, bottom: 230, width: 300, height: 30 },
			panelRect: { left: 940, top: 48, right: 1280, bottom: 800, width: 340, height: 752 },
			viewportWidth: 1280,
			viewportHeight: 800,
			tipWidth: 280,
			tipHeight: 44,
		});
		expect(placed.side).toBe("bottom");
		expect(placed.top).toBe(236);
		expect(placed.left).toBe(960);
		expect(placed.left).toBeGreaterThanOrEqual(940);

		const nearBottom = computeLeftPortalTooltipPosition({
			anchorRect: { left: 960, top: 740, right: 1260, bottom: 770, width: 300, height: 30 },
			panelRect: { left: 940, top: 48, right: 1280, bottom: 800, width: 340, height: 752 },
			viewportWidth: 1280,
			viewportHeight: 800,
			tipWidth: 280,
			tipHeight: 44,
		});
		expect(nearBottom.side).toBe("top");
		expect(nearBottom.top).toBe(690);

		const narrow = computeLeftPortalTooltipPosition({
			anchorRect: { left: 20, top: 100, right: 300, bottom: 130, width: 280, height: 30 },
			panelRect: { left: 10, top: 0, right: 310, bottom: 600, width: 300, height: 600 },
			viewportWidth: 320,
			viewportHeight: 600,
			tipWidth: 260,
			tipHeight: 44,
		});
		expect(narrow.side).toBe("bottom");
		expect(narrow.left).toBeGreaterThanOrEqual(8);
		expect(narrow.left + 260).toBeLessThanOrEqual(312);
	});

	test("portals tooltip into document.body on hover and focus without clipping", async () => {
		const panel = document.createElement("aside");
		const btn = document.createElement("button");
		btn.type = "button";
		btn.dataset.rpTip = "bun run test:desktop test/right-panel-empty-portal.test.tsx --verbose";
		btn.dataset.rpTipDetail = "bash · running";
		panel.appendChild(btn);
		host.appendChild(panel);

		vi.spyOn(panel, "getBoundingClientRect").mockReturnValue({
			x: 920,
			y: 48,
			left: 920,
			top: 48,
			right: 1280,
			bottom: 800,
			width: 360,
			height: 752,
			toJSON: () => ({}),
		} as DOMRect);
		vi.spyOn(btn, "getBoundingClientRect").mockReturnValue({
			x: 932,
			y: 220,
			left: 932,
			top: 220,
			right: 1260,
			bottom: 250,
			width: 328,
			height: 30,
			toJSON: () => ({}),
		} as DOMRect);

		const overlayEvents: boolean[] = [];
		const onOverlay = (e: Event): void => {
			overlayEvents.push(Boolean((e as CustomEvent<{ open?: boolean }>).detail?.open));
		};
		window.addEventListener(PORTAL_OVERLAY_EVENT, onOverlay);

		await act(async () => {
			root.render(<RightPanelPortalTooltip container={panel} />);
		});

		act(() => {
			btn.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
		});
		const tip = document.body.querySelector<HTMLElement>("[data-rp-portal-tip]");
		expect(tip === null).toBe(false);
		expect(tip?.parentElement).toBe(document.body);
		expect(tip?.style.position).toBe("fixed");
		expect(tip?.dataset.side).toBe("bottom");
		expect(tip?.textContent).toContain("--verbose");
		expect(overlayEvents.includes(true)).toBe(true);

		act(() => {
			panel.dispatchEvent(new MouseEvent("mouseleave", { bubbles: false }));
		});
		expect(document.body.querySelector("[data-rp-portal-tip]") === null).toBe(true);
		window.removeEventListener(PORTAL_OVERLAY_EVENT, onOverlay);
	});

	test("ManagedBrowserHost yields z-index and pointer events when modal or portal overlay opens", async () => {
		Object.defineProperty(window, "electronAPI", {
			configurable: true,
			writable: true,
			value: {
				onManagedBrowserState: () => () => {},
				onManagedBrowserConfirm: () => () => {},
				onManagedBrowserUploadRequest: () => () => {},
				onManagedBrowserUploadDismiss: () => () => {},
				onManagedBrowserCreateTab: () => () => {},
				onManagedBrowserSelectTab: () => () => {},
				onManagedBrowserCloseTab: () => () => {},
				managedBrowserGetState: vi.fn().mockResolvedValue({ port: null, activity: null, busyTabIds: [] }),
				managedBrowserHostReady: vi.fn().mockResolvedValue({ ok: true }),
				managedBrowserGuestGone: vi.fn().mockResolvedValue(undefined),
			},
		});

		void createTab("https://example.com/", { tabId: "tab-layer" }).catch(() => {});
		setPaneRect({ x: 800, y: 60, width: 420, height: 600, scale: 1 });

		await act(async () => {
			root.render(<ManagedBrowserHost />);
		});

		const managed = host.querySelector<HTMLElement>(".gui-managed-host");
		expect(managed === null).toBe(false);
		expect(managed?.style.zIndex).toBe("880");
		expect(managed?.style.opacity).toBe("1");

		// Portal tooltip opens → browser yields inner webview pointer events.
		await act(async () => {
			window.dispatchEvent(new CustomEvent(PORTAL_OVERLAY_EVENT, { detail: { open: true } }));
		});
		expect(managed?.dataset.overlayYield).toBe("popover");

		// Modal opens (dialog / command palette / onboarding) → drops z-index to 0 & opacity 0.
		await act(async () => {
			document.documentElement.dataset.guiModalOpen = "true";
			await Promise.resolve();
		});
		expect(managed?.dataset.overlayYield).toBe("modal");
		expect(managed?.style.zIndex).toBe("0");
		expect(managed?.style.opacity).toBe("0");
		expect(managed?.style.pointerEvents).toBe("none");

		// Modal closes → browser restores cleanly.
		await act(async () => {
			delete document.documentElement.dataset.guiModalOpen;
			window.dispatchEvent(new CustomEvent(PORTAL_OVERLAY_EVENT, { detail: { open: false } }));
			await Promise.resolve();
		});
		expect(managed?.style.zIndex).toBe("880");
		expect(managed?.style.opacity).toBe("1");
	});
});
