/**
 * W577 — regression lock for the Settings → Models → Roles card layout.
 *
 * The old Gemini audit measured a 255px two-column card whose role action
 * toolbar scrolled horizontally (230px client / 271px scroll) and a
 * `.gui-role-thinking` trigger pulled around by scattered gui-chat.css rules.
 * The current design keeps cards at >= 520px (single column in the settings
 * pane), gives custom roles one compact Remove-role button as the toolbar,
 * and leaves thinking-select sizing to the rail's own field rules. These
 * source contracts fail if the old geometry/rules re-enter.
 */
import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";

const desktop = path.resolve(import.meta.dir, "..");
const chatCss = fs.readFileSync(path.join(desktop, "src/styles/gui-chat.css"), "utf8");
const settingsCss = fs.readFileSync(path.join(desktop, "src/styles/gui-settings.css"), "utf8");
const page = fs.readFileSync(path.join(desktop, "src/plugins/ui-settings-models/page.tsx"), "utf8");

function blockOf(css: string, selector: string): string {
	const start = css.indexOf(selector);
	expect(start, `missing selector: ${selector}`).toBeGreaterThanOrEqual(0);
	const open = css.indexOf("{", start);
	let depth = 0;
	for (let i = open; i < css.length; i++) {
		if (css[i] === "{") depth += 1;
		else if (css[i] === "}") {
			depth -= 1;
			if (depth === 0) return css.slice(open + 1, i);
		}
	}
	throw new Error(`unclosed CSS block: ${selector}`);
}

describe("role card layout contract (W577)", () => {
	test("role grid never shrinks below the 520px readable card floor", () => {
		const grid = blockOf(settingsCss, ".gui-model-rail-body .gui-role-grid");
		expect(grid).toContain("minmax(min(100%, 520px), 1fr)");
		expect(grid).not.toContain("420px");
		expect(settingsCss).toContain(".gui-model-rail-body .gui-role-card {\n\tgap: 12px;\n\tpadding: 14px;\n}");
	});

	test("role action toolbar is the compact custom-role remove button only", () => {
		const actions = blockOf(chatCss, ".gui-role-card > .gui-role-actions {");
		expect(actions).toContain("flex-wrap: nowrap");
		expect(chatCss).toContain(".gui-role-card > .gui-role-actions > .gui-btn {");
		// No selector/trigger action controls remain in the toolbar rules.
		expect(chatCss).not.toContain(".gui-role-card > .gui-role-actions > .gui-select-trigger");
		// The JSX toolbar renders one remove button, with no icon-only controls.
		const start = page.indexOf('className="gui-role-actions gui-role-actions--pin"');
		expect(start).toBeGreaterThanOrEqual(0);
		const end = page.indexOf("</div>", page.indexOf("</button>", start));
		const jsx = page.slice(start, end);
		expect(jsx).toContain("gui-role-remove");
		expect(jsx.match(/<button/g)?.length).toBe(1);
		expect(jsx).not.toContain("GuiSelect");
		expect(jsx).not.toContain("gui-select-trigger");
	});

	test("legacy scattered .gui-role-thinking trigger rules stay deleted from gui-chat.css", () => {
		expect(chatCss.includes(".gui-role-thinking")).toBe(false);
		expect(chatCss.includes(".gui-select-trigger.gui-role-fallback-thinking")).toBe(false);
		// Sizing belongs to the roles rail rules in gui-settings.css.
		expect(blockOf(settingsCss, ".gui-model-rail-body .gui-role-card .gui-select-trigger {")).toContain(
			"min-width: 0",
		);
		expect(
			blockOf(settingsCss, ".gui-model-rail-body .gui-role-card .gui-role-field-level .gui-select-trigger {"),
		).toContain("min-width: 104px");
		// Fallback-row thinking selects stretch inside the rail's 112px grid
		// column instead of carrying the old 84px legacy min-width.
		expect(blockOf(settingsCss, ".gui-model-rail-body .gui-role-fallback-row {")).toContain("112px");
		expect(settingsCss.includes(".gui-select-trigger.gui-role-fallback-thinking")).toBe(false);
	});
});
