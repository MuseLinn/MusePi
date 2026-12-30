import { afterAll, afterEach, describe, expect, it, vi } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { COLLAB_PROTO, CollabSocket, formatCollabLink } from "@musepi/collab-proto";
import type { AgentSnapshot, SessionHeader, SessionState, WorkspaceSessionInfo } from "@musepi/pi-wire";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { PeerClient } from "../src/lib/client";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
const { App } = await import("../src/app");
const { AdaptiveModalSheet } = await import("../src/components/shell/AdaptiveModalSheet");
const { WorkspacePanel } = await import("../src/components/panels/WorkspacePanel");
const { setLocale, t } = await import("../src/i18n/index.js");

const LINK = formatCollabLink(
	"wss://relay.example.com",
	"roompanel1234567",
	new Uint8Array(32).fill(5),
	new Uint8Array(16).fill(6),
);

const SESSIONS: WorkspaceSessionInfo[] = [
	{
		id: "s-active",
		title: "Mobile Panel Refactor",
		cwd: "/Users/dev/Projects/MusePi",
		messageCount: 6,
		working: false,
		paused: false,
		live: true,
		updatedAt: Date.now() - 60_000,
	},
];

const HEADER: SessionHeader = {
	type: "session",
	id: SESSIONS[0]!.id,
	timestamp: "2026-12-26T00:00:00Z",
	cwd: "/Users/dev/Projects/MusePi",
};

const STATE: SessionState = {
	isStreaming: false,
	queuedMessageCount: 0,
	cwd: "/Users/dev/Projects/MusePi",
	participants: [],
};

let root: Root | null = null;
let client: PeerClient | null = null;

afterEach(async () => {
	if (root) await act(async () => root?.unmount());
	root = null;
	client?.close();
	client = null;
	document.body.innerHTML = "";
	localStorage.clear();
	history.replaceState(null, "", "/");
	delete window.Capacitor;
	delete document.documentElement.dataset.harmonyChrome;
	delete document.documentElement.dataset.harmonyFold;
	setLocale("en-US");
	vi.restoreAllMocks();
});

afterAll(() => {
	void GlobalRegistrator.unregister();
});

async function renderApp({
	mobile,
	width,
	height,
	focusSession = true,
}: {
	mobile: boolean;
	width: number;
	height: number;
	focusSession?: boolean;
}): Promise<void> {
	setLocale("en-US");
	window.Capacitor = { isNativePlatform: () => mobile };
	Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: width });
	Object.defineProperty(window, "innerHeight", { configurable: true, writable: true, value: height });
	window.location.hash = LINK;
	vi.spyOn(CollabSocket.prototype, "send").mockImplementation(() => {});
	vi.spyOn(PeerClient.prototype, "connect").mockImplementation(function (this: PeerClient) {
		client = this;
		this.applyFrameForTest({ t: "workspace", sessions: SESSIONS });
	});
	const host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	await act(async () => {
		root?.render(<App />);
		await Bun.sleep(10);
	});
	if (!client) throw new Error("connection did not start");
	vi.spyOn(client, "rpc").mockImplementation((async (method: string): Promise<unknown> => {
		if (method === "git.status") return { branch: "main", staged: [], unstaged: [], untracked: [] };
		if (method === "workspace.tree") {
			return {
				rootPath: "/Users/dev/Projects/MusePi",
				truncated: false,
				entries: [{ name: "README.md", path: "README.md", isDir: false, size: 12, mtime: 1, depth: 0 }],
			};
		}
		if (method === "fs.list") return { path: "/Users/dev/Projects/MusePi", entries: [] };
		if (method === "terminal.list") return { terminals: [] };
		if (method === "notes.list") return { notes: [] };
		if (method === "mcp.servers.list") return { servers: [] };
		if (method === "board.list") return { boards: [] };
		return {};
	}) as PeerClient["rpc"]);
	if (focusSession) {
		await act(async () => {
			client?.selectWorkspaceSession(SESSIONS[0]!.id);
			client?.applyFrameForTest({
				t: "welcome",
				proto: COLLAB_PROTO,
				header: HEADER,
				state: STATE,
				agents: [
					{
						id: "worker-1",
						displayName: "mobile-layout",
						kind: "sub",
						status: "running",
						hasSessionFile: false,
						createdAt: 1,
						lastActivity: 1,
					} satisfies AgentSnapshot,
				],
				entryCount: 0,
			});
			await Bun.sleep(20);
		});
	}
}

