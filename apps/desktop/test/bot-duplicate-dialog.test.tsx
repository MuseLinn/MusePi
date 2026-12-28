import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { setLocale } from "@musepi/client-core";
import { dismissActionToast, getToasts } from "@musepi/client-core/src/lib/action-toast";
import { PromptProvider } from "@musepi/client-core/src/lib/prompt-dialog";
import type { BotIdentity } from "@musepi/pi-coding-agent/bots/store";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
	type DuplicateBotConfirmInput,
	DuplicateBotDialog,
	nextDuplicateBotName,
} from "../src/plugins/bot-lane/DuplicateBotDialog";
import enUS from "../src/plugins/bot-lane/locale/en-US.json";
import zhCN from "../src/plugins/bot-lane/locale/zh-CN.json";
import BotLanePanel from "../src/plugins/bot-lane/panel";

const mounted = new Set<Root>();

async function flush(frames = 6): Promise<void> {
	for (let i = 0; i < frames; i += 1) {
		await act(async () => {
			await Promise.resolve();
			await new Promise(resolve => setTimeout(resolve, 0));
		});
	}
}

async function mount(node: ReactNode): Promise<HTMLDivElement> {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	mounted.add(root);
	await act(async () => {
		root.render(<PromptProvider>{node}</PromptProvider>);
	});
	await flush();
	return container;
}

afterEach(async () => {
	for (const root of mounted) {
		await act(async () => {
			root.unmount();
		});
	}
	mounted.clear();
	document.body.innerHTML = "";
	for (const toast of getToasts()) dismissActionToast(toast.id);
	setLocale("en-US");
});

