import "./happy-dom-shim";
import { afterEach, describe, expect, it, vi } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
	applySnowShakeImpulse,
	baseSnowThickness,
	ComposerFrostCorners,
	ComposerSnowCap,
	createSnowCapSimulation,
	frostIntensityForLength,
	isSnowShakeKey,
	resizeSnowCapSimulation,
	shellTopEdgeY,
} from "@musepi/client-core/src/components/ComposerSnowOverlay";
import { ComposerFrame } from "@musepi/client-core/src/lib/composer-frame";
import { resolveSeason, seasonForDate, writeSeasonalEnabled, writeSeasonalMode } from "@musepi/client-ui-primitives";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const roots = new Set<Root>();

afterEach(async () => {
	vi.restoreAllMocks();
	for (const root of roots) await act(async () => root.unmount());
	roots.clear();
	document.body.innerHTML = "";
	document.head.innerHTML = "";
	document.documentElement.classList.remove("gui-motion-off");
	localStorage.clear();
});

function mountComposerStyles(): void {
	const sheet = document.createElement("style");
	sheet.textContent = [
		readFileSync(resolve(import.meta.dir, "../../../packages/client-core/src/styles/tokens.css"), "utf8"),
		readFileSync(resolve(import.meta.dir, "../../../packages/client-core/src/styles/liquid-glass.css"), "utf8"),
		readFileSync(resolve(import.meta.dir, "../src/styles/gui-composer.css"), "utf8"),
	].join("\n");
	document.head.appendChild(sheet);
}