async function openPanelFromHeader(panelId: string): Promise<void> {
	await act(async () => {
		const trigger = document.querySelector<HTMLButtonElement>(".sh-header-nav .sh-btn-icon");
		trigger?.click();
		await Bun.sleep(20);
	});
	await act(async () => {
		document.querySelector<HTMLButtonElement>(`[data-panel-menu-id="${panelId}"]`)?.click();
		await Bun.sleep(30);
	});
}

describe("AdaptiveModalSheet primitive", () => {
	it("mounts in a portal with title, grabber, close button, and dismisses via close, backdrop, and Escape", async () => {
		const onClose = vi.fn();
		const host = document.createElement("div");
		document.body.appendChild(host);
		root = createRoot(host);
		await act(async () => {
			root?.render(
				<AdaptiveModalSheet open onClose={onClose} title="Agents" subtitle="2 active" sheetKind="agents">
					<div data-sheet-content="">Sheet content</div>
				</AdaptiveModalSheet>,
			);
			await Bun.sleep(10);
		});

		const dialog = document.querySelector('[data-adaptive-sheet="agents"]');
		expect(dialog !== null).toBe(true);
		expect(dialog?.getAttribute("role")).toBe("dialog");
		expect(dialog?.textContent).toContain("Agents");
		expect(dialog?.textContent).toContain("2 active");
		expect(dialog?.querySelector(".ams-grabber") !== null).toBe(true);

		await act(async () => {
			dialog?.querySelector<HTMLButtonElement>("[data-adaptive-sheet-close]")?.click();
		});
		expect(onClose).toHaveBeenCalledTimes(1);

		await act(async () => {
			document.querySelector<HTMLElement>("[data-adaptive-sheet-backdrop]")?.click();
		});
		expect(onClose).toHaveBeenCalledTimes(2);

		await act(async () => {
			document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
		});
		expect(onClose).toHaveBeenCalledTimes(3);
	});
});

describe("WorkspacePanel tab filtering", () => {
	it("respects initialTab and tabs subset, and hides the tab bar for single-tab embeds", async () => {
		const peer = new PeerClient(LINK, "tester");
		vi.spyOn(peer, "rpc").mockResolvedValue({ entries: [], terminals: [], notes: [], servers: [] });
		const host = document.createElement("div");
		document.body.appendChild(host);
		root = createRoot(host);

		await act(async () => {
			root?.render(
				<WorkspacePanel
					client={peer}
					cwd="/work"
					readOnly={false}
					initialTab="notes"
					tabs={["terminal", "notes", "mcp"]}
				/>,
			);
			await Bun.sleep(10);
		});
		const tabs = [...document.querySelectorAll<HTMLButtonElement>(".sh-wspanel-tab")];
		expect(tabs.length).toBe(3);
		expect(tabs[1]?.getAttribute("aria-selected")).toBe("true");

		await act(async () => {
			root?.render(
				<WorkspacePanel client={peer} cwd="/work" readOnly={false} initialTab="files" tabs={["files"]} />,
			);
			await Bun.sleep(10);
		});
		expect(document.querySelector(".sh-wspanel-tabs") === null).toBe(true);
		peer.close();
	});
});