function setNativeInputValue(input: HTMLInputElement, value: string): void {
	const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
	setter?.call(input, value);
	input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("bot-lane duplicate locale parity", () => {
	it("ships exact-parity en-US and zh-CN keys with Chinese translations", () => {
		expect(Object.keys(zhCN.meta).sort()).toEqual(Object.keys(enUS.meta).sort());
		expect(Object.keys(zhCN.duplicate).sort()).toEqual(Object.keys(enUS.duplicate).sort());
		for (const [key, enVal] of Object.entries(enUS.duplicate)) {
			const zhVal = zhCN.duplicate[key as keyof typeof zhCN.duplicate];
			expect(enVal.trim().length).toBeGreaterThan(0);
			expect(zhVal.trim().length).toBeGreaterThan(0);
			expect(/[\u4e00-\u9fff]/.test(zhVal)).toBe(true);
		}
	});
});

describe("nextDuplicateBotName (desktop)", () => {
	it("strips legacy copy/副本/(N)/N suffixes and picks the lowest free increment", () => {
		expect(nextDuplicateBotName("小紫", ["小紫"])).toBe("小紫 2");
		expect(nextDuplicateBotName("小紫", ["小紫", "小紫 2"])).toBe("小紫 3");
		expect(nextDuplicateBotName("小紫", ["小紫", "小紫 3"])).toBe("小紫 2");
		expect(nextDuplicateBotName("小紫 copy", ["小紫", "小紫 copy"])).toBe("小紫 2");
		expect(nextDuplicateBotName("小紫 copy copy", ["小紫", "小紫 copy copy"])).toBe("小紫 2");
		expect(nextDuplicateBotName("小紫 副本", ["小紫", "小紫 副本"])).toBe("小紫 2");
		expect(nextDuplicateBotName("小紫 (2)", ["小紫", "小紫 (2)"])).toBe("小紫 2");
		expect(nextDuplicateBotName("小紫 2", ["小紫", "小紫 2"])).toBe("小紫 3");
	});
});

describe("DuplicateBotDialog", () => {
	it("prefills and selects smart name, defaults optional scopes off, and reveals routines warning when toggled", async () => {
		let confirmed: DuplicateBotConfirmInput | null = null;
		await mount(
			<DuplicateBotDialog
				open={true}
				source={{ id: "xiaozi", name: "小紫 copy" }}
				existingNames={["小紫", "小紫 copy", "小紫 2"]}
				busy={false}
				onClose={() => {}}
				onConfirm={input => {
					confirmed = input;
				}}
			/>,
		);

		const input = document.querySelector<HTMLInputElement>("[data-duplicate-name-input='true']");
		expect(input !== null).toBe(true);
		expect(input?.value).toBe("小紫 3");
		expect(document.activeElement === input).toBe(true);

		// Always-included chip and channels note are present.
		expect(document.querySelector("[data-duplicate-scope-locked='true']") !== null).toBe(true);
		expect(document.querySelector("[data-duplicate-channels-note='true']") !== null).toBe(true);

		const memSwitch = document.querySelector<HTMLButtonElement>("[data-duplicate-toggle='memory']");
		const knowledgeSwitch = document.querySelector<HTMLButtonElement>("[data-duplicate-toggle='knowledge']");
		const routinesSwitch = document.querySelector<HTMLButtonElement>("[data-duplicate-toggle='routines']");
		expect(memSwitch?.getAttribute("aria-checked")).toBe("false");
		expect(knowledgeSwitch?.getAttribute("aria-checked")).toBe("false");
		expect(routinesSwitch?.getAttribute("aria-checked")).toBe("false");

		// Routines warning stays collapsed while routines toggle is off.
		const warningEl = document.querySelector<HTMLElement>("[data-duplicate-routines-warning='true']");
		expect(warningEl !== null).toBe(true);
		expect(warningEl?.closest(".gui-collapse")?.getAttribute("aria-hidden")).toBe("true");

		// Toggling routines reveals the warning note.
		await act(async () => {
			routinesSwitch?.click();
		});
		await flush(4);
		expect(routinesSwitch?.getAttribute("aria-checked")).toBe("true");
		expect(warningEl?.closest(".gui-collapse")?.getAttribute("aria-hidden")).toBe("false");

		// Toggle memory too, enter a custom name, and submit the form.
		await act(async () => {
			memSwitch?.click();
			if (input) setNativeInputValue(input, "  小紫研究版  ");
		});
		await flush(2);
		const form = document.querySelector<HTMLFormElement>("[data-duplicate-bot-dialog='xiaozi']");
		await act(async () => {
			form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
		});
		await flush(2);

		expect(confirmed).toEqual({
			name: "小紫研究版",
			copyMemory: true,
			copyKnowledge: false,
			copyRoutines: true,
		});
	});

	it("disables submit when the name is cleared and closes on Escape", async () => {
		let closed = 0;
		await mount(
			<DuplicateBotDialog
				open={true}
				source={{ id: "marvin", name: "Marvin" }}
				existingNames={["Marvin"]}
				busy={false}
				onClose={() => {
					closed += 1;
				}}
				onConfirm={() => {}}
			/>,
		);

		const input = document.querySelector<HTMLInputElement>("[data-duplicate-name-input='true']");
		expect(input !== null).toBe(true);
		await act(async () => {
			if (input) setNativeInputValue(input, "   ");
		});
		await flush(2);

		const submit = document.querySelector<HTMLButtonElement>("[data-duplicate-submit]");
		expect(submit?.disabled).toBe(true);
		expect(submit?.getAttribute("data-duplicate-submit")).toBe("false");

		await act(async () => {
			document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
		});
		await flush(2);
		expect(closed).toBe(1);
	});

	it("preserves custom name and scope toggles across parent re-renders with fresh props for the same bot, and re-seeds on reopen", async () => {
		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);
		mounted.add(root);

		const renderDialog = async (open: boolean, existingNames: readonly string[]) => {
			await act(async () => {
				root.render(
					<PromptProvider>
						<DuplicateBotDialog
							open={open}
							source={open ? { id: "xiaozi", name: "小紫 copy copy" } : null}
							existingNames={[...existingNames]}
							busy={false}
							onClose={() => {}}
							onConfirm={() => {}}
						/>
					</PromptProvider>,
				);
			});
			await flush(4);
		};

		await renderDialog(true, ["小紫 copy copy"]);
		const input = document.querySelector<HTMLInputElement>("[data-duplicate-name-input='true']");
		const memSwitch = document.querySelector<HTMLButtonElement>("[data-duplicate-toggle='memory']");
		expect(input?.value).toBe("小紫 2");

		// User edits the name and toggles memory on.
		await act(async () => {
			if (input) setNativeInputValue(input, "小紫定制版");
			memSwitch?.click();
		});
		await flush(2);
		expect(input?.value).toBe("小紫定制版");
		expect(memSwitch?.getAttribute("aria-checked")).toBe("true");

		// Simulate parent polling re-renders passing new source/existingNames references for the same bot.
		await renderDialog(true, ["小紫 copy copy", "小紫 2"]);
		expect(input?.value).toBe("小紫定制版");
		expect(memSwitch?.getAttribute("aria-checked")).toBe("true");

		// Closing and reopening should re-seed the fresh suggested name and reset toggles.
		await renderDialog(false, ["小紫 copy copy", "小紫 2"]);
		await renderDialog(true, ["小紫 copy copy", "小紫 2"]);
		const reopenedInput = document.querySelector<HTMLInputElement>("[data-duplicate-name-input='true']");
		const reopenedMemSwitch = document.querySelector<HTMLButtonElement>("[data-duplicate-toggle='memory']");
		expect(reopenedInput?.value).toBe("小紫 3");
		expect(reopenedMemSwitch?.getAttribute("aria-checked")).toBe("false");
	});
});

