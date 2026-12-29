import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";

/**
 * The phone settings screen is a hub that navigates, not a page that paints.
 *
 * `docs/mobile-app-redesign.md` §3 takes three rules from dsh-go's
 * `settings-ia.md`: group by intent, a row that opens a sub-page shows the
 * current value on its right, and the hub has a row budget. The page violated
 * all three at once — measured at 412 CSS px it was 3138px tall against a
 * 718px viewport, and one embedded panel (Voice) was 1637px of that.
 *
 * These tests guard the SHAPE, because the shape is what regressed: the first
 * cut of this change replaced the panels with rows but kept a per-section
 * heading, so the list read "语音 / 语音", "存储与隐私 / 存储与隐私",
 * "关于 / 关于" — six lines of chrome carrying three entries.
 */

const ROOT = path.resolve(import.meta.dir, "../src/components/shell");
const TSX = fs.readFileSync(path.join(ROOT, "MobileSettings.tsx"), "utf8");
const CSS = fs.readFileSync(path.join(ROOT, "shell.css"), "utf8");
const stripComments = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, "");

const tsx = stripComments(TSX);
const css = stripComments(CSS);

/** The JSX of the hub's return value — everything after the last sub-page
 *  early-return, which is what actually renders as the list. */
function hubJsx(): string {
	const marker = 'className="sh-mobile-settings"';
	const start = tsx.indexOf(marker);
	expect(start).toBeGreaterThan(-1);
	return tsx.slice(start);
}

describe("the hub navigates instead of painting", () => {
	test("no whole panel is mounted in the list", () => {
		const hub = hubJsx();
		// The panel that made this screen four-and-a-half screens tall.
		expect(hub).not.toContain("<VoicePanel");
		expect(hub).not.toContain("<MobileStorageSettings");
		expect(hub).not.toContain("<MobileAboutSettings");
	});

	test("each of those panels lives on a sub-page instead", () => {
		// Not merely "removed": a destination with no page is a dead row.
		for (const panel of ["<VoicePanel", "<MobileStorageSettings", "<MobileAboutSettings"]) {
			expect(tsx).toContain(panel);
		}
	});

	test("the destinations share category cards instead of one card per row", () => {
		const hub = hubJsx();
		const navRows = [...hub.matchAll(/<SettingsNavRow/g)].length;
		expect(navRows).toBeGreaterThanOrEqual(2);
		// A standalone category card must hold multiple entries (nav rows or
		// sibling setting sections), never a lone destination row in its own card.
		const categories = [
			...hub.matchAll(/<div className="ms-settings-category-card">([\s\S]*?)<\/div>\s*<\/div>/g),
		].map(m => m[1]);
		expect(categories.length).toBeGreaterThan(0);
		for (const card of categories) {
			const rowsInCard = [...card.matchAll(/<SettingsNavRow/g)].length;
			const sectionsInCard = [...card.matchAll(/<section\b/g)].length;
			expect(rowsInCard > 1 || sectionsInCard > 1).toBe(true);
		}
	});
});

