import { afterAll, describe, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { BotManagePages } from "../src/components/bot-manage/BotManagePages";
import { BotManageSheet } from "../src/components/bot-manage/BotManageSheet";
import { t } from "../src/i18n/index.js";
import type { SessionClient } from "../src/lib/client";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

afterAll(() => {
	GlobalRegistrator.unregister();
});

const bot = {
	id: "hagen",
	name: "Hagen",
	color: "#4f7cff",
	model: "mock/alpha",
	preset: "helpful",
	workspace: "/tmp/hagen",
};

function fakeClient(): SessionClient {
	return {
		rpc: async (method: string) => {
			if (method === "memory.workspace") return { supported: true, files: [{ name: "MEMORY.md", size: 120 }] };
			if (method === "notes.list") return { notes: [{ id: "note-1", body: "# Brief\nKeep the plan short." }] };
			if (method === "bot.persona") return { identity: "", soul: "Be brief.", user: "" };
			if (method === "cron.list") return { tasks: [] };
			return {};
		},
	} as unknown as SessionClient;
}

async function flush(frames = 6): Promise<void> {
	await act(async () => {
		for (let index = 0; index < frames; index++) await Bun.sleep(10);
	});
}

describe("BotManageSheet", () => {
	it("portals a card over the chat and lists memory as a count row, not a file dump", async () => {
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		try {
			await act(async () => {
				root.render(<BotManageSheet client={fakeClient()} bot={bot} open onClose={() => {}} />);
			});
			await flush();
			const card = document.querySelector("[data-bot-manage-sheet-card]");
			expect(card).not.toBeNull();
			expect(document.querySelector("[data-bot-manage-sheet]")).not.toBeNull();
			expect(card?.textContent).toContain("Hagen");
			expect(card?.textContent).toContain(t("agents.botsMemory"));
			expect(card?.textContent).toContain(t("agents.botsPersona"));
			expect(card?.querySelector("[data-bot-manage-persona]")).not.toBeNull();
			expect(card?.textContent).not.toContain("MEMORY.md");
			const memory = document.querySelector<HTMLButtonElement>("[data-bot-manage-memory]");
			await act(async () => memory?.click());
			await flush();
			expect(document.querySelector("[data-bot-manage-page='memory']")?.textContent).toContain("MEMORY.md");
		} finally {
			await act(async () => root.unmount());
			host.remove();
		}
	});

	it("opens a knowledge page and can go back to the details home", async () => {
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		try {
			await act(async () => {
				root.render(<BotManageSheet client={fakeClient()} bot={bot} open onClose={() => {}} />);
			});
			await flush();
			await act(async () => document.querySelector<HTMLButtonElement>("[data-bot-manage-knowledge]")?.click());
			await flush();
			expect(document.querySelector("[data-bot-manage-page='knowledge']")?.textContent).toContain("Brief");
			await act(async () => document.querySelector<HTMLButtonElement>("[data-bot-manage-back]")?.click());
			await flush();
			expect(document.querySelector("[data-bot-manage-page='home']")).not.toBeNull();
		} finally {
			await act(async () => root.unmount());
			host.remove();
		}
	});
});

describe("BotManagePages settings page", () => {
	it("opens settings as a page that uses persona, flags and the working folder", async () => {
		const calls: string[] = [];
		const rpc = {
			call: async <T,>(method: string, params?: Record<string, unknown>): Promise<T> => {
				calls.push(method);
				if (method === "memory.workspace") return { supported: true, files: [] } as T;
				if (method === "notes.list") return { notes: [] } as T;
				if (method === "bot.persona") return { identity: "", soul: "", user: "" } as T;
				if (method === "cron.list") return { tasks: [] } as T;
				if (method === "bot.list") return [bot] as T;
				return { ok: true } as T;
			},
		};
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		try {
			await act(async () => {
				root.render(<BotManagePages bot={bot} rpc={rpc} page={{ id: "settings" }} onNavigate={() => {}} />);
			});
			await flush();
			expect(host.querySelector("[data-bot-manage-page='settings']")).not.toBeNull();
			expect(host.querySelector("textarea")).not.toBeNull();
			expect(host.querySelectorAll("input[type='checkbox']").length).toBeGreaterThan(0);
			expect(calls).toContain("bot.persona");
		} finally {
			await act(async () => root.unmount());
			host.remove();
		}
	});
});
