import { describe, expect, it } from "bun:test";
import { Window } from "happy-dom";

// Install DOM globals only when absent so co-running test files that already
// initialized happy-dom (with readonly properties like `navigator`) stay clean.
const win = new Window({ url: "http://localhost:5173/" });
for (const [key, value] of Object.entries({
	window: win,
	document: win.document,
	navigator: win.navigator,
	HTMLElement: win.HTMLElement,
	Element: win.Element,
	Node: win.Node,
	Event: win.Event,
	CustomEvent: win.CustomEvent,
	KeyboardEvent: win.KeyboardEvent,
	MouseEvent: win.MouseEvent,
	MutationObserver: win.MutationObserver,
	NodeFilter: win.NodeFilter,
	localStorage: win.localStorage,
	sessionStorage: win.sessionStorage,
	matchMedia: win.matchMedia.bind(win),
	ResizeObserver:
		win.ResizeObserver ??
		class {
			observe() {}
			unobserve() {}
			disconnect() {}
		},
	IntersectionObserver: class {
		observe() {}
		unobserve() {}
		disconnect() {}
	},
	getComputedStyle: win.getComputedStyle.bind(win),
	requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0) as unknown as number,
	cancelAnimationFrame: (id: number) => clearTimeout(id),
})) {
	if (!(key in globalThis) || (globalThis as Record<string, unknown>)[key] === undefined) {
		Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
	}
}

import type { RpcClient } from "@musepi/client-core";
import { formatAgentLastActivity } from "@musepi/client-core/src/lib/agent-identity";
import { EMPTY_PANEL_TAB_STATE, serializePanelTabs, upsertPanelTab } from "@musepi/client-core/src/lib/panel-tabs";
import { GuiSessionStore } from "@musepi/client-core/src/lib/session-store";
import { registerSideSessionStore, unregisterSideSessionStore } from "@musepi/client-core/src/lib/side-session-stores";
import { useSlotComponents } from "@musepi/client-core/src/lib/slot-registry";
import {
	readWelcomeStatsMode,
	setWelcomeStatsMode,
	WELCOME_STATS_MINI_MODE_KEY,
	WELCOME_STATS_MODE_KEY,
	welcomeStatsModeKey,
} from "@musepi/client-core/src/lib/usage-insights";
import { usePanelTabs } from "@musepi/client-core/src/lib/use-panel-tabs";
import { COMPOSER_BAR_SLOT, COMPOSER_DOCK_SLOT } from "@musepi/client-ui-composer/client";
import {
	insertReferenceIntoAddToChat,
	readAddToChatValue,
	registerAddToChatDraft,
} from "@musepi/client-ui-composer/src/composer/add-to-chat";
import {
	SessionComposer,
	type SessionComposerProps,
	type SlotHostProps,
} from "@musepi/client-ui-composer/src/composer/SessionComposer";
import { parseHighlightSpans } from "@musepi/client-ui-composer/src/composer/token-spans";
import { lookupSessionTitle, seedSessionTitle } from "@musepi/client-ui-composer/src/composer/use-composer-marks";
import { focusPaneComposerOnBlankClick } from "@musepi/client-ui-conversation/src/client/pane-composer-focus";
import { SideSessionView } from "@musepi/client-ui-conversation/src/client/SideSessionView";
import { SplitPaneContainer } from "@musepi/client-ui-conversation/src/client/SplitPaneContainer";
import { GuiHeader } from "@musepi/client-ui-layout/src/client/GuiHeader";
import type { SessionEntry } from "@musepi/pi-wire";
import { act } from "react";
import { createRoot } from "react-dom/client";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function makeRpc(overrides?: Record<string, unknown>): RpcClient {
	return {
		request: async (method: string) => {
			if (overrides && method in overrides) return overrides[method];
			if (method === "settings.get") return {};
			if (method === "session.list") return [];
			if (method === "session.todos") return { items: [] };
			if (method === "extensions.list") return { components: [] };
			return null;
		},
		addEventListener: () => () => {},
		dispose: () => {},
	} as unknown as RpcClient;
}

function makeMessageEntry(id: string, role: "user" | "assistant", text: string, timestamp: number): SessionEntry {
	return {
		type: "message",
		id,
		parentId: null,
		timestamp,
		message: {
			role,
			content: [{ type: "text", text }],
			timestamp,
		},
	} as unknown as SessionEntry;
}

