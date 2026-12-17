import "./happy-dom-shim";
import { afterEach, describe, expect, test } from "bun:test";
import { readTaskNav } from "@musepi/client-core/src/lib/scheduled-task-nav";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ScheduledTasksPage } from "../src/plugins/scheduled-tasks/ScheduledTasksPage";

/**
 * Task center: a bot's routine is shown as the bot's (owner glyph / name and
 * the bot target row), and deleting it must not offer the general task
 * session-disposition menu. A bot's routine runs in the bot's ONE chat — its
 * session is the bot, not a throwaway session of the routine — so "delete
 * session" here would delete the bot's conversation. Plain tasks keep the
 * three cleanup choices and still send cleanup:"delete".
 */

const BOT_TASK = {
	id: "cron-bot",
	name: "Morning bot sweep",
	enabled: true,
	triggers: [{ kind: "schedule", schedule: { kind: "daily", time: "09:00" } }],
	prompt: "check the queue",
	cwd: "",
	create: { botId: "hagen" },
	target: { kind: "new_once" },
	state: { createdAt: 1, lastSessionId: "bot-chat-session" },
};

const PLAIN_TASK = {
	id: "cron-plain",
	name: "Plain nightly",
	enabled: true,
	triggers: [{ kind: "schedule", schedule: { kind: "daily", time: "02:00" } }],
	prompt: "run the report",
	cwd: "/tmp/project",
	target: { kind: "new_once" },
	state: { createdAt: 2, lastSessionId: "plain-run-session" },
};

interface RpcCall {
	method: string;
	params: unknown;
}

let host: HTMLDivElement | null = null;
let root: Root | null = null;

async function flush(frames = 8): Promise<void> {
	for (let index = 0; index < frames; index++) {
		await act(async () => Bun.sleep(10));
	}
}

async function mountPage(tasks: unknown[]): Promise<RpcCall[]> {
	const calls: RpcCall[] = [];
	const rpc = {
		request: async (method: string, params?: unknown) => {
			calls.push({ method, params });
			if (method === "cron.list") return { tasks, runs: [] };
			if (method === "cron.runs") return { runs: [] };
			if (method === "cron.nextRuns") return { runs: [] };
			if (method === "cron.delete")
				return { tasks: tasks.filter(t => (t as { id: string }).id !== (params as { id?: string })?.id) };
			if (method === "bot.list") {
				return [
					{ id: "hagen", name: "Hagen", avatar: "hex", color: "#22c55e" },
					{ id: "leo", name: "Leo" },
				];
			}
			if (method === "models.listAvailable") return [];
			return {};
		},
	};
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	await act(async () => root!.render(createElement(ScheduledTasksPage, { rpc: rpc as never, onBack: () => {} })));
	await flush();
	return calls;
}

async function click(selector: string, scope: ParentNode = document): Promise<void> {
	const element = scope.querySelector<HTMLElement>(selector);
	expect(element === null).toBe(false);
	await act(async () => {
		element?.click();
	});
	await flush();
}

const dialog = (): HTMLElement | null => document.querySelector<HTMLElement>(".gui-cron-delete");

afterEach(async () => {
	if (root) await act(async () => root?.unmount());
	root = null;
	host?.remove();
	host = null;
	document.body.innerHTML = "";
	window.localStorage.clear();
});

describe("task center: bot-owned routine", () => {
	test("appears in the task center nav as Hagen's routine and shows the bot target", async () => {
		await mountPage([BOT_TASK, PLAIN_TASK]);
		const nav = readTaskNav();
		expect(nav.tasks.find(t => t.id === "cron-bot")?.botId).toBe("hagen");
		expect(nav.botNames.hagen).toBe("Hagen");
		// The detail carries the bot target row by its bot name.
		expect(document.querySelector(".gui-scheduled-detail")?.textContent ?? "").toContain("Hagen");
	});

	test("delete dialog has no session disposition options and confirms cleanup none", async () => {
		const calls = await mountPage([BOT_TASK, PLAIN_TASK]);
		await click(".gui-scheduled-detail .gui-scheduled-del");
		const panel = dialog();
		expect(panel !== null).toBe(true);
		expect(panel?.querySelector(".gui-cron-delete-opts") === null).toBe(true);
		expect(panel?.querySelectorAll("input[type=radio]").length ?? -1).toBe(0);
		expect(panel?.querySelector(".gui-cron-delete-sessions") === null).toBe(true);
		await click(".gui-scheduled-del", panel!);
		const deletes = calls.filter(call => call.method === "cron.delete");
		expect(deletes).toHaveLength(1);
		// No cleanup:"delete" key at all: the bot's conversation must survive.
		expect(deletes[0]?.params).toEqual({ id: "cron-bot" });
	});

	test("a plain routine keeps the session disposition options and can still delete its sessions", async () => {
		const calls = await mountPage([PLAIN_TASK, BOT_TASK]);
		await click(".gui-scheduled-detail .gui-scheduled-del");
		const panel = dialog();
		expect(panel !== null).toBe(true);
		expect(panel?.querySelector(".gui-cron-delete-opts") !== null).toBe(true);
		expect(panel?.querySelectorAll("input[type=radio]").length).toBe(3);
		// Pick the delete-sessions radio (third option) and confirm.
		const radios = [...panel!.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
		await act(async () => {
			radios[2]!.click();
		});
		await flush();
		await click(".gui-scheduled-del", panel!);
		const deletes = calls.filter(call => call.method === "cron.delete");
		expect(deletes).toHaveLength(1);
		expect(deletes[0]?.params).toEqual({ id: "cron-plain", cleanup: "delete" });
	});
});