describe("composer nested shell and snow overlay", () => {
	it("traces the rounded shell shoulders and tapers snow thickness at the corners", () => {
		const width = 640;
		const radius = 16;
		const baseTopY = 74;

		expect(shellTopEdgeY(width / 2, width, radius, baseTopY)).toBe(baseTopY);
		expect(shellTopEdgeY(0, width, radius, baseTopY)).toBeCloseTo(baseTopY + radius, 4);
		expect(shellTopEdgeY(width, width, radius, baseTopY)).toBeCloseTo(baseTopY + radius, 4);
		expect(shellTopEdgeY(8, width, radius, baseTopY)).toBeGreaterThan(baseTopY);

		expect(baseSnowThickness(0, width, radius)).toBe(0);
		expect(baseSnowThickness(width, width, radius)).toBe(0);
		const mid = baseSnowThickness(width / 2, width, radius);
		expect(mid).toBeGreaterThan(0.4);
		expect(mid).toBeLessThan(6);
	});

	it("mounts the concentric double-border shell with non-interactive frost and snow layers", async () => {
		mountComposerStyles();
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		roots.add(root);

		await act(async () =>
			root.render(
				<ComposerFrame
					hero
					attachments={[]}
					onRemoveAttachment={() => {}}
					onEditSketch={() => {}}
					footerLeft={<span>left</span>}
					footerRight={<span>right</span>}
				>
					<textarea />
				</ComposerFrame>,
			),
		);

		const shell = host.querySelector<HTMLElement>(".gui-composer-shell");
		const frame = host.querySelector<HTMLElement>(".gui-composer-frame");
		const snow = host.querySelector<HTMLElement>(".gui-composer-snow-canvas");
		const frost = host.querySelector<HTMLElement>(".gui-composer-frost");

		expect(shell !== null).toBe(true);
		expect(frame !== null).toBe(true);
		expect(snow !== null).toBe(true);
		expect(frost !== null).toBe(true);

		expect(getComputedStyle(shell!).paddingTop).toBe("4px");
		expect(getComputedStyle(shell!).borderRadius).toBe("16px");
		expect(getComputedStyle(frame!).borderRadius).toBe("12px");
		expect(getComputedStyle(frame!).overflow).toBe("hidden");
		expect(getComputedStyle(frost!).overflow).toBe("hidden");
		expect(getComputedStyle(frost!).pointerEvents).toBe("none");
		expect(getComputedStyle(snow!).pointerEvents).toBe("none");
		expect(snow!.getAttribute("aria-hidden")).toBe("true");
		expect(frost!.getAttribute("aria-hidden")).toBe("true");
	});

	it("omits snow and frost layers when snow is disabled", async () => {
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		roots.add(root);

		await act(async () =>
			root.render(
				<ComposerFrame
					snow={false}
					attachments={[]}
					onRemoveAttachment={() => {}}
					onEditSketch={() => {}}
					footerLeft={null}
					footerRight={null}
				>
					<textarea />
				</ComposerFrame>,
			),
		);

		expect(host.querySelector(".gui-composer-shell") !== null).toBe(true);
		expect(host.querySelector(".gui-composer-snow-canvas") === null).toBe(true);
		expect(host.querySelector(".gui-composer-frost") === null).toBe(true);
	});

	it("mounts the component tray as the glass pane and the inner card as a hairline", async () => {
		mountComposerStyles();
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		roots.add(root);

		await act(async () =>
			root.render(
				<ComposerFrame
					hero
					attachments={[]}
					onRemoveAttachment={() => {}}
					onEditSketch={() => {}}
					footerLeft={<span>left</span>}
					footerRight={<span>right</span>}
				>
					<textarea />
				</ComposerFrame>,
			),
		);

		const shell = host.querySelector<HTMLElement>(".gui-composer-shell");
		const frame = host.querySelector<HTMLElement>(".gui-composer-frame");
		// The tray floats over the page, so IT is the pane. The inner card is a
		// child of the tray: a backdrop-filter there would sample the tray's own
		// flat fill, so the material must not be repeated one level down (this
		// was the regression: the pane class moved in and the tray painted
		// nothing).
		expect(shell?.classList.contains("gui-liquid-glass")).toBe(true);
		expect(frame?.classList.contains("gui-liquid-glass")).toBe(false);
		// happy-dom reports an undeclared backdrop-filter as "", not "none".
		expect(getComputedStyle(frame!).backdropFilter).not.toContain("blur");
		expect(getComputedStyle(frame!).backdropFilter).not.toContain("url(");
	});

	it("keeps the header chips as fills on the tray instead of second panes", async () => {
		mountComposerStyles();
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		roots.add(root);

		await act(async () =>
			root.render(
				<ComposerFrame
					hero
					shellHeader={
						<div className="gui-project-row">
							<button type="button" className="gui-project-chip">
								project
							</button>
						</div>
					}
					attachments={[]}
					onRemoveAttachment={() => {}}
					onEditSketch={() => {}}
					footerLeft={null}
					footerRight={null}
				>
					<textarea />
				</ComposerFrame>,
			),
		);

		const chip = host.querySelector<HTMLElement>(".gui-composer-shell-head .gui-project-chip");
		expect(chip !== null).toBe(true);
		// A nested pane would put a displacement map on a child of an opaque box;
		// the chip wears the family's on-pane material — a tint step plus the
		// material's own edge (both lit bands, two dark sides) — while the tray
		// keeps the only glass.
		expect(chip?.classList.contains("gui-liquid-glass")).toBe(false);
		// happy-dom reports an undeclared backdrop-filter as "", not "none".
		expect(getComputedStyle(chip!).backdropFilter).not.toContain("blur");
		expect(getComputedStyle(chip!).backdropFilter).not.toContain("url(");
		const edge = getComputedStyle(chip!).boxShadow;
		expect(edge.match(/inset/g)?.length).toBe(5);
		expect(edge).toContain("inset 0 1px 0");
		expect(edge).toContain("inset 1px 0 0");
		expect(edge).toContain("inset -1px 0 0");
		expect(edge).toContain("inset 0 -1px 0");
		expect(getComputedStyle(chip!).backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
	});

	it("does not schedule particle animation frames when gui-motion-off is set", async () => {
		document.documentElement.classList.add("gui-motion-off");
		const rafSpy = vi.spyOn(window, "requestAnimationFrame");
		const origGetContext = HTMLCanvasElement.prototype.getContext;
		HTMLCanvasElement.prototype.getContext = (() => ({
			setTransform: () => {},
			clearRect: () => {},
			createRadialGradient: () => ({ addColorStop: () => {} }),
			fillRect: () => {},
			save: () => {},
			restore: () => {},
			beginPath: () => {},
			moveTo: () => {},
			lineTo: () => {},
			quadraticCurveTo: () => {},
			closePath: () => {},
			fill: () => {},
			stroke: () => {},
			arc: () => {},
		})) as unknown as typeof HTMLCanvasElement.prototype.getContext;

		try {
			const host = document.createElement("div");
			document.body.appendChild(host);
			const root = createRoot(host);
			roots.add(root);

			await act(async () =>
				root.render(
					<ComposerFrame
						attachments={[]}
						onRemoveAttachment={() => {}}
						onEditSketch={() => {}}
						footerLeft={null}
						footerRight={null}
					>
						<textarea />
					</ComposerFrame>,
				),
			);

			const textarea = host.querySelector("textarea")!;
			textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
			textarea.dispatchEvent(new Event("input", { bubbles: true }));

			expect(rafSpy).not.toHaveBeenCalled();
			expect(host.querySelector<HTMLElement>(".gui-composer-shell")!.style.transform).toBe("");
		} finally {
			HTMLCanvasElement.prototype.getContext = origGetContext;
		}
	});

	it("dislodges snow cap patches and spawns upward-bouncing flakes without shaking the shell", () => {
		const sim = createSnowCapSimulation(640, 16, 74);
		sim.accum.fill(1.5);
		sim.idleSeconds = 4;

		const spy = vi.spyOn(Math, "random").mockReturnValue(0.2);
		try {
			applySnowShakeImpulse(sim, 1);
		} finally {
			spy.mockRestore();
		}

		expect(sim.idleSeconds).toBe(0);
		expect(sim.shedFlakes.length).toBeGreaterThan(0);
		expect(Array.from(sim.capFill).some(v => v < 1)).toBe(true);
		expect(Array.from(sim.accum).some(v => v < 1.5)).toBe(true);
		for (const flake of sim.shedFlakes) {
			expect(flake.vy).toBeLessThan(0);
			expect(flake.maxLife).toBeGreaterThan(0);
		}

		expect(isSnowShakeKey({ key: "a" })).toBe(true);
		expect(isSnowShakeKey({ key: "Backspace" })).toBe(true);
		expect(isSnowShakeKey({ key: "Enter" })).toBe(true);
		expect(isSnowShakeKey({ key: "Process", isComposing: true })).toBe(true);
		expect(isSnowShakeKey({ key: "a", ctrlKey: true })).toBe(false);
		expect(isSnowShakeKey({ key: "k", metaKey: true })).toBe(false);
		expect(isSnowShakeKey({ key: "Escape" })).toBe(false);
	});

	it("scales frost intensity inversely with composer text length", () => {
		expect(frostIntensityForLength(0)).toBe(1);
		const shortLen = frostIntensityForLength(4);
		const mediumLen = frostIntensityForLength(8);
		expect(shortLen).toBeLessThan(1);
		expect(shortLen).toBeGreaterThan(mediumLen);
		expect(mediumLen).toBeGreaterThan(0);
		expect(frostIntensityForLength(16)).toBe(0);
		expect(frostIntensityForLength(160)).toBe(0);
	});

	it("supports auto/manual seasons and the hover-revealed Hide snow button", async () => {
		expect(seasonForDate(new Date("2026-04-10"))).toBe("spring");
		expect(seasonForDate(new Date("2026-07-15"))).toBe("summer");
		expect(seasonForDate(new Date("2026-10-10"))).toBe("autumn");
		expect(seasonForDate(new Date("2026-12-05"))).toBe("winter");
		expect(resolveSeason("spring", new Date("2026-12-05"))).toBe("spring");

		writeSeasonalEnabled(true);
		writeSeasonalMode("winter");

		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		roots.add(root);

		await act(async () =>
			root.render(
				<ComposerFrame
					attachments={[]}
					onRemoveAttachment={() => {}}
					onEditSketch={() => {}}
					footerLeft={null}
					footerRight={null}
				>
					<textarea />
				</ComposerFrame>,
			),
		);

		const hideBtn = host.querySelector<HTMLButtonElement>(".gui-seasonal-hide-btn");
		expect(hideBtn !== null).toBe(true);
		await act(async () => {
			hideBtn!.click();
		});
		expect(host.querySelector(".gui-composer-snow-canvas") === null).toBe(true);
		expect(host.querySelector(".gui-composer-frost") === null).toBe(true);
	});

	it("keeps the corner frost glyph fingerprint identical across window/composer resizes", async () => {
		document.documentElement.classList.add("gui-motion-off");
		const origGetContext = HTMLCanvasElement.prototype.getContext;
		const origRO = globalThis.ResizeObserver;
		const roCallbacks: Array<() => void> = [];
		const noopGrad = { addColorStop() {} };
		const fakeCtx = {
			setTransform() {},
			clearRect() {},
			createRadialGradient: () => noopGrad,
			fillRect() {},
			save() {},
			restore() {},
			beginPath() {},
			moveTo() {},
			quadraticCurveTo() {},
			stroke() {},
			arc() {},
			fill() {},
		};
		HTMLCanvasElement.prototype.getContext = (() => fakeCtx) as unknown as typeof origGetContext;
		globalThis.ResizeObserver = class {
			private readonly cb: () => void;
			constructor(cb: () => void) {
				this.cb = cb;
			}
			observe(): void {
				roCallbacks.push(this.cb);
			}
			unobserve(): void {}
			disconnect(): void {}
		} as unknown as typeof ResizeObserver;

		try {
			const host = document.createElement("div");
			document.body.appendChild(host);
			const root = createRoot(host);
			roots.add(root);

			let box = { width: 640, height: 120 };
			await act(async () => {
				root.render(<ComposerFrostCorners textLength={0} season="winter" />);
			});

			const frost = host.querySelector<HTMLElement>(".gui-composer-frost")!;
			const canvas = host.querySelector<HTMLCanvasElement>(".gui-composer-frost-canvas")!;
			frost.getBoundingClientRect = () =>
				({
					left: 0,
					top: 0,
					right: box.width,
					bottom: box.height,
					width: box.width,
					height: box.height,
				}) as DOMRect;

			// Initial paint at 640x120
			act(() => {
				for (const cb of roCallbacks) cb();
			});
			const firstGlyph = frost.dataset.frostGlyph;
			expect(firstGlyph).toBeTruthy();
			expect(canvas.width).toBeGreaterThan(0);

			// Resize narrower & taller (420x160)
			box = { width: 420, height: 160 };
			act(() => {
				for (const cb of roCallbacks) cb();
			});
			expect(frost.dataset.frostGlyph).toBe(firstGlyph);

			// Resize wider & shorter (960x108)
			box = { width: 960, height: 108 };
			act(() => {
				for (const cb of roCallbacks) cb();
			});
			expect(frost.dataset.frostGlyph).toBe(firstGlyph);
		} finally {
			HTMLCanvasElement.prototype.getContext = origGetContext;
			globalThis.ResizeObserver = origRO;
		}
	});

	it("preserves summer meadow capFill on typing while rustling grass and avoids frost dendrites on non-winter corners", async () => {
		const sim = createSnowCapSimulation(400, 16, 74);
		applySnowShakeImpulse(sim, 1, 200, { preserveBed: true });
		expect(Math.min(...sim.capFill)).toBe(1);
		expect(Math.max(...sim.sway.map(Math.abs))).toBeGreaterThan(0);
		expect(sim.shedFlakes.length).toBeGreaterThan(0);
		expect(sim.shedFlakes.every(f => f.vy < 0)).toBe(true);

		document.documentElement.classList.add("gui-motion-off");
		const origGetContext = HTMLCanvasElement.prototype.getContext;
		const origRO = globalThis.ResizeObserver;
		const roCallbacks: Array<() => void> = [];
		let strokeCalls = 0;
		const noopGrad = { addColorStop() {} };
		const fakeCtx = {
			setTransform() {},
			clearRect() {},
			createRadialGradient: () => noopGrad,
			fillRect() {},
			save() {},
			restore() {},
			translate() {},
			rotate() {},
			beginPath() {},
			closePath() {},
			moveTo() {},
			lineTo() {},
			bezierCurveTo() {},
			quadraticCurveTo() {},
			stroke() {
				strokeCalls += 1;
			},
			arc() {},
			fill() {},
		};
		HTMLCanvasElement.prototype.getContext = (() => fakeCtx) as unknown as typeof origGetContext;
		globalThis.ResizeObserver = class {
			private readonly cb: () => void;
			constructor(cb: () => void) {
				this.cb = cb;
			}
			observe(): void {
				roCallbacks.push(this.cb);
			}
			unobserve(): void {}
			disconnect(): void {}
		} as unknown as typeof ResizeObserver;

		try {
			for (const season of ["spring", "summer", "autumn"] as const) {
				strokeCalls = 0;
				roCallbacks.length = 0;
				const host = document.createElement("div");
				document.body.appendChild(host);
				const root = createRoot(host);
				roots.add(root);
				await act(async () => {
					root.render(<ComposerFrostCorners textLength={0} season={season} />);
				});
				const frost = host.querySelector<HTMLElement>(".gui-composer-frost")!;
				frost.getBoundingClientRect = () =>
					({ left: 0, top: 0, right: 640, bottom: 120, width: 640, height: 120 }) as DOMRect;
				act(() => {
					for (const cb of roCallbacks) cb();
				});
				expect(frost.dataset.frostGlyph?.startsWith(`${season}.`)).toBe(true);
				expect(strokeCalls).toBe(0);
			}
		} finally {
			HTMLCanvasElement.prototype.getContext = origGetContext;
			globalThis.ResizeObserver = origRO;
		}
	});

	it("preserves snow accumulation, dislodged gaps, and airborne flakes proportionally across width resizes", () => {
		const sim = createSnowCapSimulation(400, 16, 74);
		sim.accum[200] = 2.4;
		applySnowShakeImpulse(sim, 1.2, 100);
		const beforeMinFill = Math.min(...sim.capFill);
		expect(beforeMinFill).toBeLessThan(0.95);
		const beforeFlakeX = sim.shedFlakes[0]!.x;

		const resized = resizeSnowCapSimulation(sim, 600, 16, 74);
		expect(resized.width).toBe(600);
		// Center accumulation peak maps from x=200/400 -> x=300/600
		expect(resized.accum[300]).toBeGreaterThan(1.5);
		// Dislodged gap is preserved rather than reset to 1.0
		expect(Math.min(...resized.capFill)).toBeLessThan(0.95);
		// Airborne flakes remap proportionally by 600/400 = 1.5x
		expect(resized.shedFlakes.length).toBe(sim.shedFlakes.length);
		expect(Math.abs(resized.shedFlakes[0]!.x - beforeFlakeX * 1.5)).toBeLessThan(1.5);
	});

	it("repaints ComposerSnowCap synchronously on resize and pauses rAF when hidden (width === 0)", async () => {
		const origGetContext = HTMLCanvasElement.prototype.getContext;
		const origRO = globalThis.ResizeObserver;
		const origRAF = globalThis.requestAnimationFrame;
		const origCAF = globalThis.cancelAnimationFrame;

		let fillCalls = 0;
		const noopGrad = { addColorStop() {} };
		const fakeCtx = {
			setTransform() {},
			clearRect() {},
			createRadialGradient: () => noopGrad,
			createLinearGradient: () => noopGrad,
			fillRect() {},
			save() {},
			restore() {},
			beginPath() {},
			moveTo() {},
			lineTo() {},
			quadraticCurveTo() {},
			bezierCurveTo() {},
			closePath() {},
			stroke() {},
			arc() {},
			fill() {
				fillCalls++;
			},
			translate() {},
			rotate() {},
			ellipse() {},
		};
		const roCallbacks: Array<() => void> = [];
		const activeRafs = new Map<number, FrameRequestCallback>();
		let nextRafId = 1;

		HTMLCanvasElement.prototype.getContext = (() => fakeCtx) as unknown as typeof origGetContext;
		globalThis.ResizeObserver = class {
			private readonly cb: () => void;
			constructor(cb: () => void) {
				this.cb = cb;
			}
			observe(): void {
				roCallbacks.push(this.cb);
			}
			unobserve(): void {}
			disconnect(): void {}
		} as unknown as typeof ResizeObserver;
		globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
			const id = nextRafId++;
			activeRafs.set(id, cb);
			return id;
		}) as typeof requestAnimationFrame;
		globalThis.cancelAnimationFrame = ((id: number) => {
			activeRafs.delete(id);
		}) as typeof cancelAnimationFrame;

		try {
			const host = document.createElement("div");
			document.body.appendChild(host);
			let width = 500;
			host.getBoundingClientRect = () =>
				({ left: 0, top: 0, right: width, bottom: 120, width, height: 120 }) as DOMRect;
			const root = createRoot(host);
			roots.add(root);

			await act(async () => {
				root.render(<ComposerSnowCap season="winter" />);
			});

			// Mounted visible: should have painted synchronously and scheduled a rAF loop
			expect(fillCalls).toBeGreaterThan(0);
			expect(activeRafs.size).toBe(1);

			// Resize to 680px: must synchronously repaint right after canvas.width reallocates
			const beforeResizeFills = fillCalls;
			width = 680;
			act(() => {
				for (const cb of roCallbacks) cb();
			});
			expect(fillCalls).toBeGreaterThan(beforeResizeFills);

			// Flush resize rAF gate
			for (const [id, cb] of Array.from(activeRafs.entries())) {
				activeRafs.delete(id);
				cb(16);
			}

			// Hide inside a display:none keeper (width === 0): rAF loop must cancel
			width = 0;
			act(() => {
				for (const cb of roCallbacks) cb();
			});
			// Drain only the resize-throttle rAF; stepFrame must NOT remain scheduled
			for (const [id, cb] of Array.from(activeRafs.entries())) {
				activeRafs.delete(id);
				cb(32);
			}
			expect(activeRafs.size).toBe(0);

			// Show again (width === 540): repaints and resumes the rAF loop
			const beforeShowFills = fillCalls;
			width = 540;
			act(() => {
				for (const cb of roCallbacks) cb();
			});
			expect(fillCalls).toBeGreaterThan(beforeShowFills);
			expect(activeRafs.size).toBeGreaterThan(0);
		} finally {
			HTMLCanvasElement.prototype.getContext = origGetContext;
			globalThis.ResizeObserver = origRO;
			globalThis.requestAnimationFrame = origRAF;
			globalThis.cancelAnimationFrame = origCAF;
		}
	});
});
