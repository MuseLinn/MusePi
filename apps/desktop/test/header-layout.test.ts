import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";

/**
 * Header shape: one leading menu, trailing session controls.
 *
 * The project + dev-server capsule used to be a `position: fixed` cluster at the
 * window's top-left, next to nothing, while the trailing edge held the session
 * controls. Openchamber and kirocrew both put a menu at the leading edge and the
 * project controls with the session actions, so this pins the split — and the
 * two ways it breaks: the capsule drifting back into the leading cluster, or the
 * menu losing its window anchor and landing inside the chat column.
 *
 * W438: the command capsule (运行命令 Ctrl+K / ⌘K) joins the leading window
 * cluster beside the instance pill, so the centre row belongs to the tab strip
 * alone; the destination gating (bot lane / page destinations get no session
 * switcher) is pinned at runtime in gui-header-destinations.test.tsx.
 */

const REPO_ROOT = path.resolve(import.meta.dir, "../../..");
const read = (rel: string): string => fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");

const HEADER = "packages/client/ui-layout/src/client/GuiHeader.tsx";
const CHAT_CSS = "apps/desktop/src/styles/gui-chat.css";

describe("header layout contract", () => {
	test("the leading control is the menu, not the project capsule", () => {
		const src = read(HEADER);
		const menuAt = src.indexOf('className="gui-header-menu"');
		const capsuleAt = src.indexOf('className="gui-openin-capsule"');
		expect(menuAt, "menu wrapper missing").toBeGreaterThan(-1);
		expect(capsuleAt, "project/dev capsule missing").toBeGreaterThan(-1);
		// The capsule must come AFTER the menu: it belongs to the trailing group.
		expect(capsuleAt).toBeGreaterThan(menuAt);
		// ...and inside the row that ends with `ml-auto`.
		const trailingAt = src.indexOf('className="ml-auto flex shrink-0 items-center gap-1"');
		expect(trailingAt, "trailing action group missing").toBeGreaterThan(-1);
		expect(capsuleAt).toBeGreaterThan(trailingAt);
	});

	test("the menu is anchored to the window, not to the header flow", () => {
		const css = read(CHAT_CSS);
		const rule = css.match(/(?:^|\n)\.gui-header-menu \{([^}]*)\}/)?.[1] ?? "";
		expect(rule, ".gui-header-menu rule missing").not.toBe("");
		// The header lives inside the chat column, so an in-flow button lands
		// beside the sidebar instead of at the window's corner.
		expect(rule).toContain("position: fixed;");
		expect(rule).toContain("left: var(--gui-header-menu-left, 84px);");
		// Windows/Linux have no traffic lights: the menu sits at the window edge.
		expect(css).toContain(':root[data-platform="win32"]');
		expect(css).toContain(':root[data-platform="linux"]');
		expect(css).toContain("--gui-header-menu-left: 16px;");
	});

	test("the command capsule rides the leading window cluster, not the centre row", () => {
		const src = read(HEADER);
		const commandAt = src.indexOf('data-header-trigger="command"');
		expect(commandAt, "command capsule missing").toBeGreaterThan(-1);
		// A single source: one capsule per header.
		expect(src.match(/data-header-trigger="command"/g)?.length).toBe(1);
		const menuAt = src.indexOf('className="gui-header-menu"');
		const instanceAt = src.indexOf("{instanceControl}");
		const centreAt = src.indexOf('className="flex min-w-0 flex-1 items-center gap-0.5"');
		const spacerAt = src.indexOf('className="gui-header-spacer"');
		const trailingAt = src.indexOf('className="ml-auto flex shrink-0 items-center gap-1"');
		// W438: menu cluster → history arrows → instance pill → command capsule,
		// all before the flow spacer / centre title-tab row.
		expect(menuAt).toBeGreaterThan(-1);
		expect(instanceAt).toBeGreaterThan(menuAt);
		expect(commandAt).toBeGreaterThan(instanceAt);
		expect(spacerAt).toBeGreaterThan(commandAt);
		expect(centreAt).toBeGreaterThan(spacerAt);
		expect(trailingAt).toBeGreaterThan(centreAt);
		// And the capsule must not also sit in a second flow position.
		expect(src.indexOf("</div>\n\t\t\t{onOpenSearch")).toBe(-1);
	});

	test("the menu opens a real menu with a state-tied trigger", () => {
		const src = read(HEADER);
		expect(src).toContain("aria-expanded={appMenuOpen}");
		expect(src).toContain('data-header-trigger="menu"');
		// The button lights while its menu is open, like the rail's active row.
		expect(read(CHAT_CSS)).toContain('.gui-header-menu-btn[aria-expanded="true"]');
	});

	test("secondary top-bar controls share one lightweight recipe; the command capsule keeps its pill", () => {
		const css = read(CHAT_CSS).replace(/\/\*[\s\S]*?\*\//g, "");
		const rule = (selector: string): string => {
			const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
			return css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`))?.[1] ?? "";
		};
		const menuBtn = rule(".gui-header-menu-btn");
		const pill = rule(".gui-instance-btn");
		const capsule = rule(".gui-header-command");
		// Same 28px height and 8px radius for the icon buttons and the pill.
		expect(menuBtn).toContain("height: 28px;");
		expect(menuBtn).toContain("border-radius: var(--radius-lg);");
		expect(pill).toContain("height: 28px;");
		expect(pill).toContain("border-radius: var(--radius-lg);");
		expect(pill).not.toContain("var(--radius-full)");
		// Shared hover wash + open-state wash (no per-control one-offs).
		expect(css).toMatch(/\.gui-header-menu-btn:hover,\s*\.gui-instance-btn:hover\s*\{/);
		expect(css).toMatch(
			/\.gui-header-menu-btn\[aria-expanded="true"\],\s*\.gui-instance-btn\[aria-expanded="true"\]\s*\{/,
		);
		// The primary palette entry stays the full-pill glass capsule.
		expect(capsule).toContain("border-radius: var(--radius-full);");
		expect(capsule).toContain("height: 28px;");
	});

	test("the instance menu carries an opaque L2 surface and a bounded scroll box", () => {
		const css = read(CHAT_CSS).replace(/\/\*[\s\S]*?\*\//g, "");
		const rules = [...css.matchAll(/\.gui-instance-menu \{([^}]*)\}/g)].map(match => match[1] ?? "");
		const rule = rules.find(body => body.includes("width: min(276px")) ?? "";
		expect(rule).toContain("background-color: color-mix(in oklab, var(--color-bg) 92%, transparent);");
		expect(rule).toContain("max-width: calc(100vw - 16px);");
		const scroll = css.match(/\.gui-instance-menu-scroll \{([^}]*)\}/)?.[1] ?? "";
		expect(scroll).toContain("max-height: min(552px, calc(100vh - 84px));");
		expect(scroll).toContain("overflow-y: auto;");
		expect(scroll).toContain("overflow-x: hidden;");
		// The legacy 74% opacity remains only on the open-in menu / shared rule.
		expect(css).toMatch(/\.gui-openin-menu,\s*\.gui-instance-menu \{[^}]*74%/);
	});

	test("a panel-less page destination reserves the fixed cluster in the same frame", () => {
		// PR board / board own the whole column with no sidebar panel, so the
		// header must reserve the window-anchored cluster exactly like a
		// collapsed sidebar. It must do so instantly: animating the spacer from
		// zero slid the title underneath the controls on the way in.
		const src = read(HEADER);
		expect(src).toContain('data-collapsed={sideCollapsed || !panelAvailable ? "true" : undefined}');
		expect(src).toContain('data-instant={!panelAvailable ? "true" : undefined}');
		const css = read(CHAT_CSS);
		const instant = css.match(/\.gui-header-spacer\[data-instant="true"\] \{([^}]*)\}/)?.[1] ?? "";
		expect(instant).toContain("transition: none;");
	});
});
