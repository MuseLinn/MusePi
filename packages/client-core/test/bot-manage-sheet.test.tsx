import { afterAll, describe, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { BotManagePages } from "../src/components/bot-manage/BotManagePages";
import { BotManageSheet } from "../src/components/bot-manage/BotManageSheet";
import { t } from "../src/i18n/index.js";
import { dismissActionToast, getToasts } from "../src/lib/action-toast";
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
				root.render(
					<BotManageSheet client={fakeClient()} bot={bot} open initialTab="identity" onClose={() => {}} />,
				);
			});
			await flush();
			const card = document.querySelector("[data-bot-manage-sheet-card]");
			expect(card).not.toBeNull();
			expect(document.querySelector("[data-bot-manage-sheet]")).not.toBeNull();
			expect(card?.textContent).toContain("Hagen");
			expect(card?.textContent).toContain(t("agents.botsMemory"));
			// Persona editing lives on the settings page (DS-hierarchy details
			// home): the workspace row on the peer sheet is its door.
			expect(card?.textContent).not.toContain("MEMORY.md");
			const memory = document.querySelector<HTMLButtonElement>("[data-bot-manage-memory]");
			await act(async () => memory?.click());
			await flush();
			expect(document.querySelector("[data-bot-manage-page='memory']")?.textContent).toContain("MEMORY.md");
			await act(async () => document.querySelector<HTMLButtonElement>("[data-bot-manage-back]")?.click());
			await flush();
			await act(async () => document.querySelector<HTMLButtonElement>("[data-bot-manage-workspace]")?.click());
			await flush();
			const settingsText = document.querySelector("[data-bot-manage-page='settings']")?.textContent ?? "";
			expect(settingsText).toContain(t("agents.botsPersona"));
			expect(document.querySelector("[data-bot-manage-page='settings'] textarea") === null).toBe(false);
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
				root.render(
					<BotManageSheet client={fakeClient()} bot={bot} open initialTab="identity" onClose={() => {}} />,
				);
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
			// Shared Switch control (button[role=switch]) since W457, not native checkboxes.
			expect(host.querySelectorAll("button[role='switch']").length).toBeGreaterThan(0);
			expect(host.querySelectorAll("input[type='checkbox']").length).toBe(0);
			expect(calls).toContain("bot.persona");
		} finally {
			await act(async () => root.unmount());
			host.remove();
		}
	});
});

type RecordedCall = { method: string; params?: Record<string, unknown> };

/** A client that records every RPC and lets one test bend a method's reply. */
function recordingClient(
	calls: RecordedCall[],
	overrides: Record<string, (params?: Record<string, unknown>) => unknown> = {},
): SessionClient {
	return {
		rpc: async (method: string, params?: Record<string, unknown>) => {
			calls.push({ method, params });
			const override = overrides[method];
			if (override) return override(params);
			if (method === "memory.workspace") return { supported: true, files: [] };
			if (method === "notes.list") return { notes: [] };
			if (method === "bot.persona") return { identity: "", soul: "", user: "" };
			if (method === "cron.list") return { tasks: [] };
			if (method === "bot.list") return [bot];
			if (method === "models.listAvailable")
				return [
					{ id: "alpha", name: "Alpha", provider: "mock", providerLabel: "Mock" },
					{ id: "beta", name: "Beta", provider: "mock", providerLabel: "Mock" },
				];
			if (method === "presets.list")
				return {
					modes: [
						{ id: "chat", label: "Chat" },
						{ id: "work", label: "Work" },
					],
				};
			return {};
		},
	} as unknown as SessionClient;
}

