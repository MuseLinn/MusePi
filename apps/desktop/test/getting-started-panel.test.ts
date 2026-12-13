import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";

/**
 * The getting-started panel is a plain second-tier column, not a nested glass
 * pane: it must not reappear in the L1 material list, its ⋯ menu must stay
 * the shared MenuPopup (a hand-rolled dropdown inside the old docked card was
 * clipped by the sidebar), and its progress track stays a meter that is quiet
 * at zero. The plugin re-export is pinned too — a wrong relative path would
 * compile to nothing and the rail destination would open an empty column.
 */

const REPO_ROOT = path.resolve(import.meta.dir, "../../..");
const read = (rel: string): string => fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");

const PANEL = "packages/client/ui-conversation/src/client/GettingStartedPanel.tsx";
const PLUGIN_PANEL = "apps/desktop/src/plugins/getting-started/panel.tsx";
const PANEL_CSS = "apps/desktop/src/styles/gui-side-panel.css";
const GLASS_CSS = "apps/desktop/src/styles/gui-glass.css";

describe("getting-started panel", () => {
	test("is a floating popover panel, not a docked pane or nested glass card", () => {
		const src = read(PANEL);
		// The capsule popover owns placement; the panel is flat content with a
		// dialog role — never a rail destination pane (no gui-pane-side root).
		expect(src).toContain('className="gui-getting-started-panel gui-liquid-glass gui-pane-thick"');
		expect(src).toContain('role="dialog"');
		expect(src).not.toContain("gui-contributed-slot");
		expect(src).toContain("gui-side-panel-scroll");
		// The panel carries its own liquid-glass face (see the liquid test
		// below) but must not come back as an L1 pane in the glass sheet.
		expect(read(GLASS_CSS)).not.toContain(".gui-getting-started,");
	});

	test("the progress track is quiet at zero and a meter otherwise", () => {
		const css = read(PANEL_CSS);
		expect(css).toContain('.gui-getting-started-progress[data-empty="true"]');
		expect(read(PANEL)).toContain('data-empty={doneCount === 0 ? "true" : undefined}');
	});

	test("a finished row recedes and loses its affordance", () => {
		const css = read(PANEL_CSS);
		expect(css).toContain(".gui-getting-started-row--done {");
		expect(css).toContain("text-decoration: line-through");
		const src = read(PANEL);
		expect(src).toContain('{done ? null : <Icon name="arrow-right-s"');
	});

	test("the overflow menu is the shared popup, never a hand-rolled dropdown", () => {
		const src = read(PANEL);
		expect(src).toContain('import { MenuPopup } from "@musepi/client-ui-primitives/client";');
		expect(src).toContain("anchor={moreRef.current}");
		expect(src).toContain('align="right"');
		const css = read(PANEL_CSS);
		const rule = css.match(/\.gui-getting-started-menu \{([^}]*)\}/)?.[1] ?? "";
		expect(rule, ".gui-getting-started-menu rule missing").not.toBe("");
		// The shared shell owns position/z-index/face; this class only sizes it.
		expect(rule).not.toContain("position:");
		expect(rule).not.toContain("top:");
	});

	test("the next step is asked once, in the hero, with the list row tinted to match", () => {
		const css = read(PANEL_CSS);
		expect(css).toContain(".gui-getting-started-hero {");
		expect(css).toContain(".gui-getting-started-item--next {");
		const src = read(PANEL);
		expect(src).toContain("gui-getting-started-hero-try");
		expect(src).toContain("gui-getting-started-item--next");
	});

	test("actions leave through window events, never host callbacks", () => {
		const src = read(PANEL);
		expect(src).toContain('export const GETTING_STARTED_OPEN_EVENT = "musepi-getting-started-open";');
		expect(src).toContain("dispatchGettingStarted(GETTING_STARTED_OPEN_EVENT, id)");
		expect(src).not.toContain("onAction");
	});

	test("the done circle is a toggle that does not navigate", () => {
		const src = read(PANEL);
		expect(src).toContain('className="gui-getting-started-check"');
		expect(src).toContain("aria-pressed={done}");
		expect(src).toContain("onClick={() => setDone(step.id, !done)}");
	});

	test("the circle button is a 24px target around a 14px visible ring", () => {
		const css = read(PANEL_CSS);
		const rule = css.match(/\.gui-getting-started-check \{([^}]*)\}/)?.[1] ?? "";
		expect(rule).toContain("width: 24px;");
		expect(css).toContain(".gui-getting-started-check-ring {");
		expect(read(PANEL)).toContain('className="gui-getting-started-check-ring"');
	});

	test("rows mark done only on the host's ARRIVED confirmation, never on the ask", () => {
		const src = read(PANEL);
		expect(src).toContain('export const GETTING_STARTED_ARRIVED_EVENT = "musepi-getting-started-arrived";');
		expect(src).toContain("dispatchGettingStarted(GETTING_STARTED_OPEN_EVENT, id)");
		expect(src).toContain("window.addEventListener(GETTING_STARTED_ARRIVED_EVENT, onArrived)");
	});

	test("seeding is the shared pure rule the host probes feed", () => {
		const src = read(PANEL);
		expect(src).toContain("export function applyGettingStartedSeeds");
		expect(src).toContain("providerReady");
		expect(src).toContain("hasSessionWithMessages");
		expect(src).toContain("voiceReady");
		// The panel itself probes nothing — facts arrive from the host shell.
		expect(src).not.toContain('"setup.status"');
	});

	test("the panel root wears liquid glass and the popover shell steps aside", () => {
		const src = read(PANEL);
		expect(src).toContain("gui-getting-started-panel gui-liquid-glass gui-pane-thick");
		// One face only: the capsule opts the shared shell out of its own
		// material (`material={false}`), so no CSS override fights the base.
		const capsule = read("packages/client/ui-conversation/src/client/GettingStartedCapsule.tsx");
		expect(capsule).toContain("material={false}");
		expect(read(PANEL_CSS)).not.toContain(".gui-menu-popup.gui-getting-started-popover");
	});

	test("the plugin slot re-exports the host panel", () => {
		expect(read(PLUGIN_PANEL)).toContain(
			'export { GettingStartedPanel as default } from "@musepi/client-ui-conversation/src/client/GettingStartedPanel";',
		);
	});
});
