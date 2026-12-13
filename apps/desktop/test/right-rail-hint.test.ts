import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";

/**
 * The right panel's collapse/expand hint.
 *
 * The rail's toggle is not a registry surface, so its hint is the action label
 * plus the LIVE binding. Two regressions this pins: the hint falling back to a
 * native `title` (no keycaps, and a hardcoded chord once the user rebinds), and
 * the keycap row being hand-rolled somewhere else instead of the shared
 * `.gui-shortcut-key` chip.
 */

const REPO_ROOT = path.resolve(import.meta.dir, "../../..");
const read = (rel: string): string => fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");

const RAIL = "packages/client/ui-layout/src/client/RightRail.tsx";
const TOOLTIP = "packages/client/ui-primitives/src/client/RailTooltip.tsx";
const REGISTRY = "packages/client/ui-primitives/src/client/shortcut-registry.ts";

describe("right panel collapse hint", () => {
	test("the toggle feeds the rail tooltip its action label and live binding", () => {
		const src = read(RAIL);
		// No native title on the collapse control: it would win the hover and
		// carry no keycaps.
		expect(src).not.toContain('title={rightPanelOpen ? t("tools.collapse")');
		expect(src).toContain("setCollapseAnchor");
		expect(src).toContain('bindingKeys("toggle-panel")');
		// The label follows the state, not a static string.
		expect(src).toContain('t("general.collapseRightPanel")');
		expect(src).toContain('t("general.expandRightPanel")');
		// No hardcoded chord in the component.
		expect(/Ctrl\+E|⌘E/.test(src)).toBe(false);
	});

	test("the keycap row renders the shared shortcut chip", () => {
		const src = read(TOOLTIP);
		expect(src).toContain("gui-rail-tooltip-keys");
		expect(src).toContain('className="gui-shortcut-key"');
		expect(src).toContain("activeKeys.map");
	});

	test("bindingKeys splits modifiers into one cap each", () => {
		// Platform-agnostic: the primary modifier is ⌘ or Ctrl, the rest is the
		// key itself, and no cap carries a joined "Ctrl+E" string.
		const src = read(REGISTRY);
		expect(src).toContain("export function bindingKeys");
		expect(src).toContain('binding.includes("⌘")');
		expect(src).toContain('rest === "tab" ? "Tab"');
	});
});
