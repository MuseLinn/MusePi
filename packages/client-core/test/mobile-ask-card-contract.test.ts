import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";

/**
 * The phone entry never loads the desktop GUI sheets. Ask cards still mount
 * there, and an unsized header icon grew to the dock width, covering the
 * question and the submit control.
 */

const MOBILE_ENTRY = fs.readFileSync(path.resolve(import.meta.dir, "../src/mobile.tsx"), "utf8");
const APP = fs.readFileSync(path.resolve(import.meta.dir, "../src/app.tsx"), "utf8");
const ASK_CSS = fs.readFileSync(path.resolve(import.meta.dir, "../src/styles/mobile-ask-card.css"), "utf8");
const stripComments = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, "");
const css = stripComments(ASK_CSS);

describe("phone ask cards stay answerable", () => {
	test("the mobile entry loads the ask-card sheet", () => {
		expect(MOBILE_ENTRY).toContain('import "./styles/mobile-ask-card.css"');
	});

	test("header icons keep a used size without the desktop utility sheet", () => {
		const icon = /\.remixicon\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
		expect(icon).toContain("width: 1em");
		expect(icon).toContain("height: 1em");
	});

	test("option rows and the dismiss control meet the touch floor", () => {
		const option = /\.sh-dock-stack \.gui-ask-opt\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
		const dismiss = /\.sh-dock-stack \.gui-ask-card-x\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
		expect(option).toContain("min-height: var(--control-height-touch)");
		expect(dismiss).toContain("width: var(--control-height-touch)");
		expect(dismiss).toContain("height: var(--control-height-touch)");
	});

	test("the ask dock mounts above the composer", () => {
		const dock = APP.indexOf("<MobileInteractiveDock");
		const composer = APP.indexOf("<Composer client={client}");
		expect(dock).toBeGreaterThan(-1);
		expect(composer).toBeGreaterThan(-1);
		expect(dock).toBeLessThan(composer);
	});
});
