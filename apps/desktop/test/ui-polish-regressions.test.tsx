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

	it("keeps header liquid-glass controls clickable in gui-window-drag.css", () => {
		const dragCss = readFileSync(resolve(import.meta.dir, "../src/styles/gui-window-drag.css"), "utf8").replace(
			/\/\*[\s\S]*?\*\//g,
			"",
		);
		// Decorative frost/warp spans must NEVER declare -webkit-app-region: drag
		// because Chromium's DraggableRegions ignores overflow:hidden and paints
		// an unclipped drag rect over the button and its left neighbor.
		expect(dragCss).not.toMatch(/\.gui-liquid-glass-(?:frost|warp)[^{]*\{[^}]*-webkit-app-region:\s*drag/s);
		// Non-button liquid-glass wrapper `.gui-openin-capsule` must opt out of drag.
		expect(dragCss).toMatch(/\.gui-openin-capsule[^{]*\{[^}]*-webkit-app-region:\s*no-drag/s);
	});

	it("interrupts and reverses animateSurfaceClip mid-flight from the live frame", async () => {
		const { animateSurfaceClip } = await import("@musepi/client-core/src/lib/view-transition");
		const surface = document.createElement("div");
		const anchor = document.createElement("button");
		document.body.append(surface, anchor);
		surface.getBoundingClientRect = () =>
			({ top: 50, left: 60, right: 300, bottom: 650, width: 240, height: 600, x: 60, y: 50, toJSON: () => ({}) }) as DOMRect;
		anchor.getBoundingClientRect = () =>
			({ top: 70, left: 70, right: 96, bottom: 96, width: 26, height: 26, x: 70, y: 70, toJSON: () => ({}) }) as DOMRect;

		interface FakeAnim {
			keyframes: Array<{ clipPath: string }>;
			options: KeyframeAnimationOptions;
			cancelled: boolean;
			progress: number;
			resolve: () => void;
			reject: (err: Error) => void;
			finished: Promise<void>;
			cancel: () => void;
			effect: { getComputedTiming: () => { progress: number } };
		}
		const anims: FakeAnim[] = [];
		surface.animate = ((keyframes: Keyframe[] | PropertyIndexedKeyframes | null, options?: number | KeyframeAnimationOptions) => {
			let resolve!: () => void;
			let reject!: (err: Error) => void;
			const finished = new Promise<void>((res, rej) => {
				resolve = res;
				reject = rej;
			});
			const record: FakeAnim = {
				keyframes: (keyframes as Array<{ clipPath: string }>) ?? [],
				options: (typeof options === "object" ? options : {}) ?? {},
				cancelled: false,
				progress: 0.5,
				resolve,
				reject,
				finished,
				cancel() {
					this.cancelled = true;
					reject(new Error("cancelled"));
				},
				effect: {
					getComputedTiming: () => ({ progress: record.progress }),
				},
			};
			anims.push(record);
			return record as unknown as Animation;
		}) as typeof surface.animate;

		let collapsed = false;
		// 1. Start collapsing from open -> anchor (update deferred until finish)
		animateSurfaceClip(
			surface,
			anchor,
			() => {
				collapsed = true;
			},
			{ direction: "to-anchor" },
		);
		expect(anims).toHaveLength(1);
		expect(collapsed).toBe(false);
		expect(anims[0]!.keyframes[0]!.clipPath).toBe("inset(0.00px 0.00px 0.00px 0.00px round 0.00px)");
		expect(anims[0]!.keyframes[1]!.clipPath).toBe("inset(20.00px 204.00px 554.00px 10.00px round 0.00px)");

		// 2. Interrupt at 50% progress -> expand back to open
		anims[0]!.progress = 0.5;
		const expandRun = animateSurfaceClip(
			surface,
			anchor,
			() => {
				collapsed = false;
			},
			{ direction: "from-anchor" },
		);
		expect(anims[0]!.cancelled).toBe(true);
		expect(anims).toHaveLength(2);
		// Must start from exact 50% interpolated insets, NOT from the full anchor rect!
		expect(anims[1]!.keyframes[0]!.clipPath).toBe("inset(10.00px 102.00px 277.00px 5.00px round 0.00px)");
		expect(anims[1]!.keyframes[1]!.clipPath).toBe("inset(0.00px 0.00px 0.00px 0.00px round 0.00px)");
		// Reversal duration is shortened proportionally to the 50% travel distance
		expect(Number(anims[1]!.options.duration)).toBeLessThan(Number(anims[0]!.options.duration));

		// Finish expand cleanly
		anims[1]!.resolve();
		await expandRun.finished;
		expect(collapsed).toBe(false);

		// 3. Collapse again and let it finish -> commits collapsed = true
		const collapseRun = animateSurfaceClip(
			surface,
			anchor,
			() => {
				collapsed = true;
			},
			{ direction: "to-anchor" },
		);
		expect(collapsed).toBe(false);
		anims[2]!.resolve();
		await collapseRun.finished;
		expect(collapsed).toBe(true);

		surface.remove();
		anchor.remove();
	});

	it("preserves avatar-island shared-element transition when opening/closing the right panel", async () => {
		const { animateSurfaceClip, cancelSurfaceClip } = await import("@musepi/client-core/src/lib/view-transition");
		const surface = document.createElement("div");
		const anchor = document.createElement("button");
		document.body.append(surface, anchor);
		surface.getBoundingClientRect = () =>
			({ top: 50, left: 60, right: 300, bottom: 650, width: 240, height: 600, x: 60, y: 50, toJSON: () => ({}) }) as DOMRect;
		anchor.getBoundingClientRect = () =>
			({ top: 70, left: 70, right: 96, bottom: 96, width: 26, height: 26, x: 70, y: 70, toJSON: () => ({}) }) as DOMRect;

		let cancelled = false;
		surface.animate = (() =>
			({
				finished: new Promise<void>(() => {}),
				cancel() {
					cancelled = true;
				},
				effect: { getComputedTiming: () => ({ progress: 0.3 }) },
			}) as unknown as Animation) as typeof surface.animate;

		animateSurfaceClip(surface, anchor, () => {}, { direction: "to-anchor" });
		expect(surface.style.willChange).toBe("clip-path");
		expect(surface.style.pointerEvents).toBe("none");

		cancelSurfaceClip(surface);
		expect(cancelled).toBe(true);
		expect(surface.style.willChange).toBe("");
		expect(surface.style.pointerEvents).toBe("");
		expect(surface.style.clipPath).toBe("");
		surface.remove();
		anchor.remove();

		const appTsx = readFileSync(resolve(import.meta.dir, "../src/app.tsx"), "utf8");
		expect(appTsx).toContain('document.documentElement.classList.contains("gui-vt-agent-island")');
		expect(appTsx).toContain("cancelSurfaceClip(surface)");

		const chatCss = readFileSync(resolve(import.meta.dir, "../src/styles/gui-chat.css"), "utf8");
		expect(chatCss).toContain("html.gui-vt-agent-island .gui-agent-info-head > .gui-agent-avatar.gui-bot-settings-face--pop");
		expect(chatCss).toContain("::view-transition-image-pair(agent-island-surface)");
	});
});