async function mount(node: React.ReactNode): Promise<{ host: HTMLDivElement; unmount: () => void }> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	await act(async () => {
		root.render(node);
	});
	return {
		host,
		unmount: () => {
			act(() => {
				root.unmount();
			});
			host.remove();
		},
	};
}

function makeSeededStore(sessionId: string, entries: SessionEntry[]): GuiSessionStore {
	return new GuiSessionStore(
		sessionId,
		{
			entries,
			cursor: entries.length,
			isStreaming: false,
			projections: {
				values: {
					contextUsage: {
						tokens: 12000,
						contextWindow: 128000,
						percent: 9.4,
						model: "opencode-go/muse-ember-1.1",
					},
					sessionMode: {
						planMode: false,
						goalMode: { enabled: false },
					},
				},
			},
		} as never,
		"/workspace/demo",
	);
}

describe("split-pane peer parity", () => {
	it("renders peer SideSessionView with avatar island, Chat|Map switch, MessageTreeButton, and floating composer parity", async () => {
		const sessionId = "sess-peer-right";
		const entries = [
			makeMessageEntry("u1", "user", "hello?", Date.now() - 3 * 60_000),
			makeMessageEntry("a1", "assistant", "Hi there!", Date.now() - 2 * 60_000),
		];
		const registryRpc = makeRpc({
			"session.resume": {
				cwd: "/workspace/demo",
				initial: {
					entries,
					cursor: entries.length,
					isStreaming: false,
					projections: {
						values: {
							contextUsage: {
								tokens: 12000,
								contextWindow: 128000,
								percent: 9.4,
								model: "opencode-go/muse-ember-1.1",
							},
							sessionMode: {
								planMode: false,
								goalMode: { enabled: false },
							},
						},
					},
				},
			},
		});
		const wrappedRpc = new Proxy(registryRpc, { get: (target, prop, recv) => Reflect.get(target, prop, recv) });
		const store = makeSeededStore(sessionId, entries);
		registerSideSessionStore(sessionId, store);

		let capturedComposerProps: SessionComposerProps | null = null;
		let agentInfoClicks = 0;
		const StubSlotHost = ({ slot, registryRpc: r }: SlotHostProps) => (
			<div data-stub-slot={slot} data-same-registry={String(r === registryRpc)} />
		);

		try {
			const { host, unmount } = await mount(
				<SideSessionView
					sessionId={sessionId}
					label="hello?"
					hideHeader
					peerChrome
					rpc={wrappedRpc}
					registryRpc={registryRpc}
					slotHost={StubSlotHost}
					showPets={false}
					activeSessionId="sess-primary"
					onOpenAgentInfo={() => {
						agentInfoClicks += 1;
					}}
					renderComposer={props => {
						capturedComposerProps = props;
						return <div data-stub-composer="true" />;
					}}
				/>,
			);
			await act(async () => {
				await new Promise(resolve => setTimeout(resolve, 20));
			});

			expect(host.querySelector(".gui-side-session--peer") !== null).toBe(true);
			expect(host.querySelector(".gui-side-session-head") === null).toBe(true);
			expect(host.querySelector(".gui-chat-head") !== null).toBe(true);
			expect(host.querySelector(".gui-agent-island-body") !== null).toBe(true);
			expect(host.querySelector(".gui-agent-island") !== null).toBe(true);
			expect(host.querySelector(".gui-surface-mode") !== null).toBe(true);
			expect(host.querySelector(".gui-composer-wrap.gui-composer-wrap--floating.px-5.pb-1") !== null).toBe(true);
			expect(host.querySelector(".gui-side-session-body .tr-root--compact") === null).toBe(true);
			expect(host.querySelector(".gui-side-session-body .gui-agent-avatar") === null).toBe(true);

			await act(async () => {
				host.querySelector<HTMLButtonElement>(".gui-agent-island")?.click();
			});
			expect(agentInfoClicks).toBe(1);

			expect(capturedComposerProps !== null).toBe(true);
			expect(capturedComposerProps?.keepModelChip).toBe(false);
			expect(capturedComposerProps?.slotHost).toBe(StubSlotHost);
			expect(capturedComposerProps?.registryRpc).toBe(registryRpc);
			expect(capturedComposerProps?.showPets).toBe(false);
			expect(capturedComposerProps?.contextUsage?.tokens).toBe(12000);
			expect(capturedComposerProps?.companionMood).toBeDefined();
			expect(capturedComposerProps?.companionState).toBeDefined();

			// Toggle to map canvas and verify TurnMapCanvas replaces the chat island view.
			const tabs = host.querySelectorAll<HTMLButtonElement>(".gui-surface-mode-btn");
			expect(tabs.length).toBe(2);
			await act(async () => {
				tabs[1]?.click();
			});
			expect(host.querySelector(".gui-agent-island") === null).toBe(true);
			expect(tabs[1]?.getAttribute("aria-selected")).toBe("true");

			unmount();
		} finally {
			unregisterSideSessionStore(sessionId);
		}
	});

	it("keeps compact drawer SideSessionView free of peer chrome", async () => {
		const sessionId = "sess-drawer";
		const entries = [makeMessageEntry("u1", "user", "note", Date.now())];
		const rpc = makeRpc({
			"session.resume": {
				cwd: "/workspace/demo",
				initial: { entries, cursor: entries.length, isStreaming: false },
			},
		});
		const store = makeSeededStore(sessionId, entries);
		registerSideSessionStore(sessionId, store);
		try {
			const { host, unmount } = await mount(
				<SideSessionView
					sessionId={sessionId}
					label="Drawer"
					rpc={rpc}
					activeSessionId="sess-primary"
					renderComposer={() => <div data-stub-composer="true" />}
				/>,
			);
			await act(async () => {
				await new Promise(resolve => setTimeout(resolve, 20));
			});
			expect(host.querySelector(".gui-side-session--peer") === null).toBe(true);
			expect(host.querySelector(".gui-side-session-head") !== null).toBe(true);
			expect(host.querySelector(".gui-chat-head") === null).toBe(true);
			expect(host.querySelector(".gui-agent-island") === null).toBe(true);
			expect(host.querySelector(".gui-composer-wrap--floating") === null).toBe(true);
			unmount();
		} finally {
			unregisterSideSessionStore(sessionId);
		}
	});

	it("formats agent last activity relative timestamps consistently", () => {
		const now = 1_700_000_000_000;
		expect(formatAgentLastActivity([], now)).toBeNull();
		expect(formatAgentLastActivity([makeMessageEntry("m1", "user", "a", now - 10_000)], now)).toBeTruthy();
		expect(formatAgentLastActivity([makeMessageEntry("m2", "user", "b", now - 5 * 60_000)], now)).toContain("5");
		expect(formatAgentLastActivity([makeMessageEntry("m3", "user", "c", now - 11 * 3_600_000)], now)).toContain("11");
	});

	it("forwards registryRpc through SessionComposer so wrapped session RPCs still resolve COMPOSER_DOCK_SLOT", async () => {
		const registryRpc = {
			request: async (method: string) => {
				if (method === "extensions.list") {
					return {
						version: 1,
						extensions: [],
						components: [
							{
								slot: COMPOSER_DOCK_SLOT,
								id: "activity",
								extensionId: "musepi-stats-pills",
								code: "export default () => null;",
							},
						],
					};
				}
				return {};
			},
			addEventListener: () => () => {},
			dispose: () => {},
		} as unknown as RpcClient;
		const wrappedRpc = new Proxy(registryRpc, {
			get(target, prop, recv) {
				if (prop === "request") {
					return async (method: string) => {
						if (method === "extensions.list") {
							return { version: 1, extensions: [], components: [] };
						}
						return {};
					};
				}
				return Reflect.get(target, prop, recv);
			},
		});

		const observedSlotRegistries: Array<RpcClient | null | undefined> = [];
		const StubSlotHost = ({ slot, registryRpc: r }: SlotHostProps) => {
			if (slot === COMPOSER_DOCK_SLOT) observedSlotRegistries.push(r);
			return <div data-stub-dock={slot} />;
		};

		// Keep a root shell consumer mounted on registryRpc (matching app.tsx).
		function Primer(): React.ReactNode {
			useSlotComponents(registryRpc, COMPOSER_DOCK_SLOT);
			return null;
		}
		const primer = await mount(<Primer />);
		await act(async () => {
			await new Promise(resolve => setTimeout(resolve, 20));
		});

		const { host, unmount } = await mount(
			<SessionComposer
				working={false}
				onSend={() => {}}
				onStop={() => {}}
				rpc={wrappedRpc}
				registryRpc={registryRpc}
				slotHost={StubSlotHost}
				sessionId="sess-wrapped"
				quotes={[]}
				onQuotesChange={() => {}}
				keepModelChip={false}
			/>,
		);
		await act(async () => {
			await new Promise(resolve => setTimeout(resolve, 20));
		});

		expect(COMPOSER_DOCK_SLOT).toBe("conversation.composer.dock");
		expect(COMPOSER_BAR_SLOT).toBe("conversation.composer.bar");
		expect(host.querySelector(".gui-composer-below-dock") !== null).toBe(true);
		expect(observedSlotRegistries.some(r => r === registryRpc)).toBe(true);
		unmount();
		primer.unmount();
	});

	it("switches usePanelTabs cleanly per session without clobbering the next session's saved tabs", async () => {
		const keyA = "musepi-gui-panel-tabs-test-a";
		const keyB = "musepi-gui-panel-tabs-test-b";
		localStorage.setItem(
			keyA,
			JSON.stringify(
				serializePanelTabs(
					upsertPanelTab(EMPTY_PANEL_TAB_STATE, { surface: "diff", target: null, label: "Changes" }),
				),
			),
		);
		localStorage.setItem(
			keyB,
			JSON.stringify(
				serializePanelTabs(
					upsertPanelTab(EMPTY_PANEL_TAB_STATE, { surface: "files", target: null, label: "Files" }),
				),
			),
		);

		const seen: Array<{ key: string; surfaces: string[] }> = [];
		function Reader({ storageKey }: { storageKey: string }): React.ReactNode {
			const tabs = usePanelTabs(storageKey);
			seen.push({ key: storageKey, surfaces: tabs.tabs.map(tab => tab.surface) });
			return <div data-tab-surfaces={tabs.tabs.map(tab => tab.surface).join(",")} />;
		}

		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		try {
			await act(async () => {
				root.render(<Reader storageKey={keyA} />);
			});
			expect(host.querySelector("[data-tab-surfaces]")?.getAttribute("data-tab-surfaces")).toBe("diff");

			await act(async () => {
				root.render(<Reader storageKey={keyB} />);
			});
			expect(host.querySelector("[data-tab-surfaces]")?.getAttribute("data-tab-surfaces")).toBe("files");
			// Verify keyB in localStorage was never overwritten by keyA's tabs.
			expect(JSON.parse(localStorage.getItem(keyB) ?? "{}").tabs?.[0]?.surface).toBe("files");
			expect(JSON.parse(localStorage.getItem(keyA) ?? "{}").tabs?.[0]?.surface).toBe("diff");
			// Every render observing keyB must show only keyB's tabs (zero stale flash).
			expect(seen.filter(row => row.key === keyB).every(row => row.surfaces.join(",") === "files")).toBe(true);
		} finally {
			act(() => {
				root.unmount();
			});
			host.remove();
			localStorage.removeItem(keyA);
			localStorage.removeItem(keyB);
		}
	});

	it("renders floating SessionInfoCard in peer SideSessionView when sessionInfoOpen is true and omits in-head toggle", async () => {
		const sessionId = "sess-peer-info";
		const entries = [makeMessageEntry("u1", "user", "hi", Date.now())];
		const rpc = makeRpc({
			"session.resume": {
				cwd: "/workspace/demo",
				initial: { entries, cursor: entries.length, isStreaming: false },
			},
		});
		const store = makeSeededStore(sessionId, entries);
		registerSideSessionStore(sessionId, store);
		try {
			const { host, unmount } = await mount(
				<SideSessionView
					sessionId={sessionId}
					label="Peer Info"
					hideHeader
					peerChrome
					sessionInfoOpen
					onToggleSessionInfo={() => {}}
					rpc={rpc}
					activeSessionId="sess-primary"
					renderComposer={() => <div data-stub-composer="true" />}
				/>,
			);
			await act(async () => {
				await new Promise(resolve => setTimeout(resolve, 20));
			});
			expect(host.querySelector(".gui-chat-head-right") !== null).toBe(true);
			expect(host.querySelector(".gui-chat-info-toggle") === null).toBe(true);
			expect(host.querySelector(".gui-session-info--float") !== null).toBe(true);
			unmount();
		} finally {
			unregisterSideSessionStore(sessionId);
		}
	});

	it("renders session-info button in GuiHeader single-session mode and omits it in split mode", async () => {
		const rpc = makeRpc();
		const headerStore = makeSeededStore("sess-header", []);
		const single = await mount(
			<GuiHeader
				store={headerStore}
				rpc={rpc}
				sideCollapsed={false}
				onToggleSidebar={() => {}}
				onToggleRightPanel={() => {}}
				onToggleFocusMode={() => {}}
				onOpenShortcuts={() => {}}
				onOpenSearch={() => {}}
				terminalOpen={false}
				onToggleTerminal={() => {}}
				project="/workspace/demo"
				onAddProject={() => {}}
				onNewSession={() => {}}
				onOpenSettings={() => {}}
				onToggleSessionInfo={() => {}}
				sessionInfoOpen={false}
			/>,
		);
		expect(single.host.querySelector('[data-header-trigger="session-info"]') !== null).toBe(true);
		single.unmount();

		const split = await mount(
			<GuiHeader
				store={headerStore}
				rpc={rpc}
				sideCollapsed={false}
				splitActive
				onToggleSidebar={() => {}}
				onToggleRightPanel={() => {}}
				onToggleFocusMode={() => {}}
				onOpenShortcuts={() => {}}
				onOpenSearch={() => {}}
				terminalOpen={false}
				onToggleTerminal={() => {}}
				project="/workspace/demo"
				onAddProject={() => {}}
				onNewSession={() => {}}
				onOpenSettings={() => {}}
				onToggleSessionInfo={() => {}}
				sessionInfoOpen={false}
			/>,
		);
		expect(split.host.querySelector('[data-header-trigger="session-info"]') === null).toBe(true);
		split.unmount();
	});

	it("focuses the pane composer only on blank clicks without active selection", async () => {
		const { host, unmount } = await mount(
			<div
				data-pane-root="true"
				onClick={e => {
					focusPaneComposerOnBlankClick(e, e.currentTarget);
				}}
			>
				<div className="tr-row">
					<div className="tr-body">Message text</div>
					<button type="button" data-action="true">
						Action
					</button>
				</div>
				<div className="gui-composer-shell">
					<textarea className="gui-composer-editor" />
				</div>
			</div>,
		);
		const editor = host.querySelector<HTMLTextAreaElement>(".gui-composer-editor")!;
		const row = host.querySelector<HTMLElement>(".tr-row")!;
		const body = host.querySelector<HTMLElement>(".tr-body")!;
		const action = host.querySelector<HTMLButtonElement>("[data-action]")!;

		await act(async () => {
			body.click();
		});
		expect(document.activeElement === editor).toBe(false);

		await act(async () => {
			action.click();
		});
		expect(document.activeElement === editor).toBe(false);

		await act(async () => {
			row.click();
		});
		expect(document.activeElement === editor).toBe(true);

		editor.blur();
		const origGetSelection = window.getSelection.bind(window);
		Object.defineProperty(window, "getSelection", {
			configurable: true,
			value: () => ({ isCollapsed: false }),
		});
		try {
			await act(async () => {
				row.click();
			});
			expect(document.activeElement === editor).toBe(false);
		} finally {
			Object.defineProperty(window, "getSelection", {
				configurable: true,
				value: origGetSelection,
			});
		}
		unmount();
	});

	it("focuses split panes in capture phase even when inner controls stop propagation", async () => {
		const focused: string[] = [];
		const { host, unmount } = await mount(
			<SplitPaneContainer
				root={{
					kind: "split",
					id: "s1",
					direction: "row",
					ratio: 0.5,
					first: { kind: "leaf", id: "primary", sessionId: "sess-a", label: "A" },
					second: { kind: "leaf", id: "pane-2", sessionId: "sess-b", label: "B" },
				}}
				focusedPaneId="primary"
				onFocusPane={paneId => focused.push(paneId)}
				onResizeSplit={() => {}}
				onSplitPane={() => {}}
				onClosePane={() => {}}
				renderPane={leaf => (
					<div>
						<button type="button" data-stop-btn={leaf.id} onPointerDown={e => e.stopPropagation()}>
							{leaf.label}
						</button>
					</div>
				)}
			/>,
		);
		const btn = host.querySelector<HTMLButtonElement>('[data-stop-btn="pane-2"]')!;
		await act(async () => {
			btn.dispatchEvent(new window.Event("pointerdown", { bubbles: true, cancelable: true }));
		});
		expect(focused).toEqual(["pane-2"]);

		focused.length = 0;
		await act(async () => {
			btn.focus();
		});
		expect(focused).toEqual(["pane-2"]);
		unmount();
	});

	it("applies dock-lifted class and omits inline right padding on GuiHeader when rightDockLifted is true", async () => {
		const rpc = makeRpc();
		const headerStore = makeSeededStore("sess-lifted", []);
		const { host, unmount } = await mount(
			<GuiHeader
				store={headerStore}
				rpc={rpc}
				sideCollapsed={false}
				rightDockLifted
				onToggleSidebar={() => {}}
				onToggleRightPanel={() => {}}
				onToggleFocusMode={() => {}}
				onOpenShortcuts={() => {}}
				onOpenSearch={() => {}}
				terminalOpen={false}
				onToggleTerminal={() => {}}
				project="/workspace/demo"
				onAddProject={() => {}}
				onNewSession={() => {}}
				onOpenSettings={() => {}}
			/>,
		);
		const header = host.querySelector<HTMLElement>(".gui-header")!;
		expect(header.classList.contains("gui-header--dock-lifted")).toBe(true);
		expect(header.getAttribute("data-right-dock-lifted")).toBe("true");
		expect(header.style.paddingRight).toBe("");
		unmount();
	});

	it("places global pause and mini-chat beside the command capsule in the leading cluster", async () => {
		const rpc = makeRpc();
		const headerStore = makeSeededStore("sess-leading-tools", []);
		const { host, unmount } = await mount(
			<GuiHeader
				store={headerStore}
				rpc={rpc}
				sideCollapsed={false}
				onToggleSidebar={() => {}}
				onToggleRightPanel={() => {}}
				onToggleFocusMode={() => {}}
				onOpenShortcuts={() => {}}
				onOpenSearch={() => {}}
				onToggleGlobalPause={() => {}}
				terminalOpen={false}
				onToggleTerminal={() => {}}
				project="/workspace/demo"
				onAddProject={() => {}}
				onNewSession={() => {}}
				onOpenSettings={() => {}}
			/>,
		);
		const leading = host.querySelector<HTMLElement>(".gui-header-menu")!;
		const trailing = host.querySelector<HTMLElement>(".gui-header-global-controls")!;
		const command = leading.querySelector<HTMLElement>('[data-header-trigger="command"]')!;
		const globalPause = leading.querySelector<HTMLElement>('[data-header-trigger="global-pause"]')!;
		const miniChat = leading.querySelector<HTMLElement>('[data-header-trigger="mini-chat"]')!;
		expect(command !== null).toBe(true);
		expect(globalPause !== null).toBe(true);
		expect(miniChat !== null).toBe(true);
		expect((command.compareDocumentPosition(globalPause) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0).toBe(true);
		expect((globalPause.compareDocumentPosition(miniChat) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0).toBe(true);
		expect(trailing.querySelector('[data-header-trigger="global-pause"]') === null).toBe(true);
		expect(trailing.querySelector('[data-header-trigger="mini-chat"]') === null).toBe(true);
		unmount();
	});

	it("isolates welcome stats expand/collapse storage between main and mini windows", () => {
		const origLocation = globalThis.location;
		try {
			localStorage.removeItem(WELCOME_STATS_MODE_KEY);
			localStorage.removeItem(WELCOME_STATS_MINI_MODE_KEY);
			Object.defineProperty(globalThis, "location", {
				configurable: true,
				value: { search: "" },
			});
			expect(welcomeStatsModeKey()).toBe(WELCOME_STATS_MODE_KEY);
			setWelcomeStatsMode("expanded");
			expect(readWelcomeStatsMode()).toBe("expanded");

			Object.defineProperty(globalThis, "location", {
				configurable: true,
				value: { search: "?mini=1" },
			});
			expect(welcomeStatsModeKey()).toBe(WELCOME_STATS_MINI_MODE_KEY);
			expect(readWelcomeStatsMode()).toBe("compact");
			setWelcomeStatsMode("expanded");
			expect(readWelcomeStatsMode()).toBe("expanded");

			Object.defineProperty(globalThis, "location", {
				configurable: true,
				value: { search: "" },
			});
			setWelcomeStatsMode("compact");
			expect(readWelcomeStatsMode()).toBe("compact");

			Object.defineProperty(globalThis, "location", {
				configurable: true,
				value: { search: "?mini=1" },
			});
			expect(readWelcomeStatsMode()).toBe("expanded");
		} finally {
			Object.defineProperty(globalThis, "location", {
				configurable: true,
				value: origLocation,
			});
			localStorage.removeItem(WELCOME_STATS_MODE_KEY);
			localStorage.removeItem(WELCOME_STATS_MINI_MODE_KEY);
		}
	});

	it("exposes Split submenu with right and down actions inside GuiHeader titleMenu", async () => {
		const rpc = makeRpc();
		const headerStore = makeSeededStore("sess-split-menu", []);
		const calls: string[] = [];
		const { host, unmount } = await mount(
			<GuiHeader
				store={headerStore}
				rpc={rpc}
				sideCollapsed={false}
				onToggleSidebar={() => {}}
				onToggleRightPanel={() => {}}
				onToggleFocusMode={() => {}}
				onOpenShortcuts={() => {}}
				onOpenSearch={() => {}}
				onSplitRight={() => calls.push("right")}
				onSplitDown={() => calls.push("down")}
				terminalOpen={false}
				onToggleTerminal={() => {}}
				project="/workspace/demo"
				onAddProject={() => {}}
				onNewSession={() => {}}
				onOpenSettings={() => {}}
				onOpenCollab={() => {}}
				onDeleteSession={async () => true}
			/>,
		);
		await act(async () => {
			host.querySelector<HTMLButtonElement>('[data-header-trigger="titleMenu"]')?.click();
		});
		const trigger = document.body.querySelector<HTMLButtonElement>('[data-header-submenu="split"]');
		expect(trigger !== null).toBe(true);
		await act(async () => {
			trigger?.click();
		});
		await act(async () => {
			document.body.querySelector<HTMLButtonElement>('[data-header-split-action="right"]')?.click();
		});
		expect(calls).toEqual(["right"]);

		await act(async () => {
			host.querySelector<HTMLButtonElement>('[data-header-trigger="titleMenu"]')?.click();
		});
		await act(async () => {
			document.body.querySelector<HTMLButtonElement>('[data-header-submenu="split"]')?.click();
		});
		await act(async () => {
			document.body.querySelector<HTMLButtonElement>('[data-header-split-action="down"]')?.click();
		});
		expect(calls).toEqual(["right", "down"]);
		unmount();
	});

	it("inserts dragged session reference directly into target pane key and seeds title immediately", () => {
		const keyA = {};
		const keyB = {};
		let textA = "draft in focused pane";
		let textB = "";
		let caretB = 0;
		const disposers = [
			registerAddToChatDraft(keyA, {
				canInsert: () => true,
				containsFocus: () => true,
				getValue: () => textA,
				insertMention: label => {
					textA += ` @${label} `;
				},
				insertReference: label => {
					textA += ` @${label} `;
				},
			}),
			registerAddToChatDraft(keyB, {
				canInsert: () => true,
				containsFocus: () => false,
				getValue: () => textB,
				insertMention: () => {
					throw new Error("insertReference should be used for session drag drops");
				},
				insertReference: label => {
					const token = `@${label} `;
					textB += token;
					caretB = textB.length;
				},
			}),
		];
		try {
			expect(readAddToChatValue(keyB)).toBe("");
			expect(insertReferenceIntoAddToChat(keyB, "history://sess-drop-target")).toBe(true);
			expect(textA).toBe("draft in focused pane");
			expect(textB).toBe("@history://sess-drop-target ");
			expect(caretB).toBe(textB.length);

			seedSessionTitle("sess-drop-target", "Dragged Conversation Title");
			expect(lookupSessionTitle("sess-drop-target")).toBe("Dragged Conversation Title");
			const spans = parseHighlightSpans(textB, () => null, lookupSessionTitle);
			expect(spans[0]?.kind).toBe("reference");
			expect(spans[0]?.reference).toEqual({
				kind: "session",
				label: "Dragged Conversation Title",
				refId: "sess-drop-target",
			});
		} finally {
			for (const dispose of disposers) dispose();
		}
	});
});
