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
			({
				top: 50,
				left: 60,
				right: 300,
				bottom: 650,
				width: 240,
				height: 600,
				x: 60,
				y: 50,
				toJSON: () => ({}),
			}) as DOMRect;
		anchor.getBoundingClientRect = () =>
			({
				top: 70,
				left: 70,
				right: 96,
				bottom: 96,
				width: 26,
				height: 26,
				x: 70,
				y: 70,
				toJSON: () => ({}),
			}) as DOMRect;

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
		surface.animate = ((
			keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
			options?: number | KeyframeAnimationOptions,
		) => {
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
			({
				top: 50,
				left: 60,
				right: 300,
				bottom: 650,
				width: 240,
				height: 600,
				x: 60,
				y: 50,
				toJSON: () => ({}),
			}) as DOMRect;
		anchor.getBoundingClientRect = () =>
			({
				top: 70,
				left: 70,
				right: 96,
				bottom: 96,
				width: 26,
				height: 26,
				x: 70,
				y: 70,
				toJSON: () => ({}),
			}) as DOMRect;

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
		expect(appTsx).toContain("cancelSurfaceClip(resolveSurface())");

		const chatCss = readFileSync(resolve(import.meta.dir, "../src/styles/gui-chat.css"), "utf8");
		expect(chatCss).toContain(
			"html.gui-vt-agent-island .gui-agent-info-head > .gui-agent-avatar.gui-bot-settings-face--pop",
		);
		expect(chatCss).toContain("::view-transition-image-pair(agent-island-surface)");
	});

	it("animates lazily-mounted right panel on first open and capsule-width left sidebar panels", async () => {
		const { animateSurfaceClip } = await import("@musepi/client-core/src/lib/view-transition");

		// 1) Lazily mounted right panel with external right-rail collapse anchor
		let mountedSurface: HTMLDivElement | null = null;
		const rightAnchor = document.createElement("button");
		document.body.append(rightAnchor);
		rightAnchor.getBoundingClientRect = () =>
			({
				top: 64,
				left: 1136,
				right: 1164,
				bottom: 92,
				width: 28,
				height: 28,
				x: 1136,
				y: 64,
				toJSON: () => ({}),
			}) as DOMRect;

		const recordedRightKeyframes: Keyframe[][] = [];
		animateSurfaceClip(
			() => mountedSurface,
			() => rightAnchor,
			() => {
				mountedSurface = document.createElement("div");
				document.body.append(mountedSurface);
				mountedSurface.getBoundingClientRect = () =>
					({
						top: 56,
						left: 816,
						right: 1120,
						bottom: 720,
						width: 304,
						height: 664,
						x: 816,
						y: 56,
						toJSON: () => ({}),
					}) as DOMRect;
				mountedSurface.animate = ((keyframes: Keyframe[]) => {
					recordedRightKeyframes.push(keyframes);
					return {
						finished: new Promise<void>(() => {}),
						cancel() {},
						effect: { getComputedTiming: () => ({ progress: 0.5 }) },
					} as unknown as Animation;
				}) as typeof mountedSurface.animate;
			},
			{ direction: "from-anchor" },
		);

		expect(recordedRightKeyframes).toHaveLength(1);
		// External anchor left (1136 - 816 = 320) must clamp to surface width (304px)
		expect(String(recordedRightKeyframes[0]![0]!.clipPath)).toContain("304.00px");
		expect(String(recordedRightKeyframes[0]![1]!.clipPath)).toBe("inset(0.00px 0.00px 0.00px 0.00px round 0.00px)");
		mountedSurface?.remove();
		rightAnchor.remove();

		// 2) Capsule-width left sidebar (e.g. Bot list) collapsing 256px -> 56px
		const sideSurface = document.createElement("aside");
		document.body.append(sideSurface);
		sideSurface.getBoundingClientRect = () =>
			({
				top: 56,
				left: 60,
				right: 316,
				bottom: 720,
				width: 256,
				height: 664,
				x: 60,
				y: 56,
				toJSON: () => ({}),
			}) as DOMRect;
		const recordedSideKeyframes: Keyframe[][] = [];
		sideSurface.animate = ((keyframes: Keyframe[]) => {
			recordedSideKeyframes.push(keyframes);
			return {
				finished: new Promise<void>(() => {}),
				cancel() {},
				effect: { getComputedTiming: () => ({ progress: 0.5 }) },
			} as unknown as Animation;
		}) as typeof sideSurface.animate;

		animateSurfaceClip(sideSurface, null, () => {}, {
			direction: "to-anchor",
			collapsedWidth: 56,
			collapsedEdge: "left",
		});
		expect(recordedSideKeyframes).toHaveLength(1);
		expect(String(recordedSideKeyframes[0]![0]!.clipPath)).toBe("inset(0.00px 0.00px 0.00px 0.00px round 0.00px)");
		expect(String(recordedSideKeyframes[0]![1]!.clipPath)).toBe("inset(0.00px 200.00px 0.00px 0.00px round 0.00px)");
		sideSurface.remove();
	});

	it("keeps side-question panel and extension tabs free of negative-margin and nested-scroll overflow", () => {
		const miscCss = readFileSync(resolve(import.meta.dir, "../src/styles/gui-misc.css"), "utf8");
		const btwPanelRule = miscCss.match(/\.gui-btw-panel \{([^}]*)\}/)?.[1] ?? "";
		expect(btwPanelRule).not.toBe("");
		expect(btwPanelRule).not.toContain("margin: -10px -12px");
		expect(btwPanelRule).toContain("min-width: 0");
		expect(btwPanelRule).toContain("max-width: 100%");

		const contextPanelTsx = readFileSync(
			resolve(import.meta.dir, "../../../packages/client/ui-panel/src/client/ContextPanel.tsx"),
			"utf8",
		);
		expect(contextPanelTsx).toContain("gui-pane-ext-host");
		expect(contextPanelTsx).not.toContain('<FadeScroll className="h-full overflow-y-auto">');
	});

	it("keeps top-left header menu and capsules no-drag without oversampled liquid-glass", () => {
		const headerTsx = readFileSync(
			resolve(import.meta.dir, "../../../packages/client/ui-layout/src/client/GuiHeader.tsx"),
			"utf8",
		);
		expect(headerTsx).toContain('<div className="gui-header-menu" data-gui-window-drag="off"');
		expect(headerTsx).not.toContain("gui-header-command gui-liquid-glass");
		expect(headerTsx).not.toContain("gui-openin-capsule gui-liquid-glass");

		const dragCss = readFileSync(resolve(import.meta.dir, "../src/styles/gui-window-drag.css"), "utf8");
		expect(dragCss).toContain(".gui-header-menu,");
		expect(dragCss).toContain(".gui-instance,");
		expect(dragCss).toContain(".gui-header-command,");

		// `.gui-header` owns the stacking context of `.gui-header-menu`, so EVERY
		// `.gui-header` rule declaring `z-index` (especially the last one in cascade
		// order) must stay strictly above `.gui-side-keeper` (z-index 10).
		const chatCss = readFileSync(resolve(import.meta.dir, "../src/styles/gui-chat.css"), "utf8");
		const settingsCss = readFileSync(resolve(import.meta.dir, "../src/styles/gui-settings.css"), "utf8");
		const headerZMatches = [...chatCss.matchAll(/\.gui-header \{[^}]*z-index:\s*(\d+)/g)].map(m => Number(m[1]));
		expect(headerZMatches.length).toBeGreaterThan(0);
		const effectiveHeaderZ = headerZMatches[headerZMatches.length - 1]!;
		const keeperZ = Number(
			settingsCss.match(
				/\.gui-side-keeper\[data-panel\]:not\(\[data-peek="true"\]\) \{[^}]*z-index:\s*(\d+)/,
			)?.[1] ?? "0",
		);
		expect(effectiveHeaderZ).toBeGreaterThan(keeperZ);
		for (const z of headerZMatches) {
			expect(z).toBeGreaterThan(keeperZ);
		}
	});

	it("keeps Tier-1 rail collapse transitions smooth and Tier-2 sidebar anchored to its top-left toggle", () => {
		const chromeCss = readFileSync(resolve(import.meta.dir, "../src/styles/gui-chrome.css"), "utf8");
		expect(chromeCss).toContain("transition: width var(--duration-one-take) var(--ease-one-take);");
		expect(chromeCss).not.toContain("html.gui-vt-rail-collapse");
		expect(chromeCss).not.toContain(".gui-rail:not(.gui-rail--wide) .gui-rail-label {\n\tdisplay: none;");

		const appTsx = readFileSync(resolve(import.meta.dir, "../src/app.tsx"), "utf8");
		const morphSideBlock = appTsx.match(/const morphSideCollapsed = useCallback[\s\S]*?\[[\s\S]*?\);/)?.[0] ?? "";
		expect(morphSideBlock).toContain('direction: next ? "to-anchor" : "from-anchor"');
		expect(morphSideBlock).not.toContain("collapsedEdge:");
	});

	it("parses minified CSS seconds (.28s) to 280ms in oneTakeMotion", async () => {
		const { oneTakeMotion, parseCssDurationMs } =
			await import("../../../packages/client/motion/src/client/motion-tokens");
		expect(parseCssDurationMs(".28s", 280)).toBe(280);
		expect(parseCssDurationMs("0.32s", 280)).toBe(320);
		expect(parseCssDurationMs("280ms", 280)).toBe(280);
		expect(parseCssDurationMs("", 280)).toBe(280);

		const prev = document.documentElement.style.getPropertyValue("--duration-one-take");
		document.documentElement.style.setProperty("--duration-one-take", ".28s");
		try {
			expect(oneTakeMotion().durationMs).toBe(280);
		} finally {
			if (prev) document.documentElement.style.setProperty("--duration-one-take", prev);
			else document.documentElement.style.removeProperty("--duration-one-take");
		}
	});

	it("keeps hover-peek margin stable and synchronizes main-view width on left/right panel fold", async () => {
		const chatCss = readFileSync(resolve(import.meta.dir, "../src/styles/gui-chat.css"), "utf8");
		expect(chatCss).toContain(".gui-main:has(.gui-side-keeper--peek) .gui-chat-surface");

		const { animateSurfaceClip } = await import("../../../packages/client/motion/src/client/view-transition");

		// 1) Left sidebar keeper width sync + mid-flight reversal
		const keeper = document.createElement("div");
		const leftSurface = document.createElement("aside");
		const leftAnchor = document.createElement("button");
		keeper.append(leftAnchor, leftSurface);
		document.body.append(keeper);
		keeper.getBoundingClientRect = () =>
			({
				top: 0,
				left: 60,
				right: 324,
				bottom: 720,
				width: 264,
				height: 720,
				x: 60,
				y: 0,
				toJSON: () => ({}),
			}) as DOMRect;
		leftSurface.getBoundingClientRect = () =>
			({
				top: 56,
				left: 68,
				right: 324,
				bottom: 704,
				width: 256,
				height: 648,
				x: 68,
				y: 56,
				toJSON: () => ({}),
			}) as DOMRect;
		leftAnchor.getBoundingClientRect = () =>
			({
				top: 64,
				left: 76,
				right: 102,
				bottom: 90,
				width: 26,
				height: 26,
				x: 76,
				y: 64,
				toJSON: () => ({}),
			}) as DOMRect;

		const keeperFrames: Keyframe[][] = [];
		let keeperCancels = 0;
		keeper.animate = ((keyframes: Keyframe[]) => {
			keeperFrames.push(keyframes);
			return {
				finished: new Promise<void>(() => {}),
				cancel() {
					keeperCancels += 1;
				},
				effect: { getComputedTiming: () => ({ progress: 0.5 }) },
			} as unknown as Animation;
		}) as typeof keeper.animate;
		leftSurface.animate = ((_keyframes: Keyframe[]) =>
			({
				finished: new Promise<void>(() => {}),
				cancel() {},
				effect: { getComputedTiming: () => ({ progress: 0.5 }) },
			}) as unknown as Animation) as typeof leftSurface.animate;

		animateSurfaceClip(leftSurface, leftAnchor, () => {}, {
			direction: "to-anchor",
			layoutSync: { mode: "width", target: keeper },
		});
		expect(keeperFrames).toHaveLength(1);
		expect(keeperFrames[0]).toEqual([{ width: "264.00px" }, { width: "0.00px" }]);

		// Reverse mid-flight: cancels the running keeper animation and animates back to 264px
		animateSurfaceClip(leftSurface, leftAnchor, () => {}, {
			direction: "from-anchor",
			layoutSync: { mode: "width", target: keeper },
		});
		expect(keeperCancels).toBeGreaterThanOrEqual(1);
		expect(keeperFrames).toHaveLength(2);
		expect(keeperFrames[1]![1]).toEqual({ width: "264.00px" });
		keeper.remove();

		// 2) Right panel margin-left sync keeps card box fixed while flex footprint animates to 0px
		const rightSurface = document.createElement("aside");
		const rightAnchor = document.createElement("button");
		rightSurface.style.marginLeft = "8px";
		rightSurface.style.marginRight = "8px";
		document.body.append(rightSurface, rightAnchor);
		rightSurface.getBoundingClientRect = () =>
			({
				top: 56,
				left: 900,
				right: 1220,
				bottom: 704,
				width: 320,
				height: 648,
				x: 900,
				y: 56,
				toJSON: () => ({}),
			}) as DOMRect;
		rightAnchor.getBoundingClientRect = () =>
			({
				top: 64,
				left: 1228,
				right: 1254,
				bottom: 90,
				width: 26,
				height: 26,
				x: 1228,
				y: 64,
				toJSON: () => ({}),
			}) as DOMRect;

		const rightFrames: Keyframe[][] = [];
		rightSurface.animate = ((keyframes: Keyframe[]) => {
			rightFrames.push(keyframes);
			return {
				finished: new Promise<void>(() => {}),
				cancel() {},
				effect: { getComputedTiming: () => ({ progress: 0.5 }) },
			} as unknown as Animation;
		}) as typeof rightSurface.animate;

		animateSurfaceClip(rightSurface, rightAnchor, () => {}, {
			direction: "to-anchor",
			layoutSync: { mode: "margin-left" },
		});
		// Call 0 is clip-path, call 1 is synchronized margin-left (8px -> -(320+8) = -328px)
		expect(rightFrames).toHaveLength(2);
		expect(rightFrames[1]).toEqual([{ marginLeft: "8.00px" }, { marginLeft: "-328.00px" }]);
		rightSurface.remove();
		rightAnchor.remove();
	});

	it("anchors command palette pointer-light to the card, aligns palette/dialog chrome and win32 scrims, only scrolls on keyboard nav, and idle-mounts right panel shell", () => {
		const settingsCss = readFileSync(resolve(import.meta.dir, "../src/styles/gui-settings.css"), "utf8");
		const paletteBlock = settingsCss.match(/\.gui-palette \{[\s\S]*?\n\}/)?.[0] ?? "";
		expect(paletteBlock).toContain("position: relative;");
		expect(paletteBlock).toContain("border: 1px solid var(--glass-border);");
		expect(paletteBlock).toContain("box-shadow: var(--glass-shadow);");

		const fallbackCss = readFileSync(
			resolve(import.meta.dir, "../../../packages/client-core/src/styles/overlay-fallback.css"),
			"utf8",
		);
		expect(fallbackCss).toMatch(
			/\[data-platform="win32"\] :is\([^)]*\.gui-dialog-backdrop[^)]*\.gui-palette-backdrop[^)]*\)\s*\{\s*background-color: color-mix/,
		);

		const scrollEdgeCss = readFileSync(
			resolve(import.meta.dir, "../../../packages/client/ui-primitives/src/client/ScrollEdgeBlur.css"),
			"utf8",
		);
		const scrollFrameBlock = scrollEdgeCss.match(/\.gui-scroll-frame \{[\s\S]*?\n\}/)?.[0] ?? "";
		expect(scrollFrameBlock).toContain("isolation: isolate;");

		const ptrCss = readFileSync(resolve(import.meta.dir, "../src/styles/gui-pointer-light.css"), "utf8");
		expect(ptrCss).toContain("z-index: 20;");

		const paletteTsx = readFileSync(
			resolve(import.meta.dir, "../src/plugins/settings-shell/CommandPalette.tsx"),
			"utf8",
		);
		expect(paletteTsx).toContain("Segmented");
		expect(paletteTsx).toContain("useSlidingThumb");
		expect(paletteTsx).toContain("if (!scrollActiveIntoViewRef.current) return;");
		expect(paletteTsx).toContain("if (active === 0) {\n\t\t\tlist.scrollTop = 0;");

		const chatViewTsx = readFileSync(
			resolve(import.meta.dir, "../../../packages/client/ui-conversation/src/client/ChatView.tsx"),
			"utf8",
		);
		expect(chatViewTsx).toContain("requestIdleCallback");
		expect(chatViewTsx).toContain("setPanelShellMounted(true)");
	});
});
