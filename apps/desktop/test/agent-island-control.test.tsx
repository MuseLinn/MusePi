import "./happy-dom-shim";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "bun:test";
import { setLocale } from "@musepi/client-core";
import { GuiSessionStore } from "@musepi/client-core/src/lib/session-store";
import { AGENT_INFO_SURFACE } from "@musepi/client-core/src/lib/surfaces/registry";
import { AgentIsland } from "@musepi/client-ui-conversation/src/client/AgentIsland";
import { ChatView } from "@musepi/client-ui-conversation/src/client/ChatView";
import type { SessionEntry } from "@musepi/pi-wire";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { RpcClient } from "../src/lib/rpc";

/**
 * The agent island is the agent info tab's launcher.
 *
 * Structural assertions only (happy-dom lays nothing out): the pill is a real
 * button with the expanded state exposed, one session has one tab, a click
 * opens-or-focuses it while expanding a folded panel, and a click on the tab
 * that is already visible folds the panel — the rail's own toggle rule. The
 * geometry and focus-ring rules live in agent-island-geometry.test.ts.
 */

const PANEL_KEY = "musepi-gui-panel-tabs-session-1";

const rpc = {
	request: async (method: string) => {
		if (method.startsWith("models.list")) return [];
		if (method === "git.branches") return { error: "not a repository" };
		return {};
	},
	addEventListener: () => () => {},
} as unknown as RpcClient;

const entries = [
	{
		type: "message",
		id: "user-1",
		parentId: null,
		timestamp: "2026-01-01T00:00:00.000Z",
		message: { role: "user", timestamp: 1, content: "explain the diff" },
	},
] as unknown as SessionEntry[];

function view({
	store,
	rightPanelOpen,
	onExpandRightPanel,
	onToggleRightPanel,
}: {
	store: GuiSessionStore;
	rightPanelOpen: boolean;
	onExpandRightPanel(): void;
	onToggleRightPanel(): void;
}) {
	return (
		<ChatView
			store={store}
			rpc={rpc}
			onSend={() => {}}
			onStop={() => {}}
			onDecideApproval={() => {}}
			busy={false}
			project="C:/workspace"
			onProject={() => {}}
			onSubmitNewSession={() => {}}
			rightPanelOpen={rightPanelOpen}
			onExpandRightPanel={onExpandRightPanel}
			onToggleRightPanel={onToggleRightPanel}
			terminalOpen={false}
			focusMode={false}
			onToggleFocus={() => {}}
			sessionInfoOpen
			onToggleSessionInfo={() => {}}
		/>
	);
}

async function mount(
	options: Omit<Parameters<typeof view>[0], "store">,
): Promise<{ host: HTMLElement; store: GuiSessionStore; unmount: () => Promise<void> }> {
	const store = new GuiSessionStore("session-1", { entries, cursor: 0 }, "C:/workspace");
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	await act(async () => root.render(view({ ...options, store })));
	return {
		host,
		store,
		unmount: async () => {
			await act(async () => root.unmount());
			host.remove();
			store.dispose();
		},
	};
}

/** Seed the persisted tab layout CHATVIEW reads on mount. */
function seedAgentTab(): void {
	localStorage.setItem(
		PANEL_KEY,
		JSON.stringify({
			v: 2,
			split: false,
			splitRatio: 0.5,
			tabs: [
				{
					surface: AGENT_INFO_SURFACE,
					target: "session-1",
					label: "Agent",
					readOnly: false,
					touchedAt: 1,
					dedupeKey: "session-1",
					preview: false,
					column: 0,
				},
			],
			activeId: "session.agent::session-1",
			columnActive: ["session.agent::session-1", null],
		}),
	);
}

beforeEach(() => {
	setLocale("zh-CN");
	localStorage.setItem("musepi-gui-avatars", "0");
});

afterEach(() => {
	localStorage.clear();
	document.body.innerHTML = "";
});

afterAll(() => {
	setLocale("en-US");
});

