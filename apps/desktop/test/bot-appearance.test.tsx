import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { BOT_TINTS } from "../src/lib/bot-tints";
import { BotAppearancePicker } from "../src/plugins/bot-lane/appearance";

const mounted = new Set<Root>();

async function flush(frames = 4): Promise<void> {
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

describe("BotAppearancePicker", () => {
	it("draws circular colour dots, not a square colour input", async () => {
		const colors: string[] = [];
		const container = await mount(
			<BotAppearancePicker
				preset="punk"
				seed="hagen"
				color={BOT_TINTS[0]!}
				onPickPreset={() => {}}
				onPickColor={hex => colors.push(hex)}
				onRandom={() => {}}
			/>,
		);
		expect(container.querySelector("input[type='color']")).toBeNull();
		const dots = [...container.querySelectorAll<HTMLButtonElement>("[data-bot-tint]")];
		expect(dots).toHaveLength(12);
		expect(dots[0]?.getAttribute("aria-checked")).toBe("true");
		await act(async () => dots[1]?.click());
		await flush(2);
		expect(colors).toEqual([BOT_TINTS[1]]);
	});

	it("offers concrete Aora body styles once that family is selected", async () => {
		const picked: string[] = [];
		const container = await mount(
			<BotAppearancePicker
				preset="aora"
				style="blob"
				seed="hagen"
				color={BOT_TINTS[6]!}
				onPickPreset={() => {}}
				onPickStyle={id => picked.push(id)}
				onPickColor={() => {}}
				onRandom={() => {}}
			/>,
		);
		const shapes = [...container.querySelectorAll<HTMLButtonElement>("[data-bot-aora-shape]")];
		expect(shapes.length).toBeGreaterThan(8);
		expect(container.querySelector("[data-bot-aora-shape='blob']")?.getAttribute("aria-checked")).toBe("true");
		const next = shapes.find(button => button.dataset.botAoraShape === "mochi") ?? shapes[1];
		await act(async () => next?.click());
		await flush(2);
		expect(picked.length).toBe(1);
	});

	it("hides the Aora style grid on a non-Aora family", async () => {
		const container = await mount(
			<BotAppearancePicker
				preset="orbs"
				seed="hagen"
				color={BOT_TINTS[0]!}
				onPickPreset={() => {}}
				onPickColor={() => {}}
				onRandom={() => {}}
			/>,
		);
		expect(container.querySelectorAll("[data-bot-aora-shape]")).toHaveLength(0);
	});
});
