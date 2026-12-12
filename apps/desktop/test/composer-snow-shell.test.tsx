import "./happy-dom-shim";
import { afterEach, describe, expect, it, vi } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
	applySnowShakeImpulse,
	baseSnowThickness,
	createSnowCapSimulation,
	frostIntensityForLength,
	isSnowShakeKey,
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
});
