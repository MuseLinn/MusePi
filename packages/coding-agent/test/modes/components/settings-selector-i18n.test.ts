import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { resetSettingsForTest, Settings, settings } from "@musepi/pi-coding-agent/config/settings";
import { SETTING_TABS, TAB_GROUPS, TAB_METADATA } from "@musepi/pi-coding-agent/config/settings-schema";
import { getLocale, setLocale, t } from "@musepi/pi-coding-agent/i18n/index.js";
import { SettingsSelectorComponent } from "@musepi/pi-coding-agent/modes/components/settings-selector";
import { initTheme } from "@musepi/pi-coding-agent/render/theme/theme";

/**
 * The settings panel is the TUI's largest surface and the one most exposed to
 * half-translated copy: its labels come from the schema (English source text),
 * its section headings from `ui.group` ids, and its row values from stored
 * machine values. All three go through `t()` at render time. A missing entry
 * therefore shows English in an otherwise Chinese panel with no type error and
 * no failed build — which is exactly how it shipped.
 */

const INITIAL_LOCALE = getLocale();

beforeAll(async () => {
	await initTheme();
});

beforeEach(async () => {
	resetSettingsForTest();
	await Settings.init({ inMemory: true });
});

afterEach(() => {
	resetSettingsForTest();
	setLocale(INITIAL_LOCALE);
});

afterAll(() => setLocale(INITIAL_LOCALE));

function createSelector(): SettingsSelectorComponent {
	return new SettingsSelectorComponent(
		{
			availableThinkingLevels: [],
			thinkingLevel: undefined,
			availableThemes: ["titanium"],
			providers: [],
			cwd: process.cwd(),
		},
		{ onChange: () => {}, onCancel: () => {} },
	);
}

/** Every string the panel can print for one tab, with the tab selected. */
function renderTab(selector: SettingsSelectorComponent, tab: (typeof SETTING_TABS)[number]): string {
	const index = SETTING_TABS.indexOf(tab);
	selector.handleInput("\x1b[1;1H"); // no-op key, keeps focus in the list
	for (let i = 0; i < index; i++) selector.handleInput("\x1b[C");
	return selector.render(160).join("\n");
}

/**
 * Ids that are product names, a shell, or a vendor — the interface keeps them
 * as written in every locale. Anything else that renders unchanged under
 * zh-CN is a missing translation.
 */
const VERBATIM_IDS = new Set(["Shell", "Bash", "Git", "GitHub", "GitHub CLI", "Fireworks", "LSP", "TTSR", "MCP"]);

describe("settings panel copy under zh-CN", () => {
	it("renders every tab and section heading through the zh dictionary", () => {
		setLocale("zh-CN");
		const selector = createSelector();
		const untranslated: string[] = [];

		for (const tab of SETTING_TABS) {
			// Each tab's label is TAB_METADATA's text; each section heading is the
			// `ui.group` id. Both reach the screen through `t()`.
			for (const label of [TAB_METADATA[tab].label, ...TAB_GROUPS[tab]]) {
				if (VERBATIM_IDS.has(label) || t(label) !== label) continue;
				untranslated.push(`[${tab}] ${label}`);
			}
		}

		expect(untranslated).toEqual([]);

		// The headings the screenshot showed in English are Chinese now, and the
		// ones that were already translated still are.
		const panel = renderTab(selector, "appearance");
		for (const heading of ["主题", "消息", "输入框", "状态栏", "显示", "图片", "终端"]) {
			expect(panel).toContain(heading);
		}
		expect(panel).not.toContain("Display");
		expect(panel).not.toContain("Composer");
	});

	it("prints a boolean as a Chinese word instead of true/false", () => {
		setLocale("zh-CN");
		const settings_ = settings;
		settings_.set("chat.showThinking", true);
		const panel = renderTab(createSelector(), "appearance");

		expect(panel).toContain(t("On"));
		expect(panel).not.toMatch(/\btrue\b/);
		expect(panel).not.toMatch(/\bfalse\b/);
	});

	it("names the selected submenu option instead of its stored id", () => {
		setLocale("zh-CN");
		settings.set("composer.shape", "box");
		const panel = renderTab(createSelector(), "appearance");

		// The row used to print the raw id `box`.
		expect(panel).toContain(t("Rounded Box (Default)"));
		expect(panel).not.toMatch(/\b box\b/);
	});

	it("re-translates after a runtime locale switch", () => {
		// The definition cache is process-wide and used to survive the switch,
		// so a panel opened in English served English rows forever — the
		// reason a second file in one run could not see Chinese headings.
		setLocale("en-US");
		const selector = createSelector();
		expect(selector.render(160).join("\n")).toContain("Light Theme");

		setLocale("zh-CN");
		selector.refreshLocale();

		const panel = selector.render(160).join("\n");
		expect(panel).toContain("浅色主题");
		expect(panel).not.toContain("Light Theme");
	});
});
