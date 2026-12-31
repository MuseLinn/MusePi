import "./happy-dom-shim";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { getLocaleSnapshot, setLocale } from "@musepi/client-core";
import { WelcomeStatsCard } from "@musepi/client-ui-composer/src/composer/WelcomeStatsCard";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const roots: Root[] = [];
const hosts: HTMLElement[] = [];
let previousLocale: ReturnType<typeof getLocaleSnapshot>;

beforeEach(() => {
	previousLocale = getLocaleSnapshot();
	setLocale("zh-CN");
	localStorage.clear();
	document.documentElement.classList.remove("gui-motion-off");
});

afterEach(() => {
	while (roots.length) act(() => roots.pop()?.unmount());
	while (hosts.length) hosts.pop()?.remove();
	localStorage.clear();
	document.documentElement.classList.remove("gui-motion-off");
	setLocale(previousLocale);
});

function mount(node: React.ReactNode): { root: Root; host: HTMLDivElement } {
	const host = document.createElement("div");
	document.body.appendChild(host);
	hosts.push(host);
	const root = createRoot(host);
	roots.push(root);
	act(() => {
		root.render(node);
	});
	return { root, host };
}

function stubSurfaceGeometry(surface: HTMLDivElement): void {
	Object.defineProperty(surface, "getBoundingClientRect", {
		configurable: true,
		value: () => {
			const expanded = surface.dataset.mode === "expanded";
			const w = expanded ? 580 : 260;
			const h = expanded ? 240 : 28;
			return {
				width: w,
				height: h,
				top: 0,
				left: 0,
				right: w,
				bottom: h,
				x: 0,
				y: 0,
				toJSON: () => ({}),
			};
		},
	});
}

describe("WelcomeStatsCard shared-surface bidirectional pill <-> card morph", () => {
	for (const scene of ["workbench", "bot"] as const) {
		it(`morphs one persistent liquid-glass surface smoothly in both directions (${scene})`, async () => {
			localStorage.setItem("musepi-gui-welcome-stats", "compact");
			const { host } = mount(
				<WelcomeStatsCard rpc={null} scene={scene} bots={scene === "bot" ? [{ id: "b1", name: "Coder" }] : []} />,
			);

			const surface = host.querySelector<HTMLDivElement>(".gui-welcome-stats-surface");
			expect(surface !== null).toBe(true);
			expect(surface?.classList.contains("gui-liquid-glass")).toBe(true);
			expect(surface?.dataset.mode).toBe("compact");
			stubSurfaceGeometry(surface!);

			// Expand: pill -> card on the SAME surface node, pinning initial width/height/radius for spring morph.
			const pillBtn = host.querySelector<HTMLButtonElement>(".gui-welcome-stats-pill");
			expect(pillBtn !== null).toBe(true);
			act(() => pillBtn?.click());

			const surfaceAfterExpand = host.querySelector<HTMLDivElement>(".gui-welcome-stats-surface");
			expect(surfaceAfterExpand).toBe(surface);
			expect(surface?.dataset.mode).toBe("expanded");
			expect(surface?.dataset.scene).toBe(scene);
			expect(surface?.dataset.morphing).toBe("true");
			expect(surface?.style.width).toBe("260px");
			expect(surface?.style.height).toBe("28px");
			expect(surface?.style.borderRadius).toBe("14px");

			// Let the expand spring travel past its origin before collapsing so collapse has real distance to morph.
			await new Promise(resolve => setTimeout(resolve, 45));

			// Collapse: card -> pill on the SAME surface node, contracting smoothly instead of unmounting the card shell.
			const collapseBtn = host.querySelector<HTMLButtonElement>(".gui-welcome-stats__collapse");
			expect(collapseBtn !== null).toBe(true);
			act(() => collapseBtn?.click());

			const surfaceAfterCollapse = host.querySelector<HTMLDivElement>(".gui-welcome-stats-surface");
			expect(surfaceAfterCollapse).toBe(surface);
			expect(surface?.dataset.mode).toBe("compact");
			expect(surface?.dataset.morphing).toBe("true");
			expect(Number.parseFloat(surface?.style.width ?? "0")).toBeGreaterThan(260);
			expect(Number.parseFloat(surface?.style.height ?? "0")).toBeGreaterThan(28);
			expect(surface?.style.borderRadius).not.toBe("");
		});
	}

	it("skips spring morph cleanly when gui-motion-off is enabled", () => {
		document.documentElement.classList.add("gui-motion-off");
		localStorage.setItem("musepi-gui-welcome-stats", "compact");
		const { host } = mount(<WelcomeStatsCard rpc={null} scene="workbench" />);

		const surface = host.querySelector<HTMLDivElement>(".gui-welcome-stats-surface")!;
		stubSurfaceGeometry(surface);

		act(() => host.querySelector<HTMLButtonElement>(".gui-welcome-stats-pill")?.click());
		expect(surface.dataset.mode).toBe("expanded");
		expect(surface.dataset.morphing).toBeUndefined();
		expect(surface.style.width).toBe("");
		expect(surface.style.height).toBe("");
		expect(surface.style.transform).toBe("");
	});

	it("uses shared surface classes and token-based radii in gui-welcome-stats.css", () => {
		const cssPath = path.resolve(import.meta.dir, "../src/styles/gui-welcome-stats.css");
		const css = fs.readFileSync(cssPath, "utf8");
		expect(css).toContain(".gui-welcome-stats-surface");
		expect(css).toContain(".gui-welcome-stats-surface--compact");
		expect(css).toContain(".gui-welcome-stats-surface--expanded");
		expect(css).toContain("border-radius: var(--radius-full)");
		expect(css).toContain("border-radius: var(--radius-2xl)");
	});
});
