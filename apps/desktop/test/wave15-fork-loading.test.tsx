import "./happy-dom-shim";
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import type { RpcClient } from "@musepi/client-core";
import { setLocale, t } from "@musepi/client-core";
import { dismissActionToastSource, getToasts } from "@musepi/client-core/src/lib/action-toast";
import { GuiSessionStore } from "@musepi/client-core/src/lib/session-store";
import { ChatView } from "@musepi/client-ui-conversation/src/client/ChatView";
import { ContextMenu } from "@musepi/client-ui-conversation/src/client/ContextMenu";
import { SideSessionView } from "@musepi/client-ui-conversation/src/client/SideSessionView";
import type { SessionListNode } from "@musepi/client-ui-sidebar/src/client/SessionList";
import { SessionSidebar } from "@musepi/client-ui-sidebar/src/client/SessionSidebar";
import type { SessionEntry } from "@musepi/pi-wire";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SESSION_SNAPSHOT_CACHE_MAX, SessionSnapshotLruCache } from "../src/app";

setLocale("zh-CN");

const roots = new Set<Root>();
const stores = new Set<GuiSessionStore>();

afterEach(async () => {
	for (const root of roots) {
		await act(async () => root.unmount());
	}
	for (const store of stores) store.dispose();
	roots.clear();
	stores.clear();
	dismissActionToastSource("session:fork:s1");
	dismissActionToastSource("session:fork:s-multi");
	document.body.innerHTML = "";
});

afterAll(() => {
	setLocale("en-US");
});

function makeNode(id: string, label = "Wave 15 task"): SessionListNode {
	const now = new Date().toISOString();
	return {
		entry: {
			type: "session",
			id,
			parentId: null,
			timestamp: now,
			updatedAt: now,
			label,
		},
		children: [],
	};
}

function makeEntries(text: string): SessionEntry[] {
	return [
		{
			type: "message",
			id: "u1",
			parentId: null,
			timestamp: "2026-01-01T00:00:00.000Z",
			message: { role: "user", timestamp: 1, content: "hello" },
		},
		{
			type: "message",
			id: "a1",
			parentId: "u1",
			timestamp: "2026-01-01T00:00:01.000Z",
			message: { role: "assistant", timestamp: 2, content: [{ type: "text", text }] },
		},
	] as unknown as SessionEntry[];
}

function makeRpc(overrides?: (method: string, params?: Record<string, unknown>) => unknown): RpcClient {
	return {
		request: async (method: string, params?: Record<string, unknown>) => {
			if (overrides) {
				const out = overrides(method, params);
				if (out !== undefined) return out;
			}
			if (method.startsWith("models.list")) return [];
			if (method === "workspace.list") return { workspaces: [] };
			if (method === "session.directories.list") return { directories: [] };
			if (method === "settings.get") return {};
			return {};
		},
		addEventListener: () => () => {},
	} as unknown as RpcClient;
}

async function flush(ms = 25): Promise<void> {
	await act(async () => {
		await new Promise(resolve => setTimeout(resolve, ms));
	});
}

