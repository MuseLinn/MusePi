import { afterAll, afterEach, describe, expect, it, vi } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { WorkspaceSessionInfo } from "@musepi/pi-wire";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { SessionClient } from "../src/lib/client";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const { MobileSplitSidebar } = await import("../src/components/shell/MobileSplitSidebar");
const { MobileCapabilitiesPanel } = await import("../src/components/shell/MobileCapabilitiesPanel");
const { consumePendingShortcut } = await import("../src/lib/capacitor");
const { setLocale } = await import("../src/i18n/index.js");

const SESSIONS: WorkspaceSessionInfo[] = [
	{
		id: "s-working",
		title: "Active Build",
		cwd: "/repo/MusePi",
		messageCount: 3,
		working: true,
		paused: false,
		live: true,
		updatedAt: Date.now() - 10_000,
	},
	{
		id: "s-unread",
		title: "Unread Review",
		cwd: "/repo/MusePi",
		messageCount: 5,
		working: false,
		paused: false,
		live: true,
		updatedAt: Date.now() - 20_000,
	},
	{
		id: "s-failed",
		title: "Failed Task",
		cwd: "/repo/MusePi",
		messageCount: 2,
		working: false,
		paused: false,
		live: true,
		updatedAt: Date.now() - 30_000,
	},
];

let root: Root | null = null;

afterEach(async () => {
	if (root) await act(async () => root?.unmount());
	root = null;
	document.body.innerHTML = "";
	localStorage.clear();
	setLocale("en-US");
	vi.restoreAllMocks();
});

afterAll(() => {
	void GlobalRegistrator.unregister();
});

describe("Android tablet split sidebar read/unread parity", () => {
	it("loads sessionStatus.list, filters unread/failed, marks read on select, and marks all read", async () => {
		setLocale("en-US");
		const rpcCalls: Array<{ method: string; params: unknown }> = [];
		const mockClient = {
			rpc: vi.fn(async (method: string, params?: unknown) => {
				rpcCalls.push({ method, params });
				if (method === "sessionStatus.list") {
					return {
						states: [
							{ sessionId: "s-unread", unread: true, failed: false },
							{ sessionId: "s-failed", unread: true, failed: true },
						],
					};
				}
				return { ok: true };
			}),
		} as unknown as SessionClient;

		const selected: string[] = [];
		const host = document.createElement("div");
		document.body.appendChild(host);
		root = createRoot(host);

		await act(async () => {
			root?.render(
				<MobileSplitSidebar
					open
					sessions={SESSIONS}
					focusedSessionId={null}
					hostPillLabel="Workstation"
					hostRowName="Workstation"
					client={mockClient}
					onOpenDevices={() => {}}
					onOpenSettings={() => {}}
					onSelectSession={id => selected.push(id)}
					onNewSession={() => {}}
					onRefresh={() => {}}
				/>,
			);
			await Bun.sleep(20);
		});

		expect(rpcCalls.some(c => c.method === "sessionStatus.list")).toBe(true);
		expect(document.querySelector('[data-split-unread-dot="unread"]')).not.toBeNull();
		expect(document.querySelector('[data-split-unread-dot="failed"]')).not.toBeNull();

		// Open filter strip and filter by Unread.
		await act(async () => {
			document.querySelector<HTMLButtonElement>("[data-split-filter-toggle]")?.click();
			await Bun.sleep(10);
		});
		const unreadChip = document.querySelector<HTMLButtonElement>('[data-split-filter="unread"]');
		const failedChip = document.querySelector<HTMLButtonElement>('[data-split-filter="failed"]');
		const markAllBtn = document.querySelector<HTMLButtonElement>("[data-split-mark-all-read]");
		expect(unreadChip).not.toBeNull();
		expect(failedChip).not.toBeNull();
		expect(markAllBtn).not.toBeNull();

		await act(async () => {
			unreadChip?.click();
			await Bun.sleep(10);
		});
		expect(document.querySelector('[data-split-session-id="s-working"]')).toBeNull();
		expect(document.querySelector('[data-split-session-id="s-unread"]')).not.toBeNull();
		expect(document.querySelector('[data-split-session-id="s-failed"]')).not.toBeNull();

		// Selecting an unread session marks it read on the daemon.
		await act(async () => {
			document.querySelector<HTMLButtonElement>('[data-split-session-id="s-unread"]')?.click();
			await Bun.sleep(10);
		});
		expect(selected).toEqual(["s-unread"]);
		expect(
			rpcCalls.some(
				c =>
					c.method === "sessionStatus.mark" &&
					(c.params as { sessionId?: string; read?: boolean })?.sessionId === "s-unread" &&
					(c.params as { read?: boolean })?.read === true,
			),
		).toBe(true);

		// Mark all read sends sessionStatus.markAll and clears remaining unread dots.
		await act(async () => {
			document.querySelector<HTMLButtonElement>("[data-split-mark-all-read]")?.click();
			await Bun.sleep(10);
		});
		expect(rpcCalls.some(c => c.method === "sessionStatus.markAll")).toBe(true);
		expect(document.querySelector("[data-split-unread-dot]")).toBeNull();
	});

	it("toggles read/unread from context menu using daemon sessionStatus.mark contract", async () => {
		setLocale("en-US");
		const rpcCalls: Array<{ method: string; params: unknown }> = [];
		const mockClient = {
			rpc: vi.fn(async (method: string, params?: unknown) => {
				rpcCalls.push({ method, params });
				if (method === "sessionStatus.list") return { states: [] };
				return { ok: true };
			}),
		} as unknown as SessionClient;

		const host = document.createElement("div");
		document.body.appendChild(host);
		root = createRoot(host);

		await act(async () => {
			root?.render(
				<MobileSplitSidebar
					open
					sessions={[SESSIONS[1]!]}
					focusedSessionId={null}
					hostPillLabel="Workstation"
					hostRowName="Workstation"
					client={mockClient}
					onOpenDevices={() => {}}
					onOpenSettings={() => {}}
					onSelectSession={() => {}}
					onNewSession={() => {}}
					onRefresh={() => {}}
				/>,
			);
			await Bun.sleep(20);
		});

		const row = document.querySelector<HTMLButtonElement>('[data-split-session-id="s-unread"]');
		await act(async () => {
			row?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
			await Bun.sleep(10);
		});
		const toggleBtn = document.querySelector<HTMLButtonElement>('[data-context-action="read"]');
		expect(toggleBtn).not.toBeNull();
		await act(async () => {
			toggleBtn?.click();
			await Bun.sleep(10);
		});
		expect(
			rpcCalls.some(
				c =>
					c.method === "sessionStatus.mark" &&
					(c.params as { sessionId?: string; unread?: boolean })?.sessionId === "s-unread" &&
					(c.params as { unread?: boolean })?.unread === true,
			),
		).toBe(true);
	});
});

