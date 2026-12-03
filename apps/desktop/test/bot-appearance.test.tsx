import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { act, type ReactNode, useState } from "react";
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
		expect(container.querySelectorAll("[data-bot-pet-body]")).toHaveLength(0);
	});

	it("offers the r22 companion bodies once the pet family is selected", async () => {
		const picked: string[] = [];
		const container = await mount(
			<BotAppearancePicker
				preset="pet"
				style="heart"
				seed="hagen"
				color={BOT_TINTS[6]!}
				onPickPreset={() => {}}
				onPickStyle={id => picked.push(id)}
				onPickColor={() => {}}
				onRandom={() => {}}
			/>,
		);
		const bodies = [...container.querySelectorAll<HTMLButtonElement>("[data-bot-pet-body]")];
		expect(bodies.map(button => button.dataset.botPetBody)).toEqual([
			"sphere",
			"capsule",
			"bean",
			"tablet",
			"cloud",
			"clover",
			"heart",
		]);
		expect(container.querySelector("[data-bot-pet-body='heart']")?.getAttribute("aria-checked")).toBe("true");
		await act(async () => container.querySelector<HTMLButtonElement>("[data-bot-pet-body='bean']")?.click());
		await flush(2);
		expect(picked).toEqual(["bean"]);
	});

	it("tints the companion shell from the colour dot, not champagne gold", async () => {
		const container = await mount(
			<BotAppearancePicker
				preset="pet"
				seed="hagen"
				color="#2563eb"
				onPickPreset={() => {}}
				onPickColor={() => {}}
				onRandom={() => {}}
			/>,
		);
		const pet = container.querySelector<HTMLElement>('[data-bot-face-id="pet"] .gui-avatar-pet');
		expect(pet).toBeTruthy();
		const shell = pet?.style.getPropertyValue("--gui-pet-shell-b") ?? "";
		expect(shell).toMatch(/^oklch\(/);
		const hue = Number(/([\d.]+)deg/.exec(shell)?.[1]);
		// Champagne gold is ~80°. Blue #2563eb is ~264°. A regression back to
		// the hardcoded gold fallback would land near 80 again.
		expect(hue).toBeGreaterThan(200);
		expect(hue).toBeLessThan(300);
		const ring = pet?.style.getPropertyValue("--gui-pet-gold-b") ?? "";
		const ringHue = Number(/([\d.]+)deg/.exec(ring)?.[1]);
		expect(ringHue).toBeGreaterThan(200);
		expect(ringHue).toBeLessThan(300);
	});

	it("places circular Random and palette controls to the right of the colour dots", async () => {
		const container = await mount(
			<BotAppearancePicker
				preset="orbs"
				seed="hagen"
				color={BOT_TINTS[6]!}
				onPickPreset={() => {}}
				onPickColor={() => {}}
				onRandom={() => {}}
			/>,
		);
		const random = container.querySelector<HTMLButtonElement>("[data-bot-look-random]");
		const palette = container.querySelector<HTMLButtonElement>("[data-bot-color-custom]");
		const tools = container.querySelector(".gui-bot-colors-tools");
		expect(random).toBeTruthy();
		expect(palette).toBeTruthy();
		expect(tools?.contains(random)).toBe(true);
		expect(tools?.contains(palette)).toBe(true);
		expect(random?.closest(".gui-bot-look-actions")).toBeNull();
		expect(container.querySelector(".gui-bot-look-actions")).toBeNull();
		expect(random?.classList.contains("gui-bot-color-tool")).toBe(true);
		expect(palette?.classList.contains("gui-bot-color-tool")).toBe(true);
		expect(random?.getAttribute("aria-label")).toBeTruthy();
		expect(palette?.getAttribute("aria-label")).toBeTruthy();
		expect(random?.querySelector("svg")).toBeTruthy();
		expect(palette?.querySelector("svg")).toBeTruthy();
	});

	it("keeps Reset and Done in the action row and does not leave a Random hole there", async () => {
		const container = await mount(
			<BotAppearancePicker
				preset="pet"
				seed="hagen"
				color={BOT_TINTS[6]!}
				onPickPreset={() => {}}
				onPickColor={() => {}}
				onRandom={() => {}}
				onReset={() => {}}
				onDone={() => {}}
			/>,
		);
		const actions = container.querySelector(".gui-bot-look-actions");
		expect(actions).toBeTruthy();
		expect(actions?.querySelector("[data-bot-look-random]")).toBeNull();
		expect(actions?.querySelector("[data-bot-look-reset]")).toBeTruthy();
		expect(actions?.querySelector("[data-bot-look-done]")).toBeTruthy();
		expect(container.querySelector(".gui-bot-colors-tools [data-bot-look-random]")).toBeTruthy();
	});

	it("opens the reused accent ColorPickerPanel and applies a custom hex as the live tint", async () => {
		function Harness(): ReactNode {
			const [color, setColor] = useState("#4f46e5");
			return (
				<BotAppearancePicker
					preset="pet"
					seed="hagen"
					color={color}
					onPickPreset={() => {}}
					onPickColor={setColor}
					onRandom={() => {}}
				/>
			);
		}
		const container = await mount(<Harness />);
		expect(container.querySelector("[data-bot-color-custom]")?.getAttribute("aria-pressed")).toBe("true");
		expect(container.querySelector("[data-bot-tint].gui-bot-color--active")).toBeNull();
		const shellBefore =
			container
				.querySelector<HTMLElement>('[data-bot-face-id="pet"] .gui-avatar-pet')
				?.style.getPropertyValue("--gui-pet-shell-b") ?? "";
		expect(shellBefore).toMatch(/^oklch\(/);
		const hueBefore = Number(/([\d.]+)deg/.exec(shellBefore)?.[1]);
		// #4f46e5 is indigo (~266°). Champagne gold is ~80°.
		expect(hueBefore).toBeGreaterThan(200);
		expect(hueBefore).toBeLessThan(310);

		await act(async () => container.querySelector<HTMLButtonElement>("[data-bot-color-custom]")?.click());
		await flush(4);
		const picker = document.querySelector(".gui-color-picker");
		expect(picker).toBeTruthy();
		const jade = picker?.querySelector<HTMLButtonElement>('.gui-cp-preset[title="#44b782"]');
		expect(jade).toBeTruthy();
		await act(async () => jade?.click());
		await flush(2);
		const shell =
			container
				.querySelector<HTMLElement>('[data-bot-face-id="pet"] .gui-avatar-pet')
				?.style.getPropertyValue("--gui-pet-shell-b") ?? "";
		const hue = Number(/([\d.]+)deg/.exec(shell)?.[1]);
		// Jade #44b782 is green (~150°), still far from champagne gold.
		expect(hue).toBeGreaterThan(120);
		expect(hue).toBeLessThan(180);
		expect(container.querySelector("[data-bot-color-custom]")?.getAttribute("aria-pressed")).toBe("true");
	});
});