describe("Wave 15B: SessionSidebar Fork > cascading submenu & multi-folder guard", () => {
	test("renders Fork > submenu with current folder and new Git worktree options and dispatches both", async () => {
		document.body.innerHTML = '<div id="root"></div><div id="app"></div>';
		const app = document.getElementById("app") as HTMLElement;
		const root = createRoot(app);
		roots.add(root);

		const forkCalls: Array<{ id: string; mode: "current" | "worktree" }> = [];
		const rpc = makeRpc(method => {
			if (method === "session.directories.list") {
				return { directories: [{ path: "/repo/single", primary: true }] };
			}
			if (method === "workspace.list") {
				return {
					workspaces: [
						{
							id: "ws-1",
							name: "single",
							root: "/repo/single",
							additionalDirs: [],
							kind: "managed",
							createdAt: 1,
							lastOpenedAt: 1,
						},
					],
				};
			}
			return undefined;
		});

		await act(async () => {
			root.render(
				<SessionSidebar
					nodes={[makeNode("s1", "Single Repo Session")]}
					sessionMeta={new Map([["s1", { cwd: "/repo/single" }]])}
					selectedId={null}
					onSelect={() => {}}
					onNewSession={() => {}}
					onOpenConnect={() => {}}
					onOpenSearch={() => {}}
					collapsed={false}
					onDeleteArchived={async () => true}
					onForkSession={(id, mode) => {
						forkCalls.push({ id, mode });
					}}
					rpc={rpc}
				/>,
			);
		});
		await flush(40);

		const row = Array.from(app.querySelectorAll<HTMLElement>(".gui-session-row")).find(el =>
			el.textContent?.includes("Single Repo Session"),
		);
		expect(row === undefined).toBe(false);

		// Open context menu
		await act(async () => {
			row!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 80, clientY: 120 }));
		});
		await flush(40);

		const forkTrigger = Array.from(document.querySelectorAll<HTMLButtonElement>("[role=menuitem]")).find(btn =>
			btn.textContent?.includes(t("sessions.fork")),
		);
		expect(forkTrigger === undefined).toBe(false);
		expect(forkTrigger!.getAttribute("aria-haspopup")).toBe("menu");

		// Click Fork trigger to open cascading submenu
		await act(async () => {
			forkTrigger!.click();
		});
		await flush(20);

		const submenu = document.querySelector<HTMLElement>(".gui-context-submenu");
		expect(submenu === null).toBe(false);
		const subItems = Array.from(submenu!.querySelectorAll<HTMLButtonElement>("[role=menuitem]"));
		expect(subItems.length).toBe(2);
		expect(subItems[0]!.textContent).toContain("在当前文件夹中 Fork");
		expect(subItems[1]!.textContent).toContain("在新 Git 工作树中 Fork");

		// Click "在当前文件夹中 Fork"
		await act(async () => {
			subItems[0]!.click();
		});
		await flush(20);
		expect(forkCalls).toEqual([{ id: "s1", mode: "current" }]);

		// Re-open and pick "在新 Git 工作树中 Fork"
		await act(async () => {
			row!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 80, clientY: 120 }));
		});
		await flush(40);
		const forkTrigger2 = Array.from(document.querySelectorAll<HTMLButtonElement>("[role=menuitem]")).find(btn =>
			btn.textContent?.includes(t("sessions.fork")),
		);
		await act(async () => {
			forkTrigger2!.click();
		});
		await flush(20);
		const worktreeBtn = Array.from(
			document.querySelectorAll<HTMLButtonElement>(".gui-context-submenu [role=menuitem]"),
		).find(btn => btn.textContent?.includes("在新 Git 工作树中 Fork"));
		expect(worktreeBtn === undefined).toBe(false);
		await act(async () => {
			worktreeBtn!.click();
		});
		await flush(20);
		expect(forkCalls).toEqual([
			{ id: "s1", mode: "current" },
			{ id: "s1", mode: "worktree" },
		]);
	});

	test("refuses new Git worktree fork for multi-folder workspace and shows localized toast", async () => {
		document.body.innerHTML = '<div id="root"></div><div id="app"></div>';
		const app = document.getElementById("app") as HTMLElement;
		const root = createRoot(app);
		roots.add(root);

		const forkCalls: Array<{ id: string; mode: string }> = [];
		const rpc = makeRpc(method => {
			if (method === "session.directories.list") {
				return {
					directories: [
						{ path: "/repo/root-a", primary: true },
						{ path: "/repo/root-b", primary: false },
					],
				};
			}
			if (method === "workspace.list") {
				return {
					workspaces: [
						{
							id: "ws-multi",
							name: "multi",
							root: "/repo/root-a",
							additionalDirs: ["/repo/root-b"],
							kind: "managed",
							createdAt: 1,
							lastOpenedAt: 1,
						},
					],
				};
			}
			return undefined;
		});

		await act(async () => {
			root.render(
				<SessionSidebar
					nodes={[makeNode("s-multi", "Multi Folder Session")]}
					sessionMeta={new Map([["s-multi", { cwd: "/repo/root-a" }]])}
					selectedId={null}
					onSelect={() => {}}
					onNewSession={() => {}}
					onOpenConnect={() => {}}
					onOpenSearch={() => {}}
					collapsed={false}
					onDeleteArchived={async () => true}
					onForkSession={(id, mode) => {
						forkCalls.push({ id, mode });
					}}
					rpc={rpc}
				/>,
			);
		});
		await flush(40);

		const row = Array.from(app.querySelectorAll<HTMLElement>(".gui-session-row")).find(el =>
			el.textContent?.includes("Multi Folder Session"),
		);
		await act(async () => {
			row!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 80, clientY: 120 }));
		});
		await flush(40);

		const forkTrigger = Array.from(document.querySelectorAll<HTMLButtonElement>("[role=menuitem]")).find(btn =>
			btn.textContent?.includes(t("sessions.fork")),
		);
		await act(async () => {
			forkTrigger!.click();
		});
		await flush(20);

		const worktreeBtn = Array.from(
			document.querySelectorAll<HTMLButtonElement>(".gui-context-submenu [role=menuitem]"),
		).find(btn => btn.textContent?.includes("在新 Git 工作树中 Fork"));
		expect(worktreeBtn === undefined).toBe(false);
		await act(async () => {
			worktreeBtn!.click();
		});
		await flush(20);

		// Multi-folder guard blocked the fork call and showed localized error toast.
		expect(forkCalls.length).toBe(0);
		const toast = getToasts().find(item => item.dedupeKey === "session:fork:s-multi");
		expect(toast === undefined).toBe(false);
		expect(toast!.kind).toBe("error");
		expect(toast!.title).toBe("未能 Fork 对话");
		expect(toast!.message).toContain("单文件夹 Git 仓库");
	});

	test("ContextMenu submenu supports ArrowRight/ArrowLeft keyboard navigation and viewport flip", async () => {
		document.body.innerHTML = '<div id="root"></div><div id="app"></div>';
		const app = document.getElementById("app") as HTMLElement;
		const root = createRoot(app);
		roots.add(root);

		await act(async () => {
			root.render(
				<ContextMenu
					open
					x={100}
					y={100}
					onClose={() => {}}
					items={[
						{
							label: "Fork",
							icon: "git-branch",
							submenu: [
								{ label: "Fork in current folder", onSelect: () => {} },
								{ label: "Fork in a new Git worktree", onSelect: () => {} },
							],
						},
					]}
				/>,
			);
		});
		await flush(20);

		const trigger = document.querySelector<HTMLButtonElement>("[data-submenu-index='0']");
		expect(trigger === null).toBe(false);
		trigger!.focus();
		await act(async () => {
			trigger!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
		});
		await flush(20);

		const submenu = document.querySelector<HTMLElement>(".gui-context-submenu");
		expect(submenu === null).toBe(false);

		await act(async () => {
			submenu!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
		});
		await flush(20);
		expect(document.querySelector(".gui-context-submenu") === null).toBe(true);
	});
});

