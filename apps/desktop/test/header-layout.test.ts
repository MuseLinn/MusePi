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
 */

const REPO_ROOT = path.resolve(import.meta.dir, "../../..");
const read = (rel: string): string => fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");

const HEADER = "packages/client/ui-layout/src/client/GuiHeader.tsx";
const CHAT_CSS = "apps/desktop/src/styles/gui-chat.css";

describe("header layout contract", () => {
	test("the leading control is the menu, not the project capsule", () => {
		const src = read(HEADER);
		const menuAt = src.indexOf('className="gui-header-menu"');
		const capsuleAt = src.indexOf('className="gui-openin-capsule gui-liquid-glass"');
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
		const rule = css.match(/\.gui-header-menu \{([^}]*)\}/)?.[1] ?? "";
		expect(rule, ".gui-header-menu rule missing").not.toBe("");
		// The header lives inside the chat column, so an in-flow button lands
		// beside the sidebar instead of at the window's corner.
		expect(rule).toContain("position: fixed;");
		expect(rule).toContain("left: 84px;");
		// Windows/Linux have no traffic lights: the menu sits at the window edge.
		expect(css).toContain(':root[data-platform="win32"] .gui-header-menu');
		expect(css).toContain(':root[data-platform="linux"] .gui-header-menu');
	});

	test("the menu opens a real menu with a state-tied trigger", () => {
		const src = read(HEADER);
		expect(src).toContain("aria-expanded={appMenuOpen}");
		expect(src).toContain('data-header-trigger="menu"');
		// The button lights while its menu is open, like the rail's active row.
		expect(read(CHAT_CSS)).toContain('.gui-header-menu-btn[aria-expanded="true"]');
	});
});
