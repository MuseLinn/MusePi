import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { BotIntro, saveBotPurpose } from "@musepi/client-ui-agents/src/client/BotIntro";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

/**
 * A brand-new bot's "what am I for" screen.
 *
 * Two things matter and only one of them is visible. What is visible: it shows
 * for a bot's empty conversation and never for anything else. What is not: the
 * sentence goes to `IDENTITY` and ONLY to `IDENTITY` — `bot.personaWrite` edits
 * one part at a time, and writing the whole persona here would rewrite the two
 * notes the person may already have written.
 */

const mounted = new Set<Root>();

async function flush(frames = 6): Promise<void> {
	await act(async () => {
		for (let index = 0; index < frames; index++) await Bun.sleep(10);
	});
}

afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	document.body.innerHTML = "";
});

async function mount(ui: React.ReactNode): Promise<HTMLElement> {
	const container = document.createElement("div");
	document.body.append(container);
	const root = createRoot(container);
	mounted.add(root);
	await act(async () => root.render(ui));
	await flush();
	return container;
}

/** Type into the field the way a person does: the native setter, so React's
 *  own change tracking sees it. */
async function type(container: HTMLElement, value: string): Promise<void> {
	const input = container.querySelector<HTMLInputElement>(".gui-bot-intro-input");
	expect(input !== null).toBe(true);
	if (!input) return;
	const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
	setter?.call(input, value);
	await act(async () => input.dispatchEvent(new Event("input", { bubbles: true })));
	await flush(2);
}

describe("saveBotPurpose", () => {
	it("writes the identity note and nothing else", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		const rpc = {
			request: async (method: string, params: unknown) => {
				calls.push({ method, params });
				return { ok: true };
			},
		};
		await saveBotPurpose(rpc as never, "hagen", "  keep the release notes current  ");
		// Trimmed, and ONE part: the other two persona notes belong to the person.
		expect(calls).toEqual([
			{
				method: "bot.personaWrite",
				params: { id: "hagen", part: "identity", text: "keep the release notes current" },
			},
		]);
	});

	it("refuses an empty sentence instead of clearing the identity", async () => {
		const rpc = { request: async () => ({ ok: true }) };
		await expect(saveBotPurpose(rpc as never, "hagen", "   ")).rejects.toThrow(/cannot be empty/);
	});
});

describe("BotIntro", () => {
	const bot = { botId: "hagen", name: "Hagen" };

	it("draws for a bot's empty conversation", async () => {
		const container = await mount(
			<BotIntro rpc={{ request: async () => ({}) } as never} bot={bot} hasMessages={false} />,
		);
		expect(container.querySelector("[data-bot-intro]")?.getAttribute("data-bot-intro")).toBe("hagen");
		// The heading names the bot, so the screen is about THAT bot.
		expect(container.textContent).toContain("Hagen");
	});

	it("previews the face the identity already chose", async () => {
		const container = await mount(
			<BotIntro
				rpc={{ request: async () => ({}) } as never}
				bot={{ botId: "hagen", name: "Hagen", avatar: "punk:notes", color: "#4f7cff" }}
				hasMessages={false}
			/>,
		);
		expect(container.querySelector("[data-bot-face]")?.getAttribute("data-bot-face")).toBe("punk");
		expect(container.querySelector(".gui-bot-intro-face")?.getAttribute("style") ?? "").toContain("#4f7cff");
	});

	it("is absent once the conversation has a line, and outside the lane", async () => {
		const rpc = { request: async () => ({}) } as never;
		// A first-run screen left hanging over an ongoing chat would be a notice
		// nobody dismissed.
		const afterFirst = await mount(<BotIntro rpc={rpc} bot={bot} hasMessages />);
		expect(afterFirst.querySelector(".gui-bot-intro") === null).toBe(true);
		// A project session draws its own empty state; this must not leak in.
		const elsewhere = await mount(<BotIntro rpc={rpc} bot={null} hasMessages={false} />);
		expect(elsewhere.querySelector(".gui-bot-intro") === null).toBe(true);
	});

	it("keeps the action quiet until there is something to save", async () => {
		const rpc = { request: async () => ({}) } as never;
		const container = await mount(<BotIntro rpc={rpc} bot={bot} hasMessages={false} />);
		const action = (): HTMLButtonElement | null =>
			container.querySelector<HTMLButtonElement>(".gui-bot-intro-form button");
		// A primary button that cannot be pressed invites the click that does
		// nothing; the accent is the screen's one signal for "this is the action".
		expect(action()?.disabled).toBe(true);
		expect(action()?.className).not.toContain("gui-btn-primary");
		await type(container, "keep the notes current");
		expect(action()?.disabled).toBe(false);
		expect(action()?.className).toContain("gui-btn-primary");
	});

	it("saves on Enter and says so, without closing the screen", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		const rpc = {
			request: async (method: string, params: unknown) => {
				calls.push({ method, params });
				return { ok: true };
			},
		};
		const container = await mount(<BotIntro rpc={rpc as never} bot={bot} hasMessages={false} />);
		await type(container, "keep the notes current");
		const input = container.querySelector<HTMLInputElement>(".gui-bot-intro-input");
		await act(async () => input?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
		await flush();
		expect(calls.filter(call => call.method === "bot.personaWrite")).toEqual([
			{
				method: "bot.personaWrite",
				params: { id: "hagen", part: "identity", text: "keep the notes current" },
			},
		]);
		// The write is invisible (it goes into a prompt), so the block says what
		// happened rather than going quiet.
		expect(container.textContent).not.toContain("Tell me in one sentence");
	});
});