describe("BotLanePanel duplicate confirmation flow", () => {
	it("opens DuplicateBotDialog from menu-duplicate, sends chosen name and scope flags, shows toast, and opens the new bot", async () => {
		setLocale("zh-CN");
		const calls: Array<{ method: string; params: unknown }> = [];
		const bots: BotIdentity[] = [{ id: "xiaozi", name: "小紫" }];
		const openedSessions: string[] = [];
		const rpc = {
			request: async (method: string, params: unknown) => {
				calls.push({ method, params });
				if (method === "bot.list") return bots;
				if (method === "group.list") return [];
				if (method === "bot.sections") return [];
				if (method === "bot.duplicate") {
					const req = params as { name?: string };
					const created: BotIdentity = { id: "xiaozi-2", name: req.name ?? "小紫 2" };
					bots.push(created);
					return created;
				}
				if (method === "session.create") return { sessionId: "session-xiaozi-2" };
				return { ok: true };
			},
		};

		const container = await mount(
			<BotLanePanel rpc={rpc as never} onOpenSession={sessionId => openedSessions.push(sessionId)} />,
		);

		// Open row menu and click Duplicate.
		const moreBtn = container.querySelector<HTMLElement>("[data-bot-id='xiaozi'] [data-bot-action='more']");
		expect(moreBtn !== null).toBe(true);
		await act(async () => {
			moreBtn?.click();
		});
		await flush(4);
		const dupItem = document.querySelector<HTMLElement>("[data-bot-action='menu-duplicate']");
		expect(dupItem !== null).toBe(true);
		await act(async () => {
			dupItem?.click();
		});
		await flush(6);

		// RPC must NOT fire before the user confirms the dialog.
		expect(calls.some(call => call.method === "bot.duplicate")).toBe(false);

		const nameInput = document.querySelector<HTMLInputElement>("[data-duplicate-name-input='true']");
		expect(nameInput?.value).toBe("小紫 2");

		// Opt into knowledge only, keep memory & routines off.
		const knowledgeSwitch = document.querySelector<HTMLButtonElement>("[data-duplicate-toggle='knowledge']");
		await act(async () => {
			knowledgeSwitch?.click();
		});
		await flush(2);

		const submit = document.querySelector<HTMLButtonElement>("[data-duplicate-submit='true']");
		expect(submit !== null).toBe(true);
		await act(async () => {
			submit?.click();
		});
		await flush(8);

		const dupCall = calls.find(call => call.method === "bot.duplicate");
		expect(dupCall).toEqual({
			method: "bot.duplicate",
			params: {
				id: "xiaozi",
				name: "小紫 2",
				copyMemory: false,
				copyKnowledge: true,
				copyRoutines: false,
			},
		});
		expect(openedSessions).toEqual(["session-xiaozi-2"]);
		expect(getToasts().some(toast => toast.kind === "success" && toast.message.includes("小紫 2"))).toBe(true);
	});
});
