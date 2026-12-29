import { afterAll, afterEach, describe, expect, it, vi } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { COLLAB_PROTO, CollabSocket, formatCollabLink } from "@musepi/collab-proto";
import type { AgentSnapshot, SessionEntry, SessionHeader, SessionState, WorkspaceSessionInfo } from "@musepi/pi-wire";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { PeerClient } from "../src/lib/client";
import { rememberHost } from "../src/lib/hosts";
import { setFieldValue } from "./input-driver";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
const { App } = await import("../src/app");
const { DevicesSheet } = await import("../src/components/shell/DevicesSheet");
const { projectBasename } = await import("../src/components/shell/MobileSplitSidebar");
const { WelcomeHint } = await import("../src/components/shell/WelcomeHint");
const { setLocale, t } = await import("../src/i18n/index.js");

const LINK_A = formatCollabLink(
	"wss://relay.example.com",
	"roomaaaabbbb1234",
	new Uint8Array(32).fill(1),
	new Uint8Array(16).fill(2),
);
const LINK_B = formatCollabLink(
	"wss://studio.example.com",
	"roomccccdddd5678",
	new Uint8Array(32).fill(3),
	new Uint8Array(16).fill(4),
);

const SESSIONS: WorkspaceSessionInfo[] = [
	{
		id: "session-working",
		title: "Blender MCP Server Fix",
		cwd: "/Users/dev/Projects/MusePi",
		messageCount: 4,
		working: true,
		paused: false,
		live: true,
		updatedAt: Date.now() - 5 * 60_000,
	},
	{
		id: "session-idle",
		title: "Git Worktree And UI Refactoring",
		cwd: "/Users/dev/Projects/ms-thesis-2027",
		messageCount: 12,
		working: false,
		paused: false,
		live: true,
		updatedAt: Date.now() - 2 * 60 * 60_000,
	},
];

const HEADER: SessionHeader = {
	type: "session",
	id: SESSIONS[0]!.id,
	timestamp: "2026-12-25T00:00:00Z",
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
	sessions = SESSIONS,
	harmonyChrome,
}: {
	mobile: boolean;
	width: number;
	height: number;
	sessions?: WorkspaceSessionInfo[];
	harmonyChrome?: "rail";
}): Promise<void> {
	setLocale("en-US");
	window.Capacitor = { isNativePlatform: () => mobile };
	if (harmonyChrome) {
		document.documentElement.dataset.harmonyChrome = harmonyChrome;
	}
	Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: width });
	Object.defineProperty(window, "innerHeight", { configurable: true, writable: true, value: height });
	window.location.hash = LINK_A;
	vi.spyOn(CollabSocket.prototype, "send").mockImplementation(() => {});
	vi.spyOn(PeerClient.prototype, "connect").mockImplementation(function (this: PeerClient) {
		client = this;
		this.applyFrameForTest({ t: "workspace", sessions });
	});
	const host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	await act(async () => {
		root?.render(<App />);
		await Bun.sleep(10);
	});
	if (!client) throw new Error("connection did not start");
}