describe("a heading never restates its only row", () => {
	test("the hub declares no section whose heading equals its single row label", () => {
		// The failure mode this guards: `{t("settings.voice")}` as an h3 with
		// `label={t("settings.voice")}` directly beneath it.
		const hub = hubJsx();
		const sections = [...hub.matchAll(/<section[\s\S]*?<\/section>/g)].map(block => block[0]);
		expect(sections.length).toBeGreaterThan(0);
		for (const section of sections) {
			const heading = /<h3[^>]*>\{t\("([^"]+)"\)\}/.exec(section)?.[1];
			if (heading === undefined) continue;
			const labels = [...section.matchAll(/label=\{t\("([^"]+)"\)\}/g)].map(m => m[1]);
			// One label that is the heading verbatim, and nothing else under it.
			expect({ heading, onlyRepeatsItself: labels.length === 1 && labels[0] === heading }).toEqual({
				heading,
				onlyRepeatsItself: false,
			});
		}
	});

	test("a sub-page does not print its own title a second time", () => {
		// The sub-page's h2 IS the heading. Both inner panels still carry a
		// section heading, so they take `bare` on a page — without it the
		// storage page said "存储与隐私" twice, 80px apart.
		// `includes`, not `toMatch`: a failed match dumps the whole file.
		expect(tsx.includes("<MobileStorageSettings onCleared={() => {}} bare />")).toBe(true);
		expect(tsx).toMatch(/<MobileAboutSettings\b[^>]*\bbare\s*\/>/);
		// And the flag has to actually suppress the heading, not just exist.
		expect(tsx.includes("{bare !== true && <h3")).toBe(true);
	});

	test("the hosted VoicePanel's own heading is hidden on a sub-page", () => {
		// `VoicePanel` ships `.sh-panel-head` with its own h2; the sub-page h2
		// already says "语音".
		expect(css).toMatch(/\.sh-settings-subpage \.sh-panel-head\s*\{[^}]*display:\s*none/);
	});
});

describe("a row that opens a page states what the page says", () => {
	test("the hub rows carry a value or hint slot", () => {
		const hub = hubJsx();
		// Every nav row states what its page contains via either a live value
		// or a concise hint description.
		const navRows = [...hub.matchAll(/<SettingsNavRow[\s\S]*?\/>/g)].map(m => m[0]);
		expect(navRows.length).toBeGreaterThanOrEqual(2);
		const withSummary = navRows.filter(row => /\bvalue=/.test(row) || /\bhint=/.test(row));
		expect(withSummary.length).toBe(navRows.length);
	});

	test("the value is read, not typed into the markup", () => {
		// The page shipped `0.7.6` hardcoded while `build.gradle` said `0.7.9`.
		// A version maintained by hand in two places is wrong in one of them.
		//
		// Both spellings are checked because the first version of this test only
		// matched the JSX-text form (`>0.7.6<`) and a mutation that hardcoded the
		// ROW's value (`value="0.7.6"`) sailed through green.
		const hardcoded = [/>\s*0\.\d+\.\d+\s*</, /value=["']0\.\d+\.\d+["']/].filter(pattern => pattern.test(tsx));
		expect(hardcoded.length).toBe(0);
		expect(tsx.includes("App.getInfo()")).toBe(true);
	});

	test("the storage row reports the cache it measured", () => {
		// Not a placeholder: the same `cacheFootprint` the sub-page uses.
		expect(tsx).toMatch(/useCacheFootprintLabel[\s\S]{0,400}cacheFootprint\(\)/);
	});

	test("the voice row reports the engine the panel writes", () => {
		// The row reads the key `VoicePanel` persists, so the hub and the page
		// cannot disagree.
		expect(tsx).toContain("omp.collab.tts.engine");
	});
});

describe("a sub-page is a layer the back key can close", () => {
	test("the hub holds the open page in state and registers a back layer", () => {
		expect(tsx).toMatch(/useState<SettingsPage \| null>\(null\)/);
		expect(tsx).toMatch(/useBackLayer\(\s*65,\s*page !== null,\s*closePage\s*\)/);
	});

	test("the sub-page outranks the panel that hosts it", () => {
		// `dispatchBack()` runs the HIGHEST priority first. The settings panel
		// registers 60 in app.tsx; at 55 the panel consumed the press before
		// the sub-page saw it, so one back key closed both layers and dumped
		// the user on the transcript. Measured on device.
		const subPagePriority = Number(/useBackLayer\(\s*(\d+),\s*page !== null/.exec(tsx)?.[1] ?? "0");
		expect(subPagePriority).toBeGreaterThan(60);
	});

	test("closing the page is a handler that claims the press", () => {
		// `useBackLayer` only consumes the key when the handler returns true;
		// one that returns undefined lets the press fall through to the tab bar
		// and two layers leave on one press.
		const close = /const closePage = useCallback\(\(\): boolean => \{([\s\S]*?)\}, \[\]\)/.exec(tsx)?.[1] ?? "";
		expect(close).toContain("setPage(null)");
		expect(close).toContain("return true");
	});

	test("the back control is a 44px target, not a glyph", () => {
		const back = /\.sh-settings-subpage-back\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
		expect(back).toMatch(/width:\s*44px/);
		expect(back).toMatch(/height:\s*44px/);
	});

	test("hooks run before the sub-page returns", () => {
		// A hook after a conditional return changes the hook order between the
		// hub and a sub-page, which React treats as a different component.
		const firstReturn = tsx.indexOf('if (page === "voice"');
		expect(firstReturn).toBeGreaterThan(-1);
		const calls: Array<[string, string]> = [
			["useVoiceEngineLabel", "const voiceEngine = useVoiceEngineLabel()"],
			["useCacheFootprintLabel", "const cacheLabel = useCacheFootprintLabel()"],
			["useAppVersion", "const version = useAppVersion()"],
		];
		for (const [hook, declaration] of calls) {
			const at = tsx.indexOf(declaration);
			expect({ hook, declaredBeforeFirstReturn: at > -1 && at < firstReturn }).toEqual({
				hook,
				declaredBeforeFirstReturn: true,
			});
		}
	});
});

describe("the hub has a row budget", () => {
	test("the disconnected hub offers few enough rows to scan", () => {
		// dsh-go's budget is 6 groups / 29 rows. This page is far smaller, but
		// the guard exists so the next embedded panel has to argue with it.
		const hub = hubJsx();
		const rowish = [
			...hub.matchAll(
				/<SettingsNavRow|<SettingSwitch|<div className="sh-mobile-setting-row|<button[\s\S]{0,200}?sh-mobile-setting-row/g,
			),
		].length;
		expect(rowish).toBeLessThanOrEqual(20);
	});
});
