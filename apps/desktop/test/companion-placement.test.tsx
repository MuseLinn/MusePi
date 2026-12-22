import "./happy-dom-shim";
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	COMPANION_PLACEMENTS,
	companionPlacement,
	companionPlacementShowsComposer,
	companionPlacementShowsDesktop,
	effectiveCompanionPlacement,
	resolveCompanionPlacement,
} from "@musepi/client-core/src/lib/companion";
import { HeroComposer } from "@musepi/client-ui-composer/src/composer/HeroComposer";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { RpcClient } from "../src/lib/rpc";

const roots: Root[] = [];

afterEach(() => {
	while (roots.length > 0) {
		const root = roots.pop();
		if (root) act(() => root.unmount());
	}
	document.body.innerHTML = "";
	localStorage.clear();
	delete (window as { electronAPI?: unknown }).electronAPI;
});

function bridgeAvailable(): void {
	(window as { electronAPI?: { setPetVisible?: () => void } }).electronAPI = {
		setPetVisible: () => {},
	};
}

async function mountComposer(): Promise<HTMLDivElement> {
	const rpc = { request: async () => null, addEventListener: () => () => {} } as unknown as RpcClient;
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	roots.push(root);
	await act(async () => root.render(<HeroComposer onSubmit={() => {}} rpc={rpc} />));
	return container;
}

describe("companion placement semantics", () => {
	test("exposes input, desktop and both while keeping existing stored values unchanged", () => {
		expect(COMPANION_PLACEMENTS).toEqual(["input", "desktop", "both"]);
		expect(companionPlacement()).toBe("input");
		localStorage.setItem("musepi-gui-pet-mode", "input");
		expect(companionPlacement()).toBe("input");
		localStorage.setItem("musepi-gui-pet-mode", "desktop");
		expect(companionPlacement()).toBe("desktop");
		localStorage.setItem("musepi-gui-pet-mode", "both");
		expect(companionPlacement()).toBe("both");
		localStorage.setItem("musepi-gui-pet-mode", "legacy-value");
		expect(companionPlacement()).toBe("input");
	});

	test("splits composer and desktop visibility per placement", () => {
		expect(companionPlacementShowsComposer("input")).toBe(true);
		expect(companionPlacementShowsComposer("desktop")).toBe(false);
		expect(companionPlacementShowsComposer("both")).toBe(true);

		expect(companionPlacementShowsDesktop("input")).toBe(false);
		expect(companionPlacementShowsDesktop("desktop")).toBe(true);
		expect(companionPlacementShowsDesktop("both")).toBe(true);
	});

	test("degrades both to input without a desktop-pet window bridge", () => {
		expect(resolveCompanionPlacement("both", false)).toBe("input");
		expect(resolveCompanionPlacement("both", true)).toBe("both");
		expect(resolveCompanionPlacement("desktop", false)).toBe("desktop");
		expect(resolveCompanionPlacement("input", true)).toBe("input");

		localStorage.setItem("musepi-gui-pet-mode", "both");
		delete (window as { electronAPI?: unknown }).electronAPI;
		expect(effectiveCompanionPlacement()).toBe("input");
		bridgeAvailable();
		expect(effectiveCompanionPlacement()).toBe("both");
	});

	test("renders the composer companion for input and both, never for desktop", async () => {
		bridgeAvailable();
		// Classic docked pet path: the multi-pet stage (default-on) renders
		// through the same placement gate but a different slot.
		localStorage.setItem("musepi-gui-pet-stage-v1", JSON.stringify({ enabled: false }));
		localStorage.setItem("musepi-gui-pet", "1");
		localStorage.setItem("musepi-gui-pet-mode", "desktop");
		let container = await mountComposer();
		expect(container.querySelector(".gui-composer-pet") === null).toBe(true);
		act(() => roots.pop()?.unmount());

		localStorage.setItem("musepi-gui-pet-mode", "both");
		container = await mountComposer();
		expect(container.querySelector(".gui-composer-pet") === null).toBe(false);
		expect(container.querySelector(".gui-composer-pet .gui-pet") === null).toBe(false);
		act(() => roots.pop()?.unmount());

		localStorage.setItem("musepi-gui-pet-mode", "input");
		container = await mountComposer();
		expect(container.querySelector(".gui-composer-pet") === null).toBe(false);
	});

	test("degrades both composer pet in a shell without the desktop bridge", async () => {
		localStorage.setItem("musepi-gui-pet-stage-v1", JSON.stringify({ enabled: false }));
		localStorage.setItem("musepi-gui-pet", "1");
		localStorage.setItem("musepi-gui-pet-mode", "both");
		delete (window as { electronAPI?: unknown }).electronAPI;
		const container = await mountComposer();
		expect(container.querySelector(".gui-composer-pet") === null).toBe(false);
	});

	test("the spotlight composer frame lets the docked pet overflow its top edge", () => {
		const css = readFileSync(join(import.meta.dir, "../src/styles/gui-composer.css"), "utf8");
		const rule = css.match(/\.gui-composer-frame\.gui-composer-spotlight\[data-pet\]\s*\{([^}]*)\}/)?.[1] ?? "";
		expect(rule).toMatch(/overflow:\s*visible/);
	});

	test("desktop pet triggers and both composers use the shared placement gates", () => {
		const app = readFileSync(join(import.meta.dir, "../src/app.tsx"), "utf8");
		expect(app).not.toContain('companionPlacement() === "desktop"');
		expect(app).not.toContain('companionPlacement() !== "desktop"');
		expect(app.match(/companionPlacementShowsDesktop\(effectiveCompanionPlacement\(\)\)/g)?.length).toBe(8);

		const hero = readFileSync(
			join(import.meta.dir, "../../../packages/client/ui-composer/src/composer/HeroComposer.tsx"),
			"utf8",
		);
		const session = readFileSync(
			join(import.meta.dir, "../../../packages/client/ui-composer/src/composer/SessionComposer.tsx"),
			"utf8",
		);
		for (const src of [hero, session]) {
			expect(src).toContain("companionPlacementShowsComposer(pet.mode)");
			expect(src).not.toContain('pet.mode === "input"');
		}
	});
});
