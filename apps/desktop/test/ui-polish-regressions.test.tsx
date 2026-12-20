import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { BOT_TINTS } from "@musepi/client-core/src/lib/bot-tints";
import { BotAppearancePicker } from "@musepi/client-ui-agents/src/client/appearance";
import { RightRail } from "@musepi/client-ui-layout/src/client/RightRail";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const mounted = new Set<Root>();

async function flush(frames = 3): Promise<void> {
	await act(async () => {
		for (let i = 0; i < frames; i++) await Bun.sleep(10);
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

describe("UI polish regressions", () => {
	it("strips corner badges and raises flying bot faces above tiles during pin transition", () => {
		const css = readFileSync(resolve(import.meta.dir, "../src/styles/gui-side-panel.css"), "utf8");
		expect(css).toContain("html.gui-vt-bot-pin [data-bot-face] .gui-agent-avatar-badge");
		expect(css).toContain("opacity: 0 !important;");
		expect(css).toContain("view-transition-class: bot-face-flight;");
		expect(css).toContain("::view-transition-group(.bot-face-flight)");
		expect(css).toContain("::view-transition-group(bot-tiles-zone)");
	});

	it("keeps composer bot mention capsules optically centered with zero baseline strut", () => {
		const css = readFileSync(resolve(import.meta.dir, "../src/styles/gui-composer.css"), "utf8");
		const start = css.indexOf(".gui-ta-ref--bot {");
		const end = css.indexOf(".gui-at-bot-avatar {");
		expect(start).toBeGreaterThan(0);
		expect(end).toBeGreaterThan(start);
		const block = css.slice(start, end);
		expect(block).toContain("align-items: center;");
		expect(block).toContain(".gui-ta-ref--bot .gui-ta-ref-label");
		expect(block).toContain(".gui-ta-ref-avatar > .gui-agent-avatar");
		expect(block).toContain("line-height: 0;");
	});

	it("gates face-ink and default-mood controls strictly to presets that support them", async () => {
		const aora = await mount(
			<BotAppearancePicker
				preset="aora"
				style="blob"
				seed="xiaozi"
				color={BOT_TINTS[0]!}
				onPickPreset={() => {}}
				onPickColor={() => {}}
				onPickFaceColor={() => {}}
				onPickMood={() => {}}
				onRandom={() => {}}
			/>,
		);
		expect(aora.querySelector(".gui-bot-look-facecolor")).toBeNull();
		expect(aora.querySelector(".gui-bot-look-mood")).not.toBeNull();

		const pixel = await mount(
			<BotAppearancePicker
				preset="pixel"
				style="cat"
				seed="xiaozi"
				color={BOT_TINTS[0]!}
				onPickPreset={() => {}}
				onPickColor={() => {}}
				onPickFaceColor={() => {}}
				onPickMood={() => {}}
				onRandom={() => {}}
			/>,
		);
		expect(pixel.querySelector(".gui-bot-look-facecolor")).toBeNull();
		expect(pixel.querySelector(".gui-bot-look-mood")).toBeNull();

		const pet = await mount(
			<BotAppearancePicker
				preset="pet"
				style="sphere"
				seed="xiaozi"
				color={BOT_TINTS[0]!}
				onPickPreset={() => {}}
				onPickColor={() => {}}
				onPickFaceColor={() => {}}
				onPickMood={() => {}}
				onRandom={() => {}}
			/>,
		);
		expect(pet.querySelector(".gui-bot-look-facecolor")).not.toBeNull();
		expect(pet.querySelector(".gui-bot-look-mood")).not.toBeNull();
	});

	it("places collapse toggle first and terminal toggle second at the top of RightRail, and pins right-panel VT geometry", async () => {
		const container = await mount(
			<RightRail
				rpc={null}
				rightPanelOpen={true}
				terminalOpen={false}
				onSelect={() => {}}
				onToggleRightPanel={() => {}}
				onToggleTerminal={() => {}}
			/>,
		);
		const topButtons = [...container.querySelectorAll<HTMLButtonElement>(".gui-right-rail-top > button")];
		expect(topButtons).toHaveLength(2);
		expect(topButtons[0]?.classList.contains("gui-right-rail-collapse")).toBe(true);
		expect(topButtons[1]?.getAttribute("aria-pressed")).toBe("false");

		// First button in the entire rail must be the collapse/expand button.
		const firstRailBtn = container.querySelector<HTMLButtonElement>(".gui-right-rail button");
		expect(firstRailBtn).toBe(topButtons[0]);

		const chatCss = readFileSync(resolve(import.meta.dir, "../src/styles/gui-chat.css"), "utf8");
		const vtIdx = chatCss.indexOf("::view-transition-group(gui-right-panel-surface) {");
		expect(vtIdx).toBeGreaterThan(0);
		const vtBlock = chatCss.slice(vtIdx, vtIdx + 360);
		expect(vtBlock).toContain("top: var(--gui-vt-surface-top, auto) !important;");
		expect(vtBlock).toContain("left: var(--gui-vt-surface-left, auto) !important;");
		expect(vtBlock).toContain("width: var(--gui-vt-surface-w, auto) !important;");
		expect(vtBlock).toContain("height: var(--gui-vt-surface-h, auto) !important;");
	});
});