describe("mobile split-pane layout (>= 720px)", () => {
	it("activates master-detail split layout on wide mobile / tablet and groups sessions by status", async () => {
		await rememberHost(LINK_A, "Pad", "universe-deep-zenith");
		await renderApp({ mobile: true, width: 940, height: 820 });

		const sidebar = document.querySelector("[data-mobile-split-sidebar]");
		const detail = document.querySelector("[data-mobile-split-detail]");
		expect(sidebar !== null).toBe(true);
		expect(detail !== null).toBe(true);
		expect(sidebar?.getAttribute("data-open")).toBe("true");

		// Groups by Working vs Idle with host · project subtitle.
		const workingGroup = document.querySelector('[data-split-group="working"]');
		const idleGroup = document.querySelector('[data-split-group="idle"]');
		expect(workingGroup !== null).toBe(true);
		expect(idleGroup !== null).toBe(true);
		expect(workingGroup?.textContent).toContain("Blender MCP Server Fix");
		expect(workingGroup?.textContent).toContain("universe-deep-zenith · MusePi");
		expect(idleGroup?.textContent).toContain("Git Worktree And UI Refactoring");
		expect(idleGroup?.textContent).toContain("universe-deep-zenith · ms-thesis-2027");

		// Initial unfocused state renders quiet empty prompt without composer.
		const emptyPane = document.querySelector("[data-split-empty-pane]");
		expect(emptyPane !== null).toBe(true);
		expect(emptyPane?.textContent).toContain(t("shell.splitEmptyPrompt"));
		expect(document.querySelector(".sh-composer") === null).toBe(true);
	});

	it("transitions between quiet empty state, immersive welcome draft, and active session", async () => {
		await rememberHost(LINK_A, "Pad", "universe-deep-zenith");
		await renderApp({ mobile: true, width: 1024, height: 768 });

		// Clicking "+ Ask anything, or start a run" enters welcome draft mode with composer.
		await act(async () => {
			document.querySelector<HTMLButtonElement>("[data-split-new-run]")?.click();
			await Bun.sleep(10);
		});
		expect(document.querySelector("[data-split-empty-pane]") === null).toBe(true);
		expect(document.querySelector(".sh-welcome-hint") !== null).toBe(true);
		expect(document.querySelector(".sh-welcome-mark") !== null).toBe(true);
		expect(document.querySelector(".sh-composer") !== null).toBe(true);

		// Selecting a session focuses it and reveals the chat header + transcript.
		await act(async () => {
			document.querySelector<HTMLButtonElement>('[data-split-session-id="session-working"]')?.click();
			await Bun.sleep(10);
		});
		expect(client?.focusedSessionId).toBe("session-working");
		expect(document.querySelector('[data-split-session-id="session-working"]')?.getAttribute("aria-current")).toBe(
			"true",
		);

		await act(async () => {
			client?.applyFrameForTest({
				t: "welcome",
				proto: COLLAB_PROTO,
				header: HEADER,
				state: STATE,
				agents: [] as AgentSnapshot[],
				entryCount: 1,
			});
			const entry: SessionEntry = {
				type: "message",
				id: "msg-1",
				parentId: null,
				timestamp: "2026-12-25T00:00:01Z",
				message: { role: "user", content: "Inspect memory usage", timestamp: 1 },
			};
			client?.applyFrameForTest({ t: "snapshot-chunk", entries: [entry], final: true });
			await Bun.sleep(20);
		});
		expect(document.querySelector(".sh-header") !== null).toBe(true);
		expect(document.body.textContent).toContain("Inspect memory usage");

		// Collapsing and expanding the sidebar via the header toggle button.
		const toggle = document.querySelector<HTMLButtonElement>("[data-split-sidebar-toggle]");
		expect(toggle !== null).toBe(true);
		expect(toggle?.getAttribute("aria-expanded")).toBe("true");
		await act(async () => {
			toggle?.click();
			await Bun.sleep(10);
		});
		expect(document.querySelector("[data-mobile-split-sidebar]")?.getAttribute("data-open")).toBe("false");
		expect(toggle?.getAttribute("aria-expanded")).toBe("false");

		await act(async () => {
			toggle?.click();
			await Bun.sleep(10);
		});
		expect(document.querySelector("[data-mobile-split-sidebar]")?.getAttribute("data-open")).toBe("true");
	});

	it("filters sessions with inline search and status filter pills", async () => {
		await renderApp({ mobile: true, width: 900, height: 800 });

		// Status filter: Working only hides Idle group.
		await act(async () => {
			document.querySelector<HTMLButtonElement>("[data-split-filter-toggle]")?.click();
			await Bun.sleep(10);
		});
		await act(async () => {
			document.querySelector<HTMLButtonElement>('[data-split-filter="working"]')?.click();
			await Bun.sleep(10);
		});
		expect(document.querySelector('[data-split-group="working"]') !== null).toBe(true);
		expect(document.querySelector('[data-split-group="idle"]') === null).toBe(true);

		// Reset to All, then filter via inline quick search.
		await act(async () => {
			document.querySelector<HTMLButtonElement>('[data-split-filter="all"]')?.click();
			document.querySelector<HTMLButtonElement>("[data-split-search-toggle]")?.click();
			await Bun.sleep(10);
		});
		const input = document.querySelector<HTMLInputElement>("[data-split-search-bar] input");
		expect(input !== null).toBe(true);
		await act(async () => {
			if (input) setFieldValue(input, "Refactoring");
			await Bun.sleep(10);
		});
		expect(document.querySelector('[data-split-session-id="session-idle"]') !== null).toBe(true);
		expect(document.querySelector('[data-split-session-id="session-working"]') === null).toBe(true);
	});

	it("does not activate split-pane on portrait phones or when HarmonyOS native rail owns navigation", async () => {
		await renderApp({ mobile: true, width: 390, height: 844 });
		expect(document.querySelector("[data-mobile-split-sidebar]") === null).toBe(true);
		expect(document.querySelector(".sh-welcome-hint") !== null).toBe(true);
		expect(document.querySelector("[data-welcome-host-pill]") !== null).toBe(true);

		if (root) await act(async () => root?.unmount());
		root = null;
		client?.close();
		client = null;
		document.body.innerHTML = "";

		await renderApp({ mobile: true, width: 940, height: 820, harmonyChrome: "rail" });
		expect(document.querySelector("[data-mobile-split-sidebar]") === null).toBe(true);
	});
});