describe("agent island control", () => {
	it("is a button that reports its expanded state and the agent's role", async () => {
		const { host, unmount } = await mount({
			rightPanelOpen: false,
			onExpandRightPanel: () => {},
			onToggleRightPanel: () => {},
		});
		const island = host.querySelector<HTMLButtonElement>(".gui-agent-island");
		expect(island?.tagName).toBe("BUTTON");
		expect(island?.getAttribute("type")).toBe("button");
		expect(island?.getAttribute("aria-expanded")).toBe("false");
		expect(island?.querySelector(".gui-agent-island-go") !== null).toBe(true);
		// The role id is data; the visible name is its localized reading (the
		// workbench lane's coder before any row lands).
		expect(island?.dataset.agentRole).toBe("coder");
		// The visible reading IS the accessible name: no aria-label may replace
		// "助手 编码 · 空闲" (label-in-name). No native title tooltip either:
		// hover already reveals the island deck, and the OS tooltip covered it.
		expect(island?.getAttribute("aria-label") === null).toBe(true);
		expect(island?.textContent).toContain("助手");
		expect(island?.querySelector(".gui-agent-role-tag")?.textContent).toBe("编码");
		expect(island?.textContent).toContain("空闲");
		expect(island?.getAttribute("title") === null).toBe(true);
		await unmount();
	});

	it("includes the pending count in the accessible name without replacing the visible reading", async () => {
		const host = document.createElement("div");
		document.body.append(host);
		const root = createRoot(host);
		await act(async () => {
			root.render(
				<AgentIsland
					working={false}
					status="idle"
					roleId="coder"
					expanded={false}
					onClick={() => {}}
					avatar={<span />}
					name="助手"
					roleTag="编码"
					statusLabel="空闲"
					pendingCount={2}
					deckHidden
					pods={[]}
					openPodId={null}
					onTogglePod={() => {}}
				/>,
			);
		});
		const island = host.querySelector<HTMLButtonElement>(".gui-agent-island");
		expect(island?.getAttribute("aria-label") === null).toBe(true);
		expect(island?.textContent).toContain("助手");
		expect(island?.textContent).toContain("空闲");
		expect(island?.textContent).toContain("2 项待处理");
		await act(async () => {
			root.unmount();
		});
		host.remove();
	});

	it("morphs the island into the Agent tab's identity head", async () => {
		// The shared-element transition is the browser's; assert the primitive
		// is driven with the island's AVATAR as the old named snapshot. The
		// gesture says "this face is now the panel's head", so naming the whole
		// pill dragged its copy along and read as a rectangle stretching; the
		// avatar keeps the identity and its size change is the transition.
		localStorage.setItem("musepi-gui-avatars", "1");
		const doc = document as Document & { startViewTransition?: (update: () => void) => { finished: Promise<void> } };
		const original = doc.startViewTransition;
		let calls = 0;
		let oldName: string | null = null;
		let oldIsland: Element | null = null;
		doc.startViewTransition = update => {
			calls += 1;
			oldIsland = document.querySelector<HTMLElement>(".gui-agent-island .gui-agent-island-avatar");
			oldName = oldIsland?.style.viewTransitionName ?? null;
			update();
			return { finished: Promise.resolve() };
		};
		try {
			// Expanding a folded panel skips startViewTransition (live width
			// resize runs via flySharedElementGhost + synchronized margin-left).
			let expanded = 0;
			const folded = await mount({
				rightPanelOpen: false,
				onExpandRightPanel: () => {
					expanded += 1;
				},
				onToggleRightPanel: () => {},
			});
			const foldedIsland = folded.host.querySelector<HTMLButtonElement>(".gui-agent-island")!;
			await act(async () => foldedIsland.click());
			expect(expanded).toBe(1);
			expect(calls).toBe(0);
			await folded.unmount();

			// Reset persisted panel tabs written by the folded click above so
			// the next click switches tabs inside an already-open panel (no
			// width change), which keeps the View Transition morph.
			localStorage.removeItem(PANEL_KEY);
			const { host, unmount } = await mount({
				rightPanelOpen: true,
				onExpandRightPanel: () => {},
				onToggleRightPanel: () => {},
			});
			const island = host.querySelector<HTMLButtonElement>(".gui-agent-island")!;
			const avatar = island.querySelector<HTMLElement>(".gui-agent-island-avatar");
			expect(avatar !== null).toBe(true);
			await act(async () => island.click());
			expect(calls).toBe(1);
			// The named old snapshot is the avatar itself, not a descendant or
			// the pill around it.
			expect(oldIsland).toBe(avatar);
			expect(oldName).toBe("agent-island-surface");
			await unmount();
		} finally {
			doc.startViewTransition = original;
		}
	});

	it("opens one session.agent tab for the session and expands a folded panel", async () => {
		let expanded = 0;
		const { host, unmount } = await mount({
			rightPanelOpen: false,
			onExpandRightPanel: () => {
				expanded += 1;
			},
			onToggleRightPanel: () => {},
		});
		const island = host.querySelector<HTMLButtonElement>(".gui-agent-island")!;
		await act(async () => island.click());
		expect(expanded).toBe(1);
		const state = JSON.parse(localStorage.getItem(PANEL_KEY) ?? "null") as {
			tabs: Array<{ surface: string; target: string; dedupeKey: string }>;
			activeId: string;
		} | null;
		const tabs = state?.tabs.filter(tab => tab.surface === AGENT_INFO_SURFACE) ?? [];
		expect(tabs).toHaveLength(1);
		expect(tabs[0]?.target).toBe("session-1");
		expect(tabs[0]?.dedupeKey).toBe("session-1");
		expect(state?.activeId).toBe("session.agent::session-1");
		await unmount();
	});

	it("is expanded while its tab is the visible one", async () => {
		seedAgentTab();
		const { host, unmount } = await mount({
			rightPanelOpen: true,
			onExpandRightPanel: () => {},
			onToggleRightPanel: () => {},
		});
		const island = host.querySelector<HTMLButtonElement>(".gui-agent-island");
		expect(island?.getAttribute("aria-expanded")).toBe("true");
		await unmount();
	});

	it("folds the panel when its tab is already visible", async () => {
		seedAgentTab();
		let toggled = 0;
		let expanded = 0;
		const { host, unmount } = await mount({
			rightPanelOpen: true,
			onExpandRightPanel: () => {
				expanded += 1;
			},
			onToggleRightPanel: () => {
				toggled += 1;
			},
		});
		const island = host.querySelector<HTMLButtonElement>(".gui-agent-island")!;
		await act(async () => island.click());
		expect(toggled).toBe(1);
		expect(expanded).toBe(0);
		await unmount();
	});

	it("stays collapsed while the panel is folded even with the tab active", async () => {
		seedAgentTab();
		const { host, unmount } = await mount({
			rightPanelOpen: false,
			onExpandRightPanel: () => {},
			onToggleRightPanel: () => {},
		});
		const island = host.querySelector<HTMLButtonElement>(".gui-agent-island");
		expect(island?.getAttribute("aria-expanded")).toBe("false");
		await unmount();
	});

	it("keeps the session composer free of the model/thinking chip", async () => {
		const { host, unmount } = await mount({
			rightPanelOpen: false,
			onExpandRightPanel: () => {},
			onToggleRightPanel: () => {},
		});
		const composer = host.querySelector(".gui-composer");
		expect(composer !== null).toBe(true);
		// The chip was the composer's only model surface; it now lives in the tab.
		expect(composer?.querySelectorAll(".gui-model-capsule").length).toBe(0);
		// The rest of the input row is untouched.
		expect(composer?.querySelectorAll(".gui-composer-ico").length ?? 0).toBeGreaterThan(0);
		expect(composer?.querySelector(".gui-composer-send") !== null).toBe(true);
		await unmount();
	});
});
