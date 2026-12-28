import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { BOT_TINTS } from "@musepi/client-core/src/lib/bot-tints";
import { PET_BODY_IDS } from "@musepi/client-core/src/lib/pet-bodies";
import { BotAppearancePicker } from "@musepi/client-ui-agents/src/client/appearance";
import { act, type ReactNode, useState } from "react";
import { createRoot, type Root } from "react-dom/client";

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
		expect(container.querySelector("input[type='color']") === null).toBe(true);
		const dots = [...container.querySelectorAll<HTMLButtonElement>("[data-bot-tint]")];
		expect(dots).toHaveLength(12);
		expect(dots[0]?.getAttribute("aria-checked")).toBe("true");
		await act(async () => dots[1]?.click());
		await flush(2);
		expect(colors).toEqual([BOT_TINTS[1]]);
	});

	it("offers every Aora body style in the one flat grid, tinted by the current colour", async () => {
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

	it("mounts only the active family tab at a time and reaches all 106 looks across tabs", async () => {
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
		// Starts on the "other" family tab (orbs/hex/spark/punk = 4) without mounting Aora/Pet/Pixel.
		expect(container.querySelectorAll("[data-bot-face-id]").length).toBe(4);
		expect(container.querySelectorAll("[data-bot-aora-shape]").length).toBe(0);
		expect(container.querySelectorAll("[data-bot-pet-body]").length).toBe(0);

		await act(async () => container.querySelector<HTMLButtonElement>('[data-bot-family-tab="pet"]')?.click());
		expect(container.querySelectorAll("[data-bot-pet-body]").length).toBe(25);
		expect(container.querySelectorAll("[data-bot-aora-shape]").length).toBe(0);

		await act(async () => container.querySelector<HTMLButtonElement>('[data-bot-family-tab="pixel"]')?.click());
		expect(container.querySelectorAll("[data-bot-pixel-pet]").length).toBe(6);

		await act(async () => container.querySelector<HTMLButtonElement>('[data-bot-family-tab="aora"]')?.click());
		expect(container.querySelectorAll("[data-bot-aora-shape]").length).toBe(71);
	});

	it("offers the built-in pixel pets in the flat grid", async () => {
		const picked: Array<[string, string | undefined]> = [];
		const container = await mount(
			<BotAppearancePicker
				preset="pixel"
				style="cat"
				seed="hagen"
				color={BOT_TINTS[6]!}
				onPickPreset={() => {}}
				onPickLook={(presetId, styleId) => picked.push([presetId, styleId])}
				onPickColor={() => {}}
				onRandom={() => {}}
			/>,
		);
		const pixels = [...container.querySelectorAll<HTMLButtonElement>("[data-bot-pixel-pet]")];
		expect(pixels.map(button => button.dataset.botPixelPet)).toEqual([
			"musepi",
			"deepy",
			"crab",
			"cat",
			"fox",
			"slime",
		]);
		expect(container.querySelector("[data-bot-pixel-pet='cat']")?.getAttribute("aria-checked")).toBe("true");
		await act(async () => container.querySelector<HTMLButtonElement>("[data-bot-pixel-pet='deepy']")?.click());
		await flush(2);
		expect(picked).toEqual([["pixel", "deepy"]]);
	});

	it("offers the r22 companion bodies in the flat grid", async () => {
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
		expect(bodies.map(button => button.dataset.botPetBody)).toEqual([...PET_BODY_IDS]);
		expect(container.querySelector("[data-bot-pet-body='heart']")?.getAttribute("aria-checked")).toBe("true");
		await act(async () => container.querySelector<HTMLButtonElement>("[data-bot-pet-body='bean']")?.click());
		await flush(2);
		expect(picked).toEqual(["bean"]);
	});

	it("writes a cross-family pick in one look write (the create-host contract)", async () => {
		// Regression (W192): the create dialog used to split a cross-family
		// click into onPickPreset + onPickStyle, and the style write read the
		// pre-click preset from its closure — Aora shapes bounced back to the
		// old family and could never be selected from anywhere else. The
		// picker must prefer the host's one-write onPickLook when offered.
		const looks: Array<[string, string | undefined]> = [];
		const presets: string[] = [];
		const styles: string[] = [];
		const container = await mount(
			<BotAppearancePicker
				preset="pet"
				style="heart"
				seed="hagen"
				color={BOT_TINTS[6]!}
				onPickPreset={id => presets.push(id)}
				onPickLook={(presetId, styleId) => looks.push([presetId, styleId])}
				onPickStyle={id => styles.push(id)}
				onPickColor={() => {}}
				onRandom={() => {}}
			/>,
		);
		await act(async () => container.querySelector<HTMLButtonElement>('[data-bot-family-tab="aora"]')?.click());
		await act(async () => container.querySelector<HTMLButtonElement>("[data-bot-aora-shape='circle']")?.click());
		await act(async () => container.querySelector<HTMLButtonElement>('[data-bot-family-tab="other"]')?.click());
		await act(async () => container.querySelector<HTMLButtonElement>('[data-bot-face-id="orbs"]')?.click());
		await act(async () => container.querySelector<HTMLButtonElement>('[data-bot-face-id="orbs"]')?.click());
		expect(looks).toEqual([
			["aora", "circle"],
			["orbs", undefined],
			["orbs", undefined],
		]);
		expect(presets).toEqual([]);
		expect(styles).toEqual([]);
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
		const pet = container.querySelector<HTMLElement>('[data-bot-pet-body="sphere"] .gui-avatar-pet');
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

	it("places Random and the palette as cells 13/14 of the colour grid", async () => {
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
		// One grid: random and custom sit IN the dots grid as its last two
		// cells; with no photo upload the tools row does not render at all.
		expect(random?.closest(".gui-bot-colors-dots")).toBeTruthy();
		expect(palette?.closest(".gui-bot-colors-dots")).toBeTruthy();
		expect(tools === null).toBe(true);
		expect(random?.closest(".gui-bot-look-actions") === null).toBe(true);
		expect(container.querySelector(".gui-bot-look-actions") === null).toBe(true);
		expect(random?.classList.contains("gui-bot-color-tool")).toBe(true);
		expect(palette?.classList.contains("gui-bot-color-tool")).toBe(true);
		expect(random?.classList.contains("gui-bot-color")).toBe(true);
		expect(palette?.classList.contains("gui-bot-color")).toBe(true);
		expect(random?.getAttribute("aria-label")).toBeTruthy();
		expect(palette?.getAttribute("aria-label")).toBeTruthy();
		expect(random?.querySelector("svg")).toBeTruthy();
		const fill = palette?.querySelector<HTMLElement>(".gui-bot-color-tool-fill--palette");
		expect(fill).toBeTruthy();
		expect(fill?.style.getPropertyValue("--bot-palette-tint")).toBe(BOT_TINTS[6]);

		const sheet = document.createElement("style");
		sheet.textContent = readFileSync(resolve(import.meta.dir, "../src/styles/gui-side-panel.css"), "utf8");
		document.head.append(sheet);
		const dotStyle = getComputedStyle(container.querySelector<HTMLElement>("[data-bot-tint]")!);
		const randomStyle = getComputedStyle(random!);
		const paletteStyle = getComputedStyle(palette!);
		expect(randomStyle.width).toBe(dotStyle.width);
		expect(randomStyle.height).toBe(dotStyle.height);
		expect(randomStyle.paddingTop).toBe(dotStyle.paddingTop);
		expect(randomStyle.borderTopWidth).toBe(dotStyle.borderTopWidth);
		expect(paletteStyle.width).toBe(dotStyle.width);
		expect(paletteStyle.height).toBe(dotStyle.height);
		expect(randomStyle.width).toBe("20px");
		// Not a raised glass chip: no float fill, no inset rim shadow on the button.
		expect(randomStyle.backgroundImage).toBe("none");
		expect(["rgba(0, 0, 0, 0)", "rgba(0,0,0,0)", "transparent", "none", ""]).toContain(randomStyle.backgroundColor);
		expect(["none", ""]).toContain(randomStyle.boxShadow);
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
		expect(actions?.querySelector("[data-bot-look-random]") === null).toBe(true);
		expect(actions?.querySelector("[data-bot-look-reset]")).toBeTruthy();
		expect(actions?.querySelector("[data-bot-look-done]")).toBeTruthy();
		expect(container.querySelector(".gui-bot-colors-dots [data-bot-look-random]")).toBeTruthy();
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
		expect(container.querySelector("[data-bot-tint].gui-bot-color--active") === null).toBe(true);
		const shellBefore =
			container
				.querySelector<HTMLElement>('[data-bot-pet-body="sphere"] .gui-avatar-pet')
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
				.querySelector<HTMLElement>('[data-bot-pet-body="sphere"] .gui-avatar-pet')
				?.style.getPropertyValue("--gui-pet-shell-b") ?? "";
		const hue = Number(/([\d.]+)deg/.exec(shell)?.[1]);
		// Jade #44b782 is green (~150°), still far from champagne gold.
		expect(hue).toBeGreaterThan(120);
		expect(hue).toBeLessThan(180);
		expect(container.querySelector("[data-bot-color-custom]")?.getAttribute("aria-pressed")).toBe("true");
		expect(container.querySelector("[data-bot-color-custom]")?.classList.contains("gui-bot-color--active")).toBe(
			true,
		);
		expect(
			container
				.querySelector<HTMLElement>("[data-bot-color-custom] .gui-bot-color-tool-fill--palette")
				?.style.getPropertyValue("--bot-palette-tint"),
		).toBe("#44b782");
	});

	it("renders the face ink segmented control and reports picks (#W204)", async () => {
		const picks: Array<string | undefined> = [];
		const container = await mount(
			<BotAppearancePicker
				preset="pet"
				seed="hagen"
				color={BOT_TINTS[6]!}
				faceColor="black"
				onPickPreset={() => {}}
				onPickColor={() => {}}
				onPickFaceColor={value => picks.push(value)}
				onRandom={() => {}}
			/>,
		);
		const row = container.querySelector(".gui-bot-look-facecolor");
		expect(row).toBeTruthy();
		const buttons = [...(row?.querySelectorAll("button") ?? [])];
		expect(buttons.map(button => button.textContent?.trim())).toEqual(["Auto", "White", "Black"]);
		const black = buttons.find(button => button.textContent?.trim() === "Black");
		const auto = buttons.find(button => button.textContent?.trim() === "Auto");
		await act(async () => auto?.click());
		await flush(2);
		await act(async () => black?.click());
		await flush(2);
		expect(picks).toEqual([undefined, "black"]);
	});

	it("shows the material segmented control only for the pet preset (#W204)", async () => {
		const picks: Array<string | undefined> = [];
		const pet = await mount(
			<BotAppearancePicker
				preset="pet"
				seed="hagen"
				color={BOT_TINTS[6]!}
				material="matte"
				onPickPreset={() => {}}
				onPickColor={() => {}}
				onPickMaterial={value => picks.push(value)}
				onRandom={() => {}}
			/>,
		);
		const row = pet.querySelector(".gui-bot-look-material");
		expect(row).toBeTruthy();
		const buttons = [...(row?.querySelectorAll("button") ?? [])];
		expect(buttons.map(button => button.textContent?.trim())).toEqual([
			"Plane",
			"Matte",
			"Metallic",
			"Fluffy",
			"Bead",
		]);
		const fluffy = buttons.find(button => button.textContent?.trim() === "Fluffy");
		await act(async () => fluffy?.click());
		await flush(2);
		expect(picks).toEqual(["fluffy"]);

		const hex = await mount(
			<BotAppearancePicker
				preset="hex"
				seed="hagen"
				color={BOT_TINTS[6]!}
				onPickPreset={() => {}}
				onPickColor={() => {}}
				onPickMaterial={() => {}}
				onRandom={() => {}}
			/>,
		);
		expect(hex.querySelector(".gui-bot-look-material") === null).toBe(true);
	});

	it("shows the apply-to-others button with its count and fires it (#W204)", async () => {
		let applied = 0;
		const container = await mount(
			<BotAppearancePicker
				preset="pet"
				seed="hagen"
				color={BOT_TINTS[6]!}
				batchCount={3}
				onPickPreset={() => {}}
				onPickColor={() => {}}
				onApplyToOthers={() => {
					applied++;
				}}
				onRandom={() => {}}
			/>,
		);
		const button = container.querySelector<HTMLButtonElement>("[data-bot-look-apply-others]");
		expect(button).toBeTruthy();
		expect(button?.textContent).toContain("(3)");
		await act(async () => button?.click());
		await flush(2);
		expect(applied).toBe(1);
	});

	it("styles the reused ColorPickerPanel with the latest liquid-glass tokens", () => {
		const css = readFileSync(resolve(import.meta.dir, "../src/styles/gui-settings.css"), "utf8");
		const start = css.indexOf("/* ── Accent color picker");
		const end = css.indexOf(".gui-range {");
		expect(start).toBeGreaterThan(0);
		expect(end).toBeGreaterThan(start);
		const block = css.slice(start, end);
		for (const token of [
			"--glass-hairline-strong",
			"--glass-hairline",
			"--glass-rim-hi",
			"--glass-rim-lo",
			"--glass-float-bg",
			"--glass-hover-strong",
		]) {
			expect(block).toContain(token);
		}
		// Inner controls no longer use the pre-glass border ladder.
		expect(block).not.toContain("var(--border-strong)");
		// A second card must not be painted on the panel root — the L2 shell
		// (.gui-menu-popup) already owns the frosted surface.
		const root = block.slice(block.indexOf(".gui-color-picker {"), block.indexOf(".gui-cp-field {"));
		expect(root).not.toContain("--glass-float-bg");
		expect(root).not.toContain("backdrop-filter");
	});
});