describe("Mobile right-split inspector & auto-collapsing sidebar (>= 720px)", () => {
	it("auto-collapses left sidebar when opening Files inspector, switches to Changes, and restores sidebar gracefully", async () => {
		await renderApp({ mobile: true, width: 940, height: 820 });

		expect(document.querySelector("[data-mobile-split-sidebar]")?.getAttribute("data-open")).toBe("true");
		expect(document.querySelector("[data-mobile-inspector]") === null).toBe(true);

		// Open Files inspector via header menu -> auto-collapses left sidebar and shows Chat | Files side-by-side.
		await openPanelFromHeader("files");
		expect(document.querySelector('[data-mobile-inspector="split"]') !== null).toBe(true);
		expect(document.querySelector("[data-mobile-inspector]")?.getAttribute("data-inspector-tab")).toBe("files");
		expect(document.querySelector("[data-mobile-split-sidebar]")?.getAttribute("data-open")).toBe("false");
		expect(document.querySelector(".sh-app")?.getAttribute("data-inspector-open")).toBe("true");
		// Chat transcript and composer remain live beside the inspector.
		expect(document.querySelector(".sh-transcript") !== null).toBe(true);
		expect(document.querySelector(".sh-composer") !== null).toBe(true);
		expect(document.querySelector("[data-inspector-split-divider]") !== null).toBe(true);

		await act(async () => {
			document.querySelector<HTMLButtonElement>('[data-inspector-switch="terminal"]')?.click();
			await Bun.sleep(20);
		});
		expect(document.querySelector("[data-mobile-inspector]")?.getAttribute("data-inspector-tab")).toBe("terminal");
		expect(document.querySelector(".sh-transcript") !== null).toBe(true);

		await act(async () => {
			document.querySelector<HTMLButtonElement>('[data-inspector-switch="preview"]')?.click();
			await Bun.sleep(20);
		});
		expect(document.querySelector("[data-mobile-inspector]")?.getAttribute("data-inspector-tab")).toBe("preview");

		await act(async () => {
			document.querySelector<HTMLButtonElement>('[data-inspector-switch="files"]')?.click();
			await Bun.sleep(20);
		});

		// Switch tab to Changes inside inspector top bar.
		await act(async () => {
			document.querySelector<HTMLButtonElement>('[data-inspector-switch="changes"]')?.click();
			await Bun.sleep(20);
		});
		expect(document.querySelector("[data-mobile-inspector]")?.getAttribute("data-inspector-tab")).toBe("changes");

		// Restoring the left sidebar closes the right inspector cleanly so 3 panes never crowd the viewport.
		await act(async () => {
			document.querySelector<HTMLButtonElement>("[data-inspector-sidebar-toggle]")?.click();
			await Bun.sleep(20);
		});
		expect(document.querySelector("[data-mobile-split-sidebar]")?.getAttribute("data-open")).toBe("true");
		expect(document.querySelector("[data-mobile-inspector]") === null).toBe(true);

		// Re-open via window event `musepi:open-inspector` and close with the `<` back button.
		await act(async () => {
			window.dispatchEvent(new CustomEvent("musepi:open-inspector", { detail: { tab: "changes" } }));
			await Bun.sleep(20);
		});
		expect(document.querySelector('[data-mobile-inspector="split"]') !== null).toBe(true);
		expect(document.querySelector("[data-mobile-split-sidebar]")?.getAttribute("data-open")).toBe("false");

		await act(async () => {
			document.querySelector<HTMLButtonElement>("[data-inspector-close]")?.click();
			await Bun.sleep(20);
		});
		expect(document.querySelector("[data-mobile-inspector]") === null).toBe(true);
	});

	it("mounts transient mobile utility panels (agents, utilities) in AdaptiveModalSheet without hiding chat", async () => {
		await renderApp({ mobile: true, width: 940, height: 820 });

		await openPanelFromHeader("agents");
		const agentsSheet = document.querySelector('[data-adaptive-sheet="agents"]');
		expect(agentsSheet !== null).toBe(true);
		expect(agentsSheet?.textContent).toContain(t("shell.panelAgents"));
		expect(document.querySelector(".sh-composer") !== null).toBe(true);

		await act(async () => {
			agentsSheet?.querySelector<HTMLButtonElement>("[data-adaptive-sheet-close]")?.click();
			await Bun.sleep(240);
		});
		expect(document.querySelector('[data-adaptive-sheet="agents"]') === null).toBe(true);

		// Utilities modal sheet exposes Terminal / Notes / MCP tabs.
		await openPanelFromHeader("utilities");
		const utilSheet = document.querySelector('[data-adaptive-sheet="utilities"]');
		expect(utilSheet !== null).toBe(true);
		const utilTabs = [...(utilSheet?.querySelectorAll<HTMLButtonElement>(".sh-wspanel-tab") ?? [])];
		expect(utilTabs.length).toBe(3);
	});
});