describe("bot manage model/preset pickers", () => {
	it("pushes a model list and writes the chosen model back over the whole identity", async () => {
		const calls: RecordedCall[] = [];
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		try {
			await act(async () => {
				root.render(
					<BotManageSheet
						client={recordingClient(calls)}
						bot={bot}
						open
						initialTab="identity"
						onClose={() => {}}
					/>,
				);
			});
			await flush();
			await act(async () => document.querySelector<HTMLButtonElement>("[data-bot-manage-catalog='model']")?.click());
			await flush();
			expect(document.querySelector("[data-bot-manage-page='model']")).not.toBeNull();
			const rows = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-bot-picker='model']"));
			expect(rows.map(row => row.dataset.botPickerValue)).toEqual(["inherit", "mock/alpha", "mock/beta"]);
			await act(async () => rows.find(row => row.dataset.botPickerValue === "mock/beta")?.click());
			await flush();
			const upsert = calls.find(call => call.method === "bot.upsert");
			// The whole identity is resent: a partial upsert would clear preset,
			// workspace and colour.
			expect(upsert?.params).toMatchObject({
				id: "hagen",
				name: "Hagen",
				model: "mock/beta",
				preset: "helpful",
				workspace: "/tmp/hagen",
			});
			expect(document.querySelector("[data-bot-manage-page='home']")).not.toBeNull();
		} finally {
			await act(async () => root.unmount());
			host.remove();
		}
	});

	it("clears the preset by choosing its inherit row", async () => {
		const calls: RecordedCall[] = [];
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		try {
			await act(async () => {
				root.render(
					<BotManageSheet
						client={recordingClient(calls)}
						bot={bot}
						open
						initialTab="identity"
						onClose={() => {}}
					/>,
				);
			});
			await flush();
			await act(async () =>
				document.querySelector<HTMLButtonElement>("[data-bot-manage-catalog='preset']")?.click(),
			);
			await flush();
			const rows = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-bot-picker='preset']"));
			expect(rows.map(row => row.dataset.botPickerValue)).toEqual(["inherit", "chat", "work"]);
			await act(async () => rows.find(row => row.dataset.botPickerValue === "inherit")?.click());
			await flush();
			expect(calls.find(call => call.method === "bot.upsert")?.params?.preset).toBeUndefined();
		} finally {
			await act(async () => root.unmount());
			host.remove();
		}
	});

	it("asks before a built-in model replaces a local-engine binding, then clears it", async () => {
		const calls: RecordedCall[] = [];
		const engineBot = { ...bot, model: undefined, engine: "local:claude", effort: "high" };
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		try {
			await act(async () => {
				root.render(
					<BotManageSheet
						client={recordingClient(calls, { "bot.list": () => [engineBot] })}
						bot={engineBot}
						open
						initialTab="identity"
						onClose={() => {}}
					/>,
				);
			});
			await flush();
			// The home row names the binding instead of claiming "inherit".
			expect(document.querySelector("[data-bot-manage-catalog='model']")?.textContent).toContain("claude");
			await act(async () => document.querySelector<HTMLButtonElement>("[data-bot-manage-catalog='model']")?.click());
			await flush();
			// First pick opens the confirmation; nothing is written yet.
			await act(async () =>
				document.querySelector<HTMLButtonElement>("[data-bot-picker-value='mock/beta']")?.click(),
			);
			await flush();
			expect(document.querySelector("[data-engine-switch-confirm]")).not.toBeNull();
			expect(document.querySelector("[data-engine-switch-target]")?.textContent).toContain("Beta");
			expect(calls.some(call => call.method === "bot.upsert")).toBe(false);
			// Cancel returns to the picker without writing.
			await act(async () => document.querySelector<HTMLButtonElement>("[data-engine-switch-cancel]")?.click());
			await flush();
			expect(document.querySelector("[data-bot-manage-page='model']")).not.toBeNull();
			expect(calls.some(call => call.method === "bot.upsert")).toBe(false);
			// Confirm writes the model and clears the engine binding + effort.
			await act(async () =>
				document.querySelector<HTMLButtonElement>("[data-bot-picker-value='mock/beta']")?.click(),
			);
			await flush();
			await act(async () => document.querySelector<HTMLButtonElement>("[data-engine-switch-ok]")?.click());
			await flush();
			const upsert = calls.find(call => call.method === "bot.upsert");
			expect(upsert?.params?.model).toBe("mock/beta");
			expect(upsert?.params && "engine" in upsert.params).toBe(true);
			expect(upsert?.params?.engine).toBeUndefined();
			expect(upsert?.params && "effort" in upsert.params).toBe(true);
			expect(upsert?.params?.effort).toBeUndefined();
			expect(document.querySelector("[data-bot-manage-page='home']")).not.toBeNull();
		} finally {
			await act(async () => root.unmount());
			host.remove();
		}
	});

	it("says why a refused save did not apply, and stays on the picker", async () => {
		for (const toast of getToasts()) dismissActionToast(toast.id);
		const calls: RecordedCall[] = [];
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		try {
			await act(async () => {
				root.render(
					<BotManageSheet
						client={recordingClient(calls, {
							"bot.upsert": () => {
								throw new Error("bot.upsert: preset must be a string");
							},
						})}
						bot={bot}
						open
						initialTab="identity"
						onClose={() => {}}
					/>,
				);
			});
			await flush();
			await act(async () =>
				document.querySelector<HTMLButtonElement>("[data-bot-manage-catalog='preset']")?.click(),
			);
			await flush();
			await act(async () => document.querySelector<HTMLButtonElement>("[data-bot-picker-value='chat']")?.click());
			await flush();
			expect(document.querySelector("[data-bot-manage-page='preset']")).not.toBeNull();
			expect(getToasts().some(toast => toast.message === t("agents.botsSaveFailed"))).toBe(true);
		} finally {
			await act(async () => root.unmount());
			host.remove();
		}
	});
});

describe("bot manage routines", () => {
	it("runs a routine now and pauses it from the phone", async () => {
		const calls: RecordedCall[] = [];
		const task = { id: "routine-1", name: "Morning brief", enabled: true, botId: "hagen" };
		const client = recordingClient(calls, {
			"cron.list": () => ({ tasks: [task] }),
			"cron.toggle": params => ({ tasks: [{ ...task, enabled: params?.enabled === true }] }),
		});
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		try {
			await act(async () => {
				root.render(<BotManageSheet client={client} bot={bot} open initialTab="identity" onClose={() => {}} />);
			});
			await flush();
			await act(async () => document.querySelector<HTMLButtonElement>("[data-bot-manage-routines]")?.click());
			await flush();
			expect(document.querySelector("[data-routine-id='routine-1']")).not.toBeNull();
			await act(async () => document.querySelector<HTMLButtonElement>("[data-routine-action='run']")?.click());
			await flush();
			expect(calls.find(call => call.method === "cron.runNow")?.params).toMatchObject({ id: "routine-1" });
			await act(async () => document.querySelector<HTMLButtonElement>("[data-routine-action='toggle']")?.click());
			await flush();
			expect(calls.find(call => call.method === "cron.toggle")?.params).toMatchObject({
				id: "routine-1",
				enabled: false,
			});
			// The reply's task list replaces the row, so the switch now reflects paused and offers resume.
			const toggle = document.querySelector("[data-routine-action='toggle']");
			expect(toggle?.getAttribute("aria-checked")).toBe("false");
			expect(toggle?.getAttribute("aria-label")).toBe(t("agents.groupRoutinesResume"));
		} finally {
			await act(async () => root.unmount());
			host.remove();
		}
	});
});
