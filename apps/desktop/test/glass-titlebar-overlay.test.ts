import "./happy-dom-shim";
import { beforeEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { HEADER_HEIGHT_PX } from "@musepi/client-core/src/lib/layout-metrics";
import { applyGlassMaterial, resolveTitleBarOverlayColors, type TitleBarOverlayColors } from "../src/lib/glass";

const REPO_ROOT = path.resolve(import.meta.dir, "../../..");

describe("titleBarOverlay height and theme sync", () => {
	beforeEach(() => {
		document.documentElement.dataset.theme = "dark";
		document.documentElement.style.setProperty("--theme-sidebar-bg", "#1a1b26");
		document.documentElement.style.setProperty("--bg", "#16161e");
		document.documentElement.style.setProperty("--color-text-muted", "#9aa5ce");
		document.documentElement.style.setProperty("--fg-muted", "#a9b1d6");
	});

	it("keeps main.cjs titleBarOverlay height aligned with HEADER_HEIGHT_PX", () => {
		const mainSrc = fs.readFileSync(path.join(REPO_ROOT, "apps/desktop/electron/main.cjs"), "utf8");
		expect(mainSrc).toContain(`const MAIN_TITLEBAR_HEIGHT = ${HEADER_HEIGHT_PX};`);
		expect(mainSrc).toContain("trafficLightPosition: { x: 16, y: 12 }");
		expect(HEADER_HEIGHT_PX).toBe(38);
	});

	it("uses transparent overlay background when glass is enabled and opaque theme base when disabled", () => {
		const glassColors = resolveTitleBarOverlayColors(true, "dark");
		expect(glassColors.color).toBe("#00000000");
		expect(glassColors.symbolColor).toMatch(/^#[0-9a-f]{6}$/);
		expect(glassColors.surfaceColor).toMatch(/^#[0-9a-f]{6}$/);

		const opaqueColors = resolveTitleBarOverlayColors(false, "dark");
		expect(opaqueColors.color).toBe(opaqueColors.surfaceColor);
		expect(opaqueColors.symbolColor).toMatch(/^#[0-9a-f]{6}$/);
	});

	it("deduplicates identical IPC pushes and re-pushes when theme or glass changes", () => {
		const calls: Array<{ on: boolean; style?: string; overlay?: TitleBarOverlayColors }> = [];
		(window as unknown as { electronAPI?: unknown }).electronAPI = {
			setWindowGlass: (on: boolean, style?: string, overlay?: TitleBarOverlayColors) => {
				calls.push({ on, style, overlay });
			},
		};
		// Use a unique theme marker so module-level dedupe starts fresh across tests.
		document.documentElement.dataset.theme = "dark";
		document.documentElement.style.setProperty("--color-text-muted", "#b0b8d8");
		applyGlassMaterial(true);
		const afterFirst = calls.length;
		expect(afterFirst).toBeGreaterThanOrEqual(1);

		applyGlassMaterial(true);
		expect(calls.length).toBe(afterFirst);

		document.documentElement.dataset.theme = "light";
		document.documentElement.style.setProperty("--color-text-muted", "#4a5260");
		applyGlassMaterial(false);
		expect(calls.length).toBe(afterFirst + 1);
		const last = calls[calls.length - 1];
		expect(last?.on).toBe(false);
		expect(last?.style).toBe("light");
		expect(last?.overlay?.color).toBe(last?.overlay?.surfaceColor);
	});
});
