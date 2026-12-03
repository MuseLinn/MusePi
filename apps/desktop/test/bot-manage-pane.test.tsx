import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { BotManagePane } from "../src/components/BotManagePane";

/**
 * The right-hand management surface for an open bot: the identity the
 * coding inspector was showing in its place, without growing a second
 * settings editor in the column.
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

describe("BotManagePane", () => {
	const bot = {
		id: "hagen",
		name: "Hagen",
		avatar: "punk:notes",
		color: "#4f7cff",
		model: "mock/alpha",
		preset: "helpful",
		workspace: "/tmp/hagen",
		main: true,
	};

	it("shows the bot's face, name and identity facts", async () => {
		const container = await mount(<BotManagePane rpc={{ request: async () => ({}) } as never} bot={bot} />);
		const root = container.querySelector("[data-bot-manage]");
		expect(root?.getAttribute("data-bot-manage")).toBe("hagen");
		// The capsule morph looks for this exact pair; a new class would break it.
		expect(container.querySelector(".gui-agent-info-head > .gui-agent-avatar")).not.toBeNull();
		expect(container.querySelector("[data-bot-face]")?.getAttribute("data-bot-face")).toBe("punk");
		expect(container.textContent).toContain("Hagen");
		expect(container.textContent).toContain("mock/alpha");
		expect(container.textContent).toContain("helpful");
		expect(container.textContent).toContain("/tmp/hagen");
		expect(container.querySelector(".gui-agent-info-head")?.getAttribute("style") ?? "").toContain("#4f7cff");
	});

	it("opens the existing settings dialog from the pane, not a second editor", async () => {
		const container = await mount(<BotManagePane rpc={{ request: async () => ({}) } as never} bot={bot} />);
		const edit = container.querySelector<HTMLButtonElement>("[data-bot-manage-edit]");
		expect(edit).not.toBeNull();
		await act(async () => edit?.click());
		await flush();
		expect(document.querySelector(".gui-dialog--bot-settings")).not.toBeNull();
	});
});