describe("Android MobileCapabilitiesPanel write RPC error surfacing", () => {
	it("surfaces error text instead of throwing unhandled rejection when presets.setDefault fails", async () => {
		setLocale("en-US");
		const mockClient = {
			rpc: vi.fn(async (method: string) => {
				if (method === "presets.list") {
					return { modes: [{ id: "coding", label: "Coding", description: "Code mode" }] };
				}
				if (method === "presets.getDefault") return { id: "" };
				if (method === "memory.entries") return { entries: [] };
				if (method === "presets.setDefault") throw new Error("preset write denied");
				return {};
			}),
		} as unknown as SessionClient;

		const host = document.createElement("div");
		document.body.appendChild(host);
		root = createRoot(host);

		await act(async () => {
			root?.render(<MobileCapabilitiesPanel mode="presets" client={mockClient} />);
			await Bun.sleep(20);
		});

		const presetBtn = Array.from(document.querySelectorAll("button")).find(b => b.textContent?.includes("Coding"));
		expect(presetBtn).not.toBeUndefined();

		await act(async () => {
			presetBtn?.click();
			await Bun.sleep(20);
		});
		expect(document.body.textContent).toContain("preset write denied");
	});
});

describe("Android launcher shortcuts & deep-link contract", () => {
	it("registers dynamic shortcuts in MainActivity.java for musepi://shortcut?action=… declared in AndroidManifest.xml", () => {
		const repoRoot = resolve(import.meta.dir, "../../..");
		const mainActivity = readFileSync(
			resolve(repoRoot, "apps/mobile/android/app/src/main/java/com/musepi/mobile/MainActivity.java"),
			"utf8",
		);
		const manifestXml = readFileSync(
			resolve(repoRoot, "apps/mobile/android/app/src/main/AndroidManifest.xml"),
			"utf8",
		);
		expect(mainActivity).toContain("musepi://shortcut?action=new-session");
		expect(mainActivity).toContain("musepi://shortcut?action=scan-connect");
		expect(manifestXml).toContain('android:host="shortcut"');
		expect(manifestXml).toContain('android:host="new"');
		expect(manifestXml).toContain('android:host="sessions"');
		expect(consumePendingShortcut(["nonexistent"])).toBeNull();
	});
});