describe("Portrait phone inspector slide-over & modal sheets (< 720px)", () => {
	it("opens Files inspector as a full-screen slide-over sheet on portrait phone and dismisses cleanly", async () => {
		await renderApp({ mobile: true, width: 390, height: 844 });

		await openPanelFromHeader("files");
		expect(document.querySelector('[data-mobile-inspector="sheet"]') !== null).toBe(true);

		await act(async () => {
			document.querySelector<HTMLButtonElement>("[data-inspector-close]")?.click();
			await Bun.sleep(20);
		});
		expect(document.querySelector("[data-mobile-inspector]") === null).toBe(true);
		expect(document.querySelector("[data-inspector-split-divider]") === null).toBe(true);
	});

	it("opens transient utility panels (board) in AdaptiveModalSheet on portrait phone while preserving chat", async () => {
		await renderApp({ mobile: true, width: 390, height: 844 });

		await openPanelFromHeader("board");
		expect(document.querySelector('[data-adaptive-sheet="board"]') !== null).toBe(true);
		expect(document.querySelector(".sh-composer") !== null).toBe(true);

		await act(async () => {
			document.querySelector<HTMLElement>("[data-adaptive-sheet-backdrop]")?.click();
			await Bun.sleep(240);
		});
		expect(document.querySelector('[data-adaptive-sheet="board"]') === null).toBe(true);
	});
});

describe("HarmonyOS rail foldable inspector split", () => {
	it("keeps Chat beside Files on a wide HarmonyOS rail window and collapses the web session sidebar", async () => {
		document.documentElement.dataset.harmonyChrome = "rail";
		Object.defineProperty(window, "screen", {
			configurable: true,
			value: { width: 940, height: 820 },
		});
		await renderApp({ mobile: true, width: 940, height: 820 });

		expect(document.querySelector("[data-mobile-split-sidebar]") === null).toBe(true);

		await act(async () => {
			window.dispatchEvent(new CustomEvent("musepi:open-inspector", { detail: { tab: "files" } }));
			await Bun.sleep(20);
		});
		expect(document.querySelector('[data-mobile-inspector="split"]') !== null).toBe(true);
		expect(document.querySelector("[data-inspector-split-divider]") !== null).toBe(true);
		expect(document.querySelector(".sh-app")?.classList.contains("sh-app--inspector-split")).toBe(true);
		expect(document.querySelector(".sh-transcript") !== null).toBe(true);
		expect(document.querySelector(".sh-composer") !== null).toBe(true);
		expect(document.querySelector(".sh-rail") === null).toBe(true);

		await act(async () => {
			window.dispatchEvent(new CustomEvent("musepi:open-inspector", { detail: { tab: "terminal" } }));
			await Bun.sleep(20);
		});
		expect(document.querySelector("[data-mobile-inspector]")?.getAttribute("data-inspector-tab")).toBe("terminal");
		expect(document.querySelector(".sh-transcript") !== null).toBe(true);
	});
});
