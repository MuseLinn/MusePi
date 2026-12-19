import "./happy-dom-shim";
import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { getLocaleSnapshot, setLocale, t } from "@musepi/client-core";
import { resolveModeDescription } from "@musepi/client-core/src/lib/mode-label";
import { HeroComposer } from "@musepi/client-ui-composer/src/composer/HeroComposer";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { RpcClient } from "../src/lib/rpc";

/**
 * The creator mode has ONE Chinese name across the product.
 *
 * The mode's own preset text says 创造模式 (`presets/resolve.ts`,
 * `commands.presetCreatorName`), so every surface that names the mode must say
 * the same word. The empty-state chip and the picker both read
 * `resolveModeLabel` → i18n `mode creator`; the labelling table also carries
 * `general.modeCreator`. A regression here is visible to the user as the chip
 * disagreeing with the preset itself, so the assertion is on RENDERED text —
 * a key existing with any string would pass a key-set parity test.
 */

const roots = new Set<Root>();
const previousLocale = getLocaleSnapshot();

setLocale("zh-CN");

afterAll(() => setLocale(previousLocale));

afterEach(async () => {
	for (const root of roots) await act(async () => root.unmount());
	roots.clear();
	document.body.innerHTML = "";
});

const rpc = {
	request: async (method: string) => (method === "settings.get" ? {} : null),
	addEventListener: () => () => {},
} as unknown as RpcClient;

const MODES = [
	{ id: "work", label: "Work" },
	{ id: "creator", label: "Creator" },
];

const ALL_MODES = [
	{ id: "work", label: "Work" },
	{ id: "chat", label: "Chat" },
	{ id: "creator", label: "Creator" },
	{ id: "design", label: "Design" },
	{ id: "minimal", label: "Minimal" },
	{ id: "ptc", label: "PTC" },
];

async function mountPreset(modes: typeof MODES, preset: string): Promise<HTMLElement> {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	roots.add(root);
	await act(async () =>
		root.render(
			<HeroComposer
				onSubmit={() => {}}
				rpc={rpc}
				modes={modes}
				agentPreset={preset}
				onModeChange={() => {}}
				onProject={() => {}}
			/>,
		),
	);
	await act(async () => Bun.sleep(60));
	return container;
}

async function mountCreator(): Promise<HTMLElement> {
	return mountPreset(MODES, "creator");
}

function presetChip(container: HTMLElement, name: string): HTMLElement | null {
	return (
		[...container.querySelectorAll<HTMLElement>(".gui-project-chip")].find(node =>
			(node.textContent ?? "").includes(name),
		) ?? null
	);
}

function chipSvgPaths(chip: HTMLElement): string[] {
	return [...chip.querySelectorAll("svg path")].map(path => path.getAttribute("d") ?? "");
}

describe("creator mode naming", () => {
	it("the empty-state chip renders 创造模式, the same word the preset uses", async () => {
		const container = await mountCreator();
		const chip = container.querySelector(".gui-project-chip");
		expect(chip === null).toBe(false);
		const texts = [...container.querySelectorAll(".gui-project-chip")].map(node => node.textContent ?? "");
		expect(texts.some(text => text.includes("创造模式"))).toBe(true);
		expect(texts.some(text => text.includes("创作模式"))).toBe(false);
	});

	it("the i18n label and the mode's own name are one word", () => {
		expect(t("general.modeCreator")).toBe("创造模式");
		expect(t("mode creator")).toBe("创造模式");
	});
});

describe("ptc/minimal preset naming, descriptions and icons", () => {
	it("ptc and minimal have zh names and one-line descriptions in the picker", () => {
		expect(t("general.modePtc")).toBe("PTC 模式");
		expect(t("general.modeMinimal")).toBe("极简模式");
		expect(t("mode ptc")).toBe("PTC 模式");
		expect(t("mode minimal")).toBe("极简模式");
		expect(resolveModeDescription("ptc")).toContain("run_code");
		expect(resolveModeDescription("minimal")).toContain("只读看图");
	});

	it("every preset row carries a glyph + description, and chip glyphs differ per preset", async () => {
		const ptcContainer = await mountPreset(ALL_MODES, "ptc");
		const chip = presetChip(ptcContainer, "PTC 模式");
		expect(chip === null).toBe(false);
		expect(chip?.querySelector("svg") === null).toBe(false);
		const ptcPaths = chipSvgPaths(chip as HTMLElement);
		expect(ptcPaths.length > 0).toBe(true);

		await act(async () => chip?.click());
		await act(async () => Bun.sleep(60));
		const items = [...document.querySelectorAll<HTMLElement>(".gui-view-opt")];
		const byText = (text: string) => items.find(item => (item.textContent ?? "").includes(text));
		expect(byText("PTC 模式")?.textContent ?? "").toContain("run_code");
		expect(byText("极简模式")?.textContent ?? "").toContain("只读看图");
		for (const name of ["工作模式", "对话模式", "创造模式", "设计模式", "极简模式", "PTC 模式"]) {
			expect(byText(name)?.querySelector("svg") === null).toBe(false);
		}

		const chatContainer = await mountPreset(ALL_MODES, "chat");
		const chatChip = presetChip(chatContainer, "对话模式");
		expect(chatChip === null).toBe(false);
		expect(chipSvgPaths(chatChip as HTMLElement).join("|")).not.toBe(ptcPaths.join("|"));
	});
});