describe("DevicesSheet", () => {
	it("opens from the split sidebar host pill, filters saved hosts, and routes connect action", async () => {
		await rememberHost(LINK_A, "Pad", "universe-deep-zenith");
		await rememberHost(LINK_B, "Pad", "lab-workstation");
		await renderApp({ mobile: true, width: 940, height: 820 });

		await act(async () => {
			document.querySelector<HTMLButtonElement>("[data-split-host-pill]")?.click();
			await Bun.sleep(20);
		});
		const sheet = document.querySelector("[data-devices-sheet]");
		expect(sheet !== null).toBe(true);
		expect(sheet?.textContent).toContain(t("shell.devices"));
		expect(sheet?.textContent).toContain(t("shell.allDevices"));
		expect(sheet?.textContent).toContain("universe-deep-zenith");
		expect(sheet?.textContent).toContain("lab-workstation");

		// Search narrows the displayed devices.
		const searchInput = sheet?.querySelector<HTMLInputElement>(".ds-search-input") ?? null;
		expect(searchInput !== null).toBe(true);
		await act(async () => {
			if (searchInput) setFieldValue(searchInput, "lab-work");
			await Bun.sleep(10);
		});
		expect(sheet?.textContent).toContain("lab-workstation");
		expect(sheet?.textContent).not.toContain("universe-deep-zenith");

		// "+ Connect a Computer…" closes sheet and navigates to the connect flow.
		await act(async () => {
			sheet?.querySelector<HTMLButtonElement>("[data-device-connect]")?.click();
			await Bun.sleep(250);
		});
		expect(document.querySelector("[data-devices-sheet]") === null).toBe(true);
		expect(document.querySelector(".sh-connect") !== null).toBe(true);
	});

	it("opens from portrait WelcomeHint host pill and calls onSwitchTo when picking another saved host", async () => {
		await rememberHost(LINK_A, "Phone", "primary-box");
		await rememberHost(LINK_B, "Phone", "secondary-box");
		const onSwitchTo = vi.fn();
		const onConnectNew = vi.fn();
		const onClose = vi.fn();

		const host = document.createElement("div");
		document.body.appendChild(host);
		root = createRoot(host);
		await act(async () => {
			root?.render(
				<DevicesSheet
					open
					onClose={onClose}
					currentLink={LINK_A}
					phase="live"
					onSwitchTo={onSwitchTo}
					onConnectNew={onConnectNew}
				/>,
			);
			await Bun.sleep(20);
		});

		const rows = [...document.querySelectorAll<HTMLButtonElement>("[data-device-row]")];
		const secondary = rows.find(row => row.textContent?.includes("secondary-box"));
		expect(secondary !== undefined).toBe(true);
		await act(async () => {
			secondary?.click();
			await Bun.sleep(10);
		});
		expect(onSwitchTo).toHaveBeenCalledTimes(1);
		expect(onSwitchTo).toHaveBeenCalledWith(LINK_B, "Phone");
		expect(onClose).toHaveBeenCalledTimes(1);
	});
});

describe("WelcomeHint & helpers", () => {
	it("renders atmospheric hero with optional context pills and supports zero-arg mount", async () => {
		setLocale("zh-CN");
		const onOpenDevices = vi.fn();
		const host = document.createElement("div");
		document.body.appendChild(host);
		root = createRoot(host);
		await act(async () => {
			root?.render(
				<WelcomeHint hostLabel="universe-deep-zenith" projectLabel="MusePi" onOpenDevices={onOpenDevices} />,
			);
			await Bun.sleep(10);
		});

		expect(document.querySelector(".sh-welcome-hint") !== null).toBe(true);
		expect(document.querySelector(".sh-welcome-glow") !== null).toBe(true);
		expect(document.querySelector(".sh-welcome-mark") !== null).toBe(true);
		expect(document.body.textContent).toContain("接下来想一起推进什么？");
		expect(document.querySelector("[data-welcome-project-pill]")?.textContent).toContain("MusePi");

		await act(async () => {
			document.querySelector<HTMLButtonElement>("[data-welcome-host-pill]")?.click();
		});
		expect(onOpenDevices).toHaveBeenCalledTimes(1);

		// Zero-arg compatibility
		await act(async () => {
			root?.render(<WelcomeHint />);
		});
		expect(document.querySelector("[data-welcome-host-pill]") === null).toBe(true);
	});

	it("extracts project basenames from POSIX and Windows paths", () => {
		expect(projectBasename("/Users/dev/Projects/MusePi/")).toBe("MusePi");
		expect(projectBasename("D:\\Projects\\Agents\\MusePi")).toBe("MusePi");
		expect(projectBasename(undefined)).toBe("");
	});

	it("keeps landscape phones in overlay mode and keeps tablets split when the soft keyboard shrinks height", async () => {
		const { isMobileSplitActive } = await import("../src/components/shell/MobileSplitSidebar");
		const origScreen = window.screen;
		try {
			// Landscape phone: innerWidth 900 >= 840, but short screen edge 412 < 600.
			Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 900 });
			Object.defineProperty(window, "innerHeight", { configurable: true, writable: true, value: 412 });
			Object.defineProperty(window, "screen", {
				configurable: true,
				value: { width: 900, height: 412 },
			});
			expect(isMobileSplitActive(true, false)).toBe(false);

			// Tablet with keyboard open: innerHeight shrinks to 420, but physical short edge is 820 >= 600.
			Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1180 });
			Object.defineProperty(window, "innerHeight", { configurable: true, writable: true, value: 420 });
			Object.defineProperty(window, "screen", {
				configurable: true,
				value: { width: 1180, height: 820 },
			});
			expect(isMobileSplitActive(true, false)).toBe(true);
		} finally {
			Object.defineProperty(window, "screen", { configurable: true, value: origScreen });
		}
	});
});