describe("Wave 15B: SessionSnapshotLruCache (max 12 sessions)", () => {
	test("promotes accessed sessions to MRU and evicts least-recently-used beyond capacity", () => {
		expect(SESSION_SNAPSHOT_CACHE_MAX).toBe(12);
		const cache = new SessionSnapshotLruCache<{ id: string }>(3);
		cache.set("s1", { id: "s1" });
		cache.set("s2", { id: "s2" });
		cache.set("s3", { id: "s3" });
		// Touch s1 so s2 becomes the LRU candidate
		expect(cache.get("s1")?.id).toBe("s1");
		cache.set("s4", { id: "s4" });

		expect(cache.size).toBe(3);
		expect(cache.has("s2")).toBe(false);
		expect(cache.has("s1")).toBe(true);
		expect(cache.has("s3")).toBe(true);
		expect(cache.has("s4")).toBe(true);

		cache.delete("s3");
		expect(cache.size).toBe(2);
		cache.clear();
		expect(cache.size).toBe(0);
	});
});

describe("Wave 15B: Two-stage session loading transition (hairline + inline skeleton)", () => {
	test("ChatView shows zero frosted curtain, hairline-only during 0-200ms, and conversation skeleton after 200ms", async () => {
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		roots.add(root);

		const rpc = makeRpc();
		const store = new GuiSessionStore("s1", { entries: makeEntries("Loaded reply"), cursor: 0 }, "/repo/single");
		stores.add(store);

		const renderStage = async (stage: "idle" | "hairline" | "skeleton") => {
			await act(async () => {
				root.render(
					<ChatView
						store={store}
						rpc={rpc}
						onSend={() => {}}
						onStop={() => {}}
						onDecideApproval={() => {}}
						busy={false}
						project="/repo/single"
						onProject={() => {}}
						onSubmitNewSession={() => {}}
						rightPanelOpen={false}
						terminalOpen={false}
						focusMode={false}
						onToggleFocus={() => {}}
						sessionLoadingStage={stage}
					/>,
				);
			});
			await flush(20);
		};

		// Stage 1: idle — content visible with cross-fade class, no loading chrome
		await renderStage("idle");
		expect(host.querySelector(".gui-session-loading") === null).toBe(true);
		expect(host.querySelector(".gui-session-hairline") === null).toBe(true);
		expect(host.querySelector(".gui-session-skeleton") === null).toBe(true);
		expect(host.querySelector(".gui-transcript--fadein") === null).toBe(false);

		// Stage 2: hairline (0-200ms fast local load) — ONLY hairline, zero skeleton flash
		await renderStage("hairline");
		expect(host.querySelector(".gui-session-loading") === null).toBe(true);
		expect(host.querySelector(".gui-session-hairline") === null).toBe(false);
		expect(host.querySelector(".gui-session-skeleton") === null).toBe(true);
		expect(host.querySelector(".gui-transcript") === null).toBe(false);

		// Stage 3: skeleton (>200ms slow cold load) — hairline + in-flow conversation skeleton, zero frosted curtain
		await renderStage("skeleton");
		expect(host.querySelector(".gui-session-loading") === null).toBe(true);
		expect(host.querySelector(".gui-loading-elapsed") === null).toBe(true);
		expect(host.querySelector(".gui-session-hairline") === null).toBe(false);
		expect(host.querySelector(".gui-session-skeleton") === null).toBe(false);
		expect(host.querySelectorAll(".gui-skel-row--user .gui-skel-pill").length).toBeGreaterThanOrEqual(2);
		expect(host.querySelectorAll(".gui-skel-row--assistant .gui-skel-line").length).toBeGreaterThanOrEqual(4);
	});

	test("SideSessionView shows hairline immediately during loading and escalates to inline skeleton after 200ms", async () => {
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		roots.add(root);

		// Keep session.resume pending so SideSessionView stays in loading state
		const pendingRpc = {
			request: () => new Promise(() => {}),
			addEventListener: () => () => {},
		} as unknown as RpcClient;

		await act(async () => {
			root.render(
				<SideSessionView
					sessionId="side-cold-1"
					label="Side Conversation"
					rpc={pendingRpc}
					activeSessionId="main-1"
				/>,
			);
		});
		await flush(30);

		// 0-200ms: hairline only, no bare "加载会话..." text, no skeleton flash yet
		expect(host.querySelector(".gui-session-hairline") === null).toBe(false);
		expect(host.querySelector(".gui-session-skeleton") === null).toBe(true);
		expect(host.textContent?.includes(t("general.sideSessionLoading"))).toBe(false);

		// >200ms: inline compact conversation skeleton appears
		await flush(220);
		expect(host.querySelector(".gui-session-hairline") === null).toBe(false);
		expect(host.querySelector(".gui-session-skeleton--compact") === null).toBe(false);
	});

	test("gui-chat.css removes .gui-session-loading frosted curtain and adds hairline/skeleton with reduced motion", () => {
		const cssPath = path.resolve(import.meta.dir, "../src/styles/gui-chat.css");
		const css = fs.readFileSync(cssPath, "utf8");
		expect(css.includes(".gui-session-loading")).toBe(false);
		expect(css.includes(".gui-loading-elapsed")).toBe(false);
		expect(css.includes(".gui-session-hairline")).toBe(true);
		expect(css.includes(".gui-session-skeleton")).toBe(true);
		expect(css.includes(".gui-turn-jump-highlight")).toBe(true);
		expect(css.includes(".gui-motion-off .gui-session-hairline::after")).toBe(true);
	});
});
