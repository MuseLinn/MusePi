import "./happy-dom-shim";
import { afterAll, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { parse as babelParse } from "@babel/parser";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { ensureChromiumExecutable } from "../../../packages/coding-agent/src/tools/browser/launch";
import { SettingsNav } from "../src/plugins/settings-shell/SettingsNav";

/**
 * Window-chrome drag contract (gui-window-drag.css).
 *
 * Chromium computes `-webkit-app-region` as an INHERITED property: a `drag`
 * element makes every descendant compute `drag` as well, and only an explicit
 * `no-drag` descendant escapes it. So a chrome band either declares the region
 * itself or inherits one from an ancestor — a strip with neither is dead, and
 * the pointer falls through to nothing the window can grab.
 *
 * The settings rail used to be exactly that: the nav column portals into
 * `.gui-settings-nav-slot`, the slot declared no region, and the nav painted
 * from the slot's top edge — every pixel of the strip above 返回 / 搜索
 * computed `none` while the main view's equivalent strip dragged.
 *
 * These checks measure the real cascade at real coordinates: which element
 * owns each band, what region it computes, and whether a control inside keeps
 * its click.
 */

const SRC = path.resolve(import.meta.dir, "../src");
const STYLES = path.join(SRC, "styles");
export const OWNER_STYLE = "gui-window-drag.css";

/** Width/height tokens are GENERATED (layout-metrics.ts) and live outside
 *  this directory. Every cascade must start with them: a `calc()` that reads
 *  `--gui-header-h` / `--gui-card-gutter` is an invalid value without the
 *  block, so the sidebar card's top margin collapses and the first row
 *  (and the pane-drag strip above it) sit at the wrong y. */
const LAYOUT_TOKENS = fs.readFileSync(
	path.resolve(import.meta.dir, "../../../packages/client-core/src/styles/generated/layout-tokens.css"),
	"utf8",
);

/** The real cascade in gui.css order, owner sheet included. */
const CASCADE = [
	"gui-base.css",
	"gui-tone.css",
	"gui-chrome.css",
	"gui-composer.css",
	"gui-settings.css",
	"gui-chat.css",
	"gui-workspace.css",
	"gui-creation.css",
	"gui-pet.css",
	"gui-board.css",
	"gui-widgets.css",
	"gui-pin.css",
	"gui-misc.css",
	"gui-side-panel.css",
	OWNER_STYLE,
	"gui-glass.css",
]
	.map(file => fs.readFileSync(path.join(STYLES, file), "utf8"))
	.join("\n");

const TOKENS = `
	:root {
		--bg-overlay: rgb(24, 24, 24);
		--bg: rgb(20, 20, 20);
		--color-surface: rgb(32, 32, 32);
		--color-surface-sunken: rgb(28, 28, 28);
		--color-surface-raised: rgb(40, 40, 40);
		--color-text: rgb(235, 235, 235);
		--color-text-muted: rgb(160, 160, 160);
		--color-text-faint: rgb(120, 120, 120);
		--color-accent: rgb(90, 150, 240);
		--border: rgb(70, 70, 70);
		--backdrop: rgba(0, 0, 0, 0.5);
		--radius-md: 8px;
		--radius-lg: 12px;
		--radius-2xl: 20px;
		--spring: ease;
		--ui-font-size: 15px;
		--ui-font-size-sm: 13px;
		--font-ui: system-ui, sans-serif;
		--gui-glass-alpha: 1;
		--gui-glass-blur: 12px;
		--gui-glass-saturate: 140%;
		--control-height-field: 34px;
		--control-height-compact: 28px;
		--control-fill: rgba(255, 255, 255, 0.04);
		--control-hairline: rgb(70, 70, 70);
		--control-rim: inset 0 1px 0 rgba(255, 255, 255, 0.08);
		--control-font-size: 13px;
	}
	*, ::before, ::after { box-sizing: border-box; }
	body { margin: 0; }
	svg { display: block; }
	.flex { display: flex; }
	.flex-col { flex-direction: column; }
	.flex-1 { flex: 1 1 0%; }
	.flex-none { flex: none; }
	.flex-shrink-0 { flex-shrink: 0; }
	.min-h-0 { min-height: 0; }
	.min-w-0 { min-width: 0; }
	.h-9 { height: 36px; }
	.h-full { height: 100%; }
	.w-full { width: 100%; }
	.h-4 { width: 16px; height: 16px; }
	.w-4 { width: 16px; }
	.items-center { align-items: center; }
	.justify-end { justify-content: flex-end; }
	.gap-0\\.5 { gap: 2px; }
	.gap-2 { gap: 8px; }
	.px-2 { padding-left: 8px; padding-right: 8px; }
	.px-4 { padding-left: 16px; padding-right: 16px; }
	.py-2 { padding-top: 8px; padding-bottom: 8px; }
	.pr-2 { padding-right: 8px; }
	.p-0\\.5 { padding: 2px; }
	.mb-0\\.5 { margin-bottom: 2px; }
	.mb-1 { margin-bottom: 4px; }
	.rounded-md { border-radius: 6px; }
	.border-t { border-top: 1px solid var(--border); }
	.relative { position: relative; }
	.overflow-hidden { overflow: hidden; }
	.truncate { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.text-left { text-align: left; }
`;

/** The workspace shell (AppRail + session sidebar + chat column). */
const MAIN_SHELL = `
	<div class="gui-shell" style="width: 1200px; height: 800px; --gui-side-w: 256px">
		<div class="gui-main relative flex min-h-0 flex-1">
			<div class="gui-rail">
				<div class="gui-rail-top" aria-hidden="true"></div>
				<button class="gui-rail-btn" id="rail-btn" type="button">A</button>
			</div>
			<div class="gui-side-keeper" data-panel="home">
				<div class="gui-pane-side gui-pane-side--immersive flex h-full flex-shrink-0 flex-col overflow-hidden">
					<div class="gui-pane-drag flex h-9 flex-shrink-0 items-center justify-end pr-2"></div>
					<div class="gui-side-menu flex flex-col gap-2 px-4">
						<button class="gui-menu-item" id="main-new" type="button">新建任务</button>
					</div>
				</div>
			</div>
			<div class="gui-chat-col relative flex min-w-0 flex-1 flex-col">
				<div class="gui-chat-col-keeper">
					<header class="gui-header flex flex-shrink-0 items-center gap-2 px-4">
						<button class="gui-sidebar-toggle" id="main-header-btn" type="button">T</button>
					</header>
					<div class="gui-surface-area relative flex min-h-0 flex-1 flex-col">
						<main class="gui-pane-center relative flex min-h-0 min-w-0 flex-1 flex-col">
							<div class="gui-drag-strip" aria-hidden></div>
							<div class="gui-chat-surface flex min-h-0 flex-1 flex-col">
								<div class="gui-chat-column gui-float-card flex min-h-0 min-w-0 flex-1 flex-col"></div>
							</div>
						</main>
					</div>
				</div>
			</div>
		</div>
	</div>`;

/** The settings shell: nav portalled into the sidebar slot (its real markup),
 *  content in the chat column. `app.tsx` marks the slot as the band. */
function settingsShell(navHtml: string): string {
	return `
	<div class="gui-shell" style="width: 1200px; height: 800px; --gui-side-w: 256px">
		<div class="gui-main relative flex min-h-0 flex-1">
			<div class="gui-rail">
				<div class="gui-rail-top" aria-hidden="true"></div>
				<button class="gui-rail-btn" id="rail-btn" type="button">A</button>
			</div>
			<div id="gui-settings-nav-slot" class="gui-settings-nav-slot" style="width: 256px">${navHtml}</div>
			<div class="gui-chat-col relative flex min-w-0 flex-1 flex-col">
				<header class="gui-header flex flex-shrink-0">h</header>
				<div class="gui-view-enter">
					<div class="gui-settings-view">
						<div class="flex min-h-0 flex-1">
							<div class="gui-settings-main">
								<div class="gui-settings-surface">
									<div class="gui-settings-content"><button id="settings-content-btn" type="button">Open</button></div>
								</div>
							</div>
						</div>
					</div>
				</div>
			</div>
		</div>
	</div>`;
}

/** ChatSurfaceShell: a page destination over the chat column. */
const PAGE_SHELL = `
	<div class="gui-chat-col" style="width: 1000px; height: 800px; display: flex; flex-direction: column">
		<div class="gui-chat-col-keeper" style="display: flex; flex-direction: column; flex: 1; min-height: 0">
			<header class="gui-header flex flex-shrink-0">h</header>
			<div class="gui-surface-area relative flex min-h-0 flex-1 flex-col">
				<div class="gui-view-enter" style="display: flex; flex-direction: column; flex: 1; min-height: 0">
					<div class="gui-chat-col relative flex min-w-0 flex-1 flex-col">
						<div class="gui-drag-strip" aria-hidden></div>
						<div class="gui-chat-surface flex min-h-0 flex-1 flex-col" style="margin: var(--gui-card-gutter)">
							<div class="gui-page-card flex min-h-0 flex-1 flex-col"><button id="page-btn" type="button">x</button></div>
						</div>
					</div>
				</div>
			</div>
		</div>
	</div>`;

const navMarkup = (): string => {
	const React = require("react");
	const { renderToStaticMarkup } = require("react-dom/server");
	return renderToStaticMarkup(
		React.createElement(SettingsNav, {
			extTabs: [],
			contributionsKnown: false,
			activeSection: "general",
			onSelect: () => {},
			onBack: () => {},
			query: "",
			onQueryChange: () => {},
		}),
	);
};

/** Class names a component applies through `className`, in any JSX form:
 *  a string, a template, or an array/expression (`.gui-side-keeper` is built
 *  from an array). Comments and prose are not class names, so they cannot
 *  satisfy a mount check. */
function classNameTokens(source: string): string[] {
	const tokens: string[] = [];
	const pattern = /className\s*=\s*(?:"([^"]*)"|\{([\s\S]*?)\}\s*(?=[/>\n]))/g;
	for (const match of source.matchAll(pattern)) {
		for (const token of (match[1] ?? match[2] ?? "").matchAll(/([A-Za-z][\w-]*)/g)) tokens.push(token[1]);
	}
	return tokens;
}

/** Every JSX opening tag in a source file, as { text, line }.
 *
 *  Parsed, not scanned: `@babel/parser` tokenizes TSX for us, so quotes,
 *  template literals, regex literals, comments, braces and JSX text are the
 *  parser's problem rather than ours. The hand-rolled scanner this replaced
 *  mis-read a regex at `GuiHeader.tsx:399` and silently lost the rest of the
 *  file — including `.gui-header`, a band the contract asserts.
 *
 *  The text is rebuilt from the node's source range, so callers can look for
 *  attributes in it exactly as before. A file that cannot be parsed throws with
 *  its path: a guard that skips a file quietly is the failure mode this test
 *  exists to prevent.
 */
export function jsxTags(source: string, file: string): { text: string; line: number }[] {
	let ast: ReturnType<typeof babelParse>;
	try {
		// `jsx` is only legal together with a JS/TS dialect; every file this
		// guard reads is renderer TSX.
		ast = babelParse(source, { plugins: ["typescript", "jsx"], sourceType: "module", errorRecovery: false });
	} catch (error) {
		throw new Error(`window-drag guard: could not scan ${file}: ${(error as Error).message}`);
	}
	const tags: { text: string; line: number }[] = [];
	const visit = (node: unknown): void => {
		if (node === null || typeof node !== "object") return;
		const record = node as { type?: string; start?: number; end?: number; loc?: { start: { line: number } } };
		if (
			(record.type === "JSXOpeningElement" || record.type === "JSXSelfClosingElement") &&
			record.start !== undefined &&
			record.end !== undefined
		) {
			tags.push({ text: source.slice(record.start, record.end), line: record.loc?.start.line ?? 0 });
		}
		for (const [key, value] of Object.entries(record)) {
			if (key === "loc" || key === "leadingComments" || key === "trailingComments") continue;
			if (Array.isArray(value)) for (const item of value) visit(item);
			else visit(value);
		}
	};
	try {
		visit(ast);
	} catch (error) {
		throw new Error(`window-drag guard: could not scan ${file}: ${(error as Error).message}`);
	}
	return tags;
}

/** Relative and workspace-package import specifiers in a module, both static
 *  and dynamic, plus slot `moduleUrl`s: plugin entries name their page module
 *  by URL and the host loads it dynamically, so the static import graph alone
 *  never reaches those files. The reachability walk crosses package
 *  boundaries through `@musepi/...` specifiers; bare third-party imports
 *  stay out. */
function relativeImports(source: string): string[] {
	const specifiers: string[] = [];
	for (const match of source.matchAll(/(?:from|import)\s*\(?\s*"((?:\.{1,2}\/|@musepi\/)[^"]+)"/g)) {
		specifiers.push(match[1]);
	}
	for (const match of source.matchAll(/moduleUrl:\s*"(\.\/[^"]+)"/g)) {
		specifiers.push(match[1]);
	}
	return specifiers;
}

/** Every file under `directory` with the given extension, recursively. */
function walkSources(directory: string, extension: string): string[] {
	const out: string[] = [];
	for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
		if (entry.name.startsWith(".")) continue;
		const full = path.join(directory, entry.name);
		if (entry.isDirectory()) out.push(...walkSources(full, extension));
		else if (entry.name.endsWith(extension)) out.push(full.replaceAll("\\", "/"));
	}
	return out;
}

const executablePath = await ensureChromiumExecutable();
if (!executablePath) throw new Error("No Chromium executable resolved");
const browser: Browser = await puppeteer.launch({ executablePath, headless: true });
const page: Page = await browser.newPage();

afterAll(async () => {
	await browser.close();
}, 60_000);

async function load(html: string): Promise<void> {
	await page.setViewport({ width: 1280, height: 800 });
	await page.setContent(`<style>${LAYOUT_TOKENS}${TOKENS}${CASCADE}</style>${html}`);
	// Entrance animations scale the columns; measure the settled frame.
	await page.evaluate(() =>
		Promise.all(document.getAnimations().map(animation => animation.finished.catch(() => {}))),
	);
}

interface Probe {
	hit: string;
	region: string;
}

async function probe(points: ReadonlyArray<readonly [number, number]>): Promise<Probe[]> {
	return page.evaluate(
		(pts: ReadonlyArray<readonly [number, number]>) =>
			pts.map(([x, y]) => {
				const hit = document.elementFromPoint(x, y);
				const classes = hit ? Array.from(hit.classList).slice(0, 2) : [];
				return {
					hit: hit ? `${hit.tagName.toLowerCase()}${classes.map(name => `.${name}`).join("")}` : "none",
					region: hit ? getComputedStyle(hit).webkitAppRegion : "none",
				};
			}),
		points as ReadonlyArray<readonly [number, number]>,
	);
}

async function regionOf(selector: string): Promise<string> {
	return page.evaluate((sel: string) => {
		const element = document.querySelector(sel);
		return element ? getComputedStyle(element).webkitAppRegion : "missing";
	}, selector);
}

async function topOf(selector: string): Promise<number> {
	return page.evaluate(
		(sel: string) => Math.round(document.querySelector(sel)?.getBoundingClientRect().top ?? Number.NaN),
		selector,
	);
}

describe("window drag — main workspace", () => {
	it("drags every point of the band above the sidebar card", async () => {
		await load(MAIN_SHELL);
		const probes = await probe([
			[26, 50], // rail's compact in-card band
			[150, 20], // sidebar band, above the card
			[150, 42], // sidebar band, just above the card
			[700, 20], // chat header
			[700, 42], // chat drag strip over the card gutter
		]);
		for (const entry of probes)
			expect({ hit: entry.hit, region: entry.region }).toEqual({ hit: entry.hit, region: "drag" });
	});

	it("keeps the sidebar's first row and the rail button clickable", async () => {
		await load(MAIN_SHELL);
		expect(await regionOf("#main-new")).toBe("no-drag");
		expect(await regionOf("#rail-btn")).toBe("no-drag");
		expect(await regionOf("#main-header-btn")).toBe("no-drag");
	});

	it("starts the sidebar's first row one band below the window top", async () => {
		await load(MAIN_SHELL);
		// Card top (46) + the pane's own clearance row (8) + menu margin (4).
		expect(await topOf("#main-new")).toBe(58);
	});
});

describe("window drag — settings workspace", () => {
	it("drags the band above the settings nav's first row", async () => {
		await load(settingsShell(navMarkup()));
		// The reported dead zone: the strip holding 返回 / 搜索, left column.
		const probes = await probe([
			[150, 12],
			[150, 24],
			[150, 38],
			[300, 24], // right of the rail, still the nav column's width
		]);
		for (const entry of probes)
			expect({ hit: entry.hit, region: entry.region }).toEqual({ hit: entry.hit, region: "drag" });
	});

	it("keeps the back button, the search field and the rows clickable", async () => {
		await load(settingsShell(navMarkup()));
		// Inside the band: the nav column opts out, so controls keep their clicks.
		expect(await regionOf(".gui-settings-back")).toBe("no-drag");
		expect(await regionOf(".gui-settings-search")).toBe("no-drag");
		expect(await regionOf(".gui-settings-nav")).toBe("no-drag");
		// Outside the band entirely: a region of `none` is just as clickable.
		expect(await regionOf("#settings-content-btn")).not.toBe("drag");
	});

	it("keeps the settings content column's top strip draggable", async () => {
		await load(settingsShell(navMarkup()));
		// Right of the nav column: the RESIDENT shared header is the band over
		// the content card's gutter (one topbar for chat and settings alike).
		const [strip, onCard] = await probe([
			[700, 20],
			[700, 32],
		]);
		expect(strip).toEqual({ hit: "header.gui-header.flex", region: "drag" });
		expect(onCard.region).toBe("drag");
	});

	it("aligns the nav's first row with the main sidebar's", async () => {
		await load(settingsShell(navMarkup()));
		const settingsTop = await topOf(".gui-settings-back");
		await load(MAIN_SHELL);
		expect(settingsTop).toBe(await topOf("#main-new"));
	});
});

describe("window drag — page destinations", () => {
	it("drags the strip above a page card", async () => {
		await load(PAGE_SHELL);
		const [strip, aboveCard] = await probe([
			[500, 40],
			[500, 44],
		]);
		expect(strip).toEqual({ hit: "div.gui-drag-strip", region: "drag" });
		expect(aboveCard.region).toBe("drag");
	});

	it("keeps the page card and its controls out of the band", async () => {
		await load(PAGE_SHELL);
		expect(await regionOf("#page-btn")).not.toBe("drag");
		expect(await regionOf(".gui-page-card")).not.toBe("drag");
	});
});

describe("window drag — one owner for the property", () => {
	/** Comments legitimately discuss the property; declarations do not. */
	const stripCssComments = (source: string): string => source.replace(/\/\*[\s\S]*?\*\//g, "");
	const DECLARATION = /(?:^|[\s;{])(?:-webkit-)?app-region\s*:/;
	/** Every entry point that declares a region outside this owner sheet, with
	 *  the reason it cannot read the owner: the stylesheet it loads instead. */
	const SECOND_ROOTS = {
		"apps/desktop/src/styles/dictation.css": 1,
		"apps/desktop/installer/ui/installer.css": 2,
		"packages/client-core/src/components/shell/shell.css": 1,
	};
	const REPO = path.resolve(SRC, "../../..");
	/** Entry points that load gui.css: the owner sheet must stay their only
	 *  source of the property. */
	const RENDERER_ENTRY_STYLES = [
		"gui-base.css",
		"gui-chat.css",
		"gui-chrome.css",
		"gui-composer.css",
		"gui-settings.css",
	];

	/** Every CSS rule in the sheet, as { selectors, body }. A rule-level parse
	 *  (not a regex over the whole file) is what makes the band list
	 *  unambiguous: the sheet may hold one copy of the list, and the test reads
	 *  the rule that actually applies `drag`. */
	const parseRules = (source: string): { selectors: string; body: string }[] => {
		const rules: { selectors: string; body: string }[] = [];
		const css = stripCssComments(source);
		const depth = 0;
		let start = 0;
		for (let index = 0; index < css.length; index++) {
			const char = css[index];
			if (char === "{") {
				if (depth === 0) {
					const selectors = css.slice(start, index).trim();
					let inner = index + 1;
					let innerDepth = 1;
					for (inner = index + 1; inner < css.length && innerDepth > 0; inner++) {
						if (css[inner] === "{") innerDepth++;
						else if (css[inner] === "}") innerDepth--;
					}
					rules.push({ selectors, body: css.slice(index + 1, inner - 1) });
					index = inner - 1;
					start = inner;
				}
			}
		}
		return rules;
	};

	/** The band list as the sheet applies it: every selector in the rule that
	 *  declares `-webkit-app-region: drag`. Selector text is split on commas so
	 *  a reformat (attribute in its own rule, classes in another) changes the
	 *  list only if the drag declaration moves too. */
	const dragSelectors = (): string[] => {
		const owner = fs.readFileSync(path.join(STYLES, OWNER_STYLE), "utf8");
		const selectors = parseRules(owner)
			.filter(rule => /-webkit-app-region:\s*drag/.test(rule.body))
			.flatMap(rule => rule.selectors.split(","))
			.map(selector => selector.trim())
			.filter(Boolean);
		return selectors;
	};

	// The primary band list is direct class selectors. A descendant selector is
	// a narrower exception carved out of an existing surface (the W446 glass
	// overspill inside the header command capsule, asserted separately), not a
	// new band to mount anywhere in the chrome.
	const classBands = (selectors: string[]): string[] =>
		selectors
			.filter(selector => !/[\s>+~]/.test(selector))
			.flatMap(selector => Array.from(selector.matchAll(/\.(gui-[\w-]+)/g), match => match[1]));

	const BAND_ATTRIBUTE = '[data-gui-window-drag="band"]';

	it("declares the region only in the owner stylesheet and its second roots", () => {
		const counts: Record<string, number> = {};
		// Source, not build output. This walks what git tracks plus untracked
		// files that are not ignored, so a bundled copy under `apps/*/dist` or a
		// platform `rawfile/` never counts as a second declaration while a new
		// hand-written sheet still has to pass.
		const listed = Bun.spawnSync(
			["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "apps", "packages"],
			{ cwd: REPO },
		);
		if (listed.exitCode !== 0) throw new Error("git ls-files for stylesheets failed");
		const cssFiles = listed.stdout
			.toString()
			.split("\0")
			.filter(entry => entry.endsWith(".css"))
			.map(entry => path.join(REPO, entry));
		for (const file of cssFiles) {
			const relative = path.relative(REPO, file).replaceAll("\\", "/");
			if (relative === `apps/desktop/src/styles/${OWNER_STYLE}`) continue;
			const declarations = stripCssComments(fs.readFileSync(file, "utf8"))
				.split(/\r?\n/)
				.filter(line => DECLARATION.test(line)).length;
			if (declarations > 0) counts[relative] = declarations;
		}
		expect(counts).toEqual(SECOND_ROOTS);
	});

	it("declares the band attribute exactly once, so the list has one copy", () => {
		// A second copy is how the safety net silently fell behind the band
		// rule; the sheet may name the attribute in exactly one selector.
		const selectors = dragSelectors().filter(selector => selector.includes(BAND_ATTRIBUTE));
		expect(selectors).toEqual([BAND_ATTRIBUTE]);
		const owner = stripCssComments(fs.readFileSync(path.join(STYLES, OWNER_STYLE), "utf8"));
		expect(owner.split(BAND_ATTRIBUTE).length - 1).toBe(1);
	});

	it("asserts every band the drag rule actually applies, derived from the sheet", () => {
		const bands = classBands(dragSelectors());
		expect(bands).toEqual([
			"gui-rail-top",
			"gui-header",
			"gui-drag-strip",
			"gui-side-keeper",
			"gui-mini-drag",
			"gui-settings-nav-slot",
			"gui-pin-drag",
			"gui-splash",
		]);
	});

	it("covers the software top strip with a window-wide drag band and leaves panel headers out (W441)", async () => {
		const appSource = fs.readFileSync(path.join(SRC, "app.tsx"), "utf8");
		const tags = jsxTags(appSource, "app.tsx");
		const topBand = tags.find(
			tag =>
				tag.text.includes('className="gui-window-titleband"') && tag.text.includes('data-gui-window-drag="band"'),
		);
		const railGutterBand = tags.find(
			tag => tag.text.includes('className="gui-rail-titleband"') && tag.text.includes('data-gui-window-drag="band"'),
		);
		expect(topBand === undefined).toBe(false);
		expect(railGutterBand === undefined).toBe(false);
		// One element for the whole window, not one per destination/panel.
		expect(tags.filter(tag => tag.text.includes('className="gui-window-titleband"')).length).toBe(1);
		const chrome = stripCssComments(fs.readFileSync(path.join(STYLES, "gui-chrome.css"), "utf8"));
		expect(chrome).toMatch(
			/\.gui-window-titleband\s*\{[^}]*position:\s*absolute[^}]*left:\s*0[^}]*right:\s*0[^}]*height:\s*var\(--gui-header-h\);?\s*\}/s,
		);
		// No positive z-index: the strip stays behind the sibling keeper/header
		// bands in DOM order, so the keeper owns the blank chrome above a panel.
		expect(/\.gui-window-titleband\s*\{[^}]*\}/s.exec(chrome)?.[0] ?? "").not.toContain("z-index");
		expect(chrome).toMatch(
			/\.gui-rail-titleband\s*\{[^}]*top:\s*var\(--gui-header-h\)[^}]*width:\s*calc\(var\(--gui-rail-w-wide\)[^}]*height:\s*var\(--gui-card-gutter\)/s,
		);
		// Secondary-panel headers are not window-drag regions any more.
		const owner = stripCssComments(fs.readFileSync(path.join(STYLES, OWNER_STYLE), "utf8"));
		expect(dragSelectors().some(selector => selector.includes("gui-pane-drag"))).toBe(false);
		expect(owner).not.toMatch(/\.gui-pane-drag[^{]*\{[^}]*-webkit-app-region:\s*drag/);

		// The real cascade: top band above the rail, above the side panel, and
		// the chat header's blank chrome all hit a drag region; a control and
		// the panel's own top clearance row stay out of it.
		await load(`
			<div class="gui-shell" style="width: 1200px; height: 800px; --gui-side-w: 256px">
				<div class="gui-main relative flex min-h-0 flex-1">
					<div class="gui-window-titleband" aria-hidden="true" data-gui-window-drag="band"></div>
					<div class="gui-rail-titleband" aria-hidden="true" data-gui-window-drag="band"></div>
					<div class="gui-rail">
						<div class="gui-rail-top" aria-hidden="true"></div>
						<button class="gui-rail-btn" type="button">A</button>
					</div>
					<div class="gui-side-keeper" data-panel="home">
						<div class="gui-pane-side gui-pane-side--immersive flex h-full flex-shrink-0 flex-col overflow-hidden">
							<div class="gui-pane-drag flex h-9 flex-shrink-0" id="panel-clearance"></div>
							<button class="gui-menu-item" id="main-new" type="button">new</button>
						</div>
					</div>
					<div class="gui-chat-col relative flex min-w-0 flex-1 flex-col">
						<header class="gui-header flex flex-shrink-0 items-center gap-2 px-4">
							<button class="gui-sidebar-toggle" id="main-header-btn" type="button">T</button>
						</header>
					</div>
				</div>
			</div>`);
		const probes = await probe([
			[8, 20], // rail column, top strip
			[200, 20], // above the side keeper
			[620, 20], // header blank chrome
			[8, 42], // rail gutter below the top band
		]);
		for (const entry of probes)
			expect({ hit: entry.hit, region: entry.region, point: entry }).toEqual({
				hit: entry.hit,
				region: "drag",
				point: entry,
			});
		expect(await regionOf("#main-header-btn")).toBe("no-drag");
		expect(await regionOf("#panel-clearance")).not.toBe("drag");
		expect(await regionOf("#main-new")).not.toBe("drag");
	});

	it("enumerates every sidebar panel destination and keeps the top band panel-independent (W441)", async () => {
		// Inventory: built-in home + every plugin-registered `sidebar.panel.*`
		// surface mounted in the keeper (the getting-started slot is the
		// floating popover, not a second-tier panel). A new panel must update
		// this list and still get the one window-wide band.
		const pluginsDir = path.join(SRC, "plugins");
		const pluginPanels: string[] = [];
		for (const entry of fs.readdirSync(pluginsDir, { withFileTypes: true })) {
			if (!entry.isDirectory()) continue;
			const indexFile = path.join(pluginsDir, entry.name, "index.ts");
			if (!fs.existsSync(indexFile)) continue;
			for (const match of fs.readFileSync(indexFile, "utf8").matchAll(/slot:\s*"sidebar\.panel\.([\w-]+)"/g)) {
				if (match[1] !== "gettingStarted") pluginPanels.push(match[1]);
			}
		}
		expect(pluginPanels.sort()).toEqual(["bot", "capability", "scheduled"]);
		const panelIds = ["home", ...pluginPanels];
		const chrome = stripCssComments(fs.readFileSync(path.join(STYLES, "gui-chrome.css"), "utf8"));
		const bandCss = /\.gui-window-titleband\s*\{[^}]*\}/s.exec(chrome)?.[0] ?? "";
		// The band's geometry is panel-independent: full window width, top 0.
		expect(bandCss).toContain("position: absolute");
		expect(bandCss).toContain("left: 0");
		expect(bandCss).toContain("right: 0");
		for (const id of panelIds) {
			const clearance = `<div class="gui-pane-drag flex h-9 flex-shrink-0" id="panel-clearance"></div>`;
			const paneClass =
				id === "home"
					? "gui-pane-side gui-pane-side--immersive"
					: id === "scheduled"
						? "gui-pane-side gui-pane-side--immersive gui-scheduled-slot"
						: id === "capability"
							? "gui-pane-side gui-pane-side--immersive gui-capability-slot"
							: "gui-pane-side gui-pane-side--immersive gui-contributed-slot";
			const pane =
				id === "bot"
					? `<div data-contributed-panel="bot" data-promoted="true">${`<div class="${paneClass} flex h-full flex-shrink-0 flex-col overflow-hidden">${clearance}</div>`}</div>`
					: `<div class="${paneClass} flex h-full flex-shrink-0 flex-col overflow-hidden">${clearance}</div>`;
			await load(`
				<div class="gui-shell" style="width: 1200px; height: 800px; --gui-side-w: 256px">
					<div class="gui-main relative flex min-h-0 flex-1">
						<div class="gui-window-titleband" aria-hidden="true" data-gui-window-drag="band"></div>
						<div class="gui-rail"><div class="gui-rail-top" aria-hidden="true"></div></div>
						<div class="gui-side-keeper" data-panel="${id}">${pane}</div>
						<div class="gui-chat-col relative flex min-w-0 flex-1 flex-col">
							<header class="gui-header flex flex-shrink-0 items-center gap-2 px-4"></header>
						</div>
					</div>
				</div>`);
			const [aboveRail, abovePanel, header] = await probe([
				[8, 20],
				[200, 20],
				[620, 20],
			]);
			expect({ id, rail: aboveRail.region, panel: abovePanel.region, header: header.region }).toEqual({
				id,
				rail: "drag",
				panel: "drag",
				header: "drag",
			});
			// Blank chrome moves the window: the top band owns the rail column, the
			// keeper's own band is the hero above the panel, and the header is drag.
			expect({ id, railHit: aboveRail.hit, panelHit: abovePanel.hit, headerHit: header.hit }).toEqual({
				id,
				railHit: "div.gui-window-titleband",
				panelHit: "div.gui-side-keeper",
				headerHit: "header.gui-header.flex",
			});
			expect({ id, clearance: await regionOf("#panel-clearance") }).toEqual({ id, clearance: "no-drag" });
		}
	});

	it("keeps header liquid-glass controls clickable and prevents frost drag overspill", async () => {
		// Chromium's Electron DraggableRegions ignores overflow:hidden,
		// pointer-events:none and z-index:-1. Setting -webkit-app-region:drag
		// on .gui-liquid-glass-frost (or leaving .gui-openin-capsule without
		// no-drag) paints an unclipped drag rect over the control AND over the
		// adjacent button to its left (instance pill / mini-chat PiP).
		const owner = stripCssComments(fs.readFileSync(path.join(STYLES, OWNER_STYLE), "utf8"));
		expect(owner).not.toMatch(/\.gui-liquid-glass-frost\s*\{[^}]*-webkit-app-region:\s*drag/s);
		expect(owner).toContain(".gui-openin-capsule");
		await load(`
			<div class="gui-shell" style="width: 1280px; height: 800px; --gui-side-w: 0px">
				<div class="gui-main relative flex min-h-0 flex-1">
					<div class="gui-window-titleband" aria-hidden="true" data-gui-window-drag="band"></div>
					<div class="gui-rail"><div class="gui-rail-top" aria-hidden="true"></div></div>
					<div class="gui-chat-col relative flex min-w-0 flex-1 flex-col">
						<header class="gui-header flex flex-shrink-0 items-center gap-2 px-4">
							<div class="gui-header-menu" style="left: 16px">
								<button class="gui-header-menu-btn" id="menu-btn" type="button">M</button>
								<button class="gui-header-menu-btn" type="button">‹</button>
								<button class="gui-header-menu-btn" type="button">›</button>
								<div class="gui-instance" style="width: 72px; height: 28px"><button class="gui-instance-btn" type="button">本地</button></div>
								<button class="gui-header-command gui-liquid-glass" id="cmd-btn" type="button" style="position: relative; width: 137px; --gui-liquid-glass-inset: 28px">
									<span class="gui-liquid-glass-warp" style="position: absolute; inset: 0; overflow: visible"><span class="gui-liquid-glass-frost" style="position: absolute; inset: -28px"></span></span>
									<span class="gui-header-command-label">Run</span>
								</button>
							</div>
							<div class="gui-openin-capsule gui-liquid-glass" style="position: relative; width: 58px; height: 28px; --gui-liquid-glass-inset: 28px">
								<span class="gui-liquid-glass-warp" style="position: absolute; inset: 0; overflow: visible"><span class="gui-liquid-glass-frost" style="position: absolute; inset: -28px"></span></span>
								<button class="gui-openin-main" type="button">Open</button>
								<button class="gui-openin-more" type="button">v</button>
							</div>
						</header>
					</div>
				</div>
			</div>`);
		expect(await regionOf(".gui-instance-btn")).toBe("no-drag");
		expect(await regionOf(".gui-header-command")).toBe("no-drag");
		expect(await regionOf(".gui-header-command .gui-liquid-glass-warp")).toBe("no-drag");
		expect(await regionOf(".gui-header-command .gui-liquid-glass-frost")).toBe("no-drag");
		expect(await regionOf(".gui-openin-capsule")).toBe("no-drag");
		expect(await regionOf(".gui-openin-capsule .gui-liquid-glass-warp")).toBe("no-drag");
		expect(await regionOf(".gui-openin-capsule .gui-liquid-glass-frost")).toBe("no-drag");
		const [railBlank, headerBlank] = await probe([
			[8, 20],
			[500, 20],
		]);
		for (const entry of [railBlank, headerBlank])
			expect({ hit: entry.hit, region: entry.region }).toEqual({ hit: entry.hit, region: "drag" });
	});

	it("keeps the top blank band draggable for every destination incl. the PR page (W446)", async () => {
		// The five rail destinations the report names. Four own a second-tier
		// sidebar panel; PR board is a plugin whole-page destination (no
		// panelId), so its column starts right after the rail.
		const destinations = [
			{ id: "home", panel: "home" },
			{ id: "bot", panel: "bot" },
			{ id: "scheduled", panel: "scheduled" },
			{ id: "capability", panel: "capability" },
			{ id: "prboard", panel: null },
		] as const;
		expect(fs.readFileSync(path.join(SRC, "plugins/bot-lane/index.ts"), "utf8")).toContain('panelId: "bot"');
		expect(fs.readFileSync(path.join(SRC, "plugins/pr-board/index.ts"), "utf8")).toContain('id: "prboard"');
		for (const { id, panel } of destinations) {
			const side = panel
				? `<div class="gui-side-keeper" data-panel="${panel}"><div class="gui-pane-side gui-pane-side--immersive flex h-full flex-shrink-0 flex-col overflow-hidden"><div class="gui-pane-drag flex h-9 flex-shrink-0" id="panel-clearance"></div></div></div>`
				: "";
			await load(`
				<div class="gui-shell" style="width: 1280px; height: 800px; --gui-side-w: 256px">
					<div class="gui-main relative flex min-h-0 flex-1">
						<div class="gui-window-titleband" aria-hidden="true" data-gui-window-drag="band"></div>
						<div class="gui-rail"><div class="gui-rail-top" aria-hidden="true"></div></div>
						${side}
						<div class="gui-chat-col relative flex min-w-0 flex-1 flex-col">
							<header class="gui-header flex flex-shrink-0 items-center gap-2 px-4">
								<div class="gui-header-menu" style="left: 16px">
									<button class="gui-header-menu-btn" type="button">M</button>
									<button class="gui-header-menu-btn" type="button">‹</button>
									<button class="gui-header-menu-btn" type="button">›</button>
									<div class="gui-instance" style="width: 72px; height: 28px"></div>
									<button class="gui-header-command gui-liquid-glass" type="button" style="position: relative; width: 137px; --gui-liquid-glass-inset: 28px">
										<span class="gui-liquid-glass-warp" style="position: absolute; inset: 0; overflow: visible"><span class="gui-liquid-glass-frost" style="position: absolute; inset: -28px"></span></span>
										<span class="gui-header-command-label">Run</span>
									</button>
								</div>
							</header>
						</div>
					</div>
				</div>`);
			const [railBlank, besideCapsule, headerBlank] = await probe([
				[8, 20],
				// Beside the fixed header capsule: clear of its frost overspill
				// (the frost box extends 28px past the command button).
				[380, 20],
				[640, 20],
			]);
			for (const entry of [railBlank, besideCapsule, headerBlank])
				expect({ id, hit: entry.hit, region: entry.region }).toEqual({
					id,
					hit: entry.hit,
					region: "drag",
				});
			expect({ id, command: await regionOf(".gui-header-command") }).toEqual({ id, command: "no-drag" });
			expect({ id, menuButton: await regionOf(".gui-header-menu-btn") }).toEqual({ id, menuButton: "no-drag" });
			if (panel) expect({ id, clearance: await regionOf("#panel-clearance") }).toEqual({ id, clearance: "no-drag" });
		}
	});

	it("mounts every listed band from a module reachable from a renderer entry", () => {
		// A class mentioned only in prose is not a mount; neither is a component
		// that nothing loads. Mounting means: some module's `className` carries
		// the band AND that module is reachable through the real import graph
		// from an HTML entry point — one hop is not enough, because a two-file
		// orphan also has an importer.
		const REPO = path.resolve(SRC, "..", "..", "..");
		const sources = new Map(
			[SRC, path.join(REPO, "packages/client"), path.join(REPO, "packages/client-core/src")]
				// .ts included: plugin index files (the BFS roots) carry no JSX.
				.flatMap(rootDir => [...walkSources(rootDir, ".tsx"), ...walkSources(rootDir, ".ts")])
				.map(file => [file.replaceAll("\\", "/"), fs.readFileSync(file, "utf8")] as const),
		);
		const entryFiles = new Set<string>();
		const appDir = path.resolve(SRC, "..");
		for (const name of fs.readdirSync(appDir).filter(entry => entry.endsWith(".html"))) {
			const html = fs.readFileSync(path.join(appDir, name), "utf8");
			for (const match of html.matchAll(/src="\.?\/?src\/([\w-]+)\.tsx"/g)) {
				entryFiles.add(path.join(SRC, `${match[1]}.tsx`).replaceAll("\\", "/"));
			}
		}
		expect(entryFiles.size).toBeGreaterThan(0);

		/** Resolve a specifier against the importing file, trying the extensions
		 *  a bundler would. A `@musepi/<pkg>/...` specifier resolves through the
		 *  workspace package manifests (name → directory), the same layout the
		 *  node_modules links mirror. */
		const PACKAGE_ROOTS: Array<{ name: string; dir: string }> = [];
		for (const rootDir of [path.join(REPO, "packages"), path.join(REPO, "packages/client")]) {
			for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
				if (!entry.isDirectory()) continue;
				const dir = path.join(rootDir, entry.name);
				const manifest = path.join(dir, "package.json");
				if (!fs.existsSync(manifest)) continue;
				try {
					const named = (JSON.parse(fs.readFileSync(manifest, "utf8")) as { name?: string }).name;
					if (named?.startsWith("@musepi/")) PACKAGE_ROOTS.push({ name: named, dir: dir.replaceAll("\\", "/") });
				} catch {
					// An unparsable manifest contributes no mapping; the walk
					// below simply won't cross into that package.
				}
			}
		}
		const resolve = (from: string, specifier: string): string | null => {
			let bases: string[];
			if (specifier.startsWith("@musepi/")) {
				const rest = specifier.slice("@musepi/".length);
				const slash = rest.indexOf("/");
				const pkg = slash === -1 ? specifier : `@musepi/${rest.slice(0, slash)}`;
				const sub = slash === -1 ? "" : rest.slice(slash + 1);
				const owner = PACKAGE_ROOTS.find(entry => entry.name === pkg);
				if (!owner) return null;
				bases = [`${owner.dir}${sub ? `/${sub}` : ""}`];
			} else {
				bases = [path.resolve(path.dirname(from), specifier).replaceAll("\\", "/")];
			}
			for (const base of bases) {
				for (const candidate of [base, `${base}.tsx`, `${base}.ts`, `${base}/index.tsx`, `${base}/index.ts`]) {
					if (sources.has(candidate)) return candidate;
				}
			}
			return null;
		};

		// Breadth-first over the import graph, starting at the entry points.
		// Built-in plugins are discovered from the filesystem (build-plugins
		// scans pluginsDir), not through an import edge, so their index files
		// are roots too — a page module only a slot `moduleUrl` names is
		// reachable by construction.
		const pluginRoots = walkSources(path.join(SRC, "plugins"), ".ts").filter(file => file.endsWith("/index.ts"));
		const reachable = new Set<string>(
			[...entryFiles, ...pluginRoots].filter(file => sources.has(file.replaceAll("\\", "/"))),
		);
		const queue = [...reachable];
		while (queue.length > 0) {
			const file = queue.shift()!;
			for (const specifier of relativeImports(sources.get(file) ?? "")) {
				const resolved = resolve(file, specifier);
				if (resolved && !reachable.has(resolved)) {
					reachable.add(resolved);
					queue.push(resolved);
				}
			}
		}

		const unreachable: string[] = [];
		for (const band of classBands(dragSelectors())) {
			const mounted = [...sources.entries()]
				.filter(([, source]) => classNameTokens(source).includes(band))
				.map(([file]) => file);
			expect({ band, mounted: mounted.length > 0 }).toEqual({ band, mounted: true });
			if (!mounted.some(file => reachable.has(file))) unreachable.push(band);
		}
		expect(unreachable).toEqual([]);
	});

	it("marks the pinned card's drag strip as a band", async () => {
		// The pin window is frameless, transparent and has no IPC move path, so
		// its strip is the window's only way to move. pin.html's real markup.
		await load(`
			<div class="gui-pin" data-tone="default" style="width: 320px; height: 420px; position: relative">
				<div class="gui-pin-drag">
					<div class="gui-pin-actions"><button class="gui-pin-btn" type="button">pin</button></div>
				</div>
				<div class="gui-pin-body" style="padding-top: 48px">body</div>
			</div>`);
		const probes = await probe([
			[150, 40],
			[20, 40],
		]);
		for (const entry of probes)
			expect({ hit: entry.hit, region: entry.region }).toEqual({ hit: entry.hit, region: "drag" });
		// The hover actions keep their clicks.
		expect(await regionOf(".gui-pin-btn")).toBe("no-drag");
	});

	it("keeps single-session topbar and breadcrumb gap draggable after removing unsplit header split-drag", async () => {
		const guiHeader = path.join(
			path.resolve(SRC, "..", "..", ".."),
			"packages/client/ui-layout/src/client/GuiHeader.tsx",
		);
		const headerSource = fs.readFileSync(guiHeader, "utf8");
		const breadcrumbTag = jsxTags(headerSource, "GuiHeader.tsx").find(tag =>
			tag.text.includes('className="gui-header-breadcrumb"'),
		);
		expect(breadcrumbTag === undefined).toBe(false);
		expect(breadcrumbTag?.text.includes('data-gui-window-drag="off"')).toBe(false);

		const chatCss = stripCssComments(fs.readFileSync(path.join(STYLES, "gui-chat.css"), "utf8"));
		expect(chatCss).not.toMatch(/\.gui-header-breadcrumb\s*\{[^}]*cursor:\s*grab/s);
		expect(chatCss).not.toMatch(/\.gui-header-breadcrumb:active\s*\{[^}]*cursor:\s*grabbing/s);

		const appSource = fs.readFileSync(path.join(SRC, "app.tsx"), "utf8");
		const appTags = jsxTags(appSource, "app.tsx");
		const topbarTag = appTags.find(tag => tag.text.includes("gui-workbench-topbar"));
		const headSlotTag = appTags.find(tag => tag.text.includes('id="gui-right-panel-head-slot"'));
		const guiHeaderTag = appTags.find(tag => tag.text.startsWith("<GuiHeader"));
		// `.gui-workbench-topbar` must NOT own `data-gui-window-drag="band"`:
		// `#gui-right-panel-head-slot` stays out of inherited topbar drag so the
		// fixed bell button is never painted over by a slot region.
		expect(topbarTag?.text.includes("data-gui-window-drag")).toBe(false);
		// `#gui-right-panel-head-slot` precedes `<GuiHeader>` in DOM order so
		// `.gui-header`'s drag region reclaims any partially scrolled left tab
		// overhang in Electron's DOM-ordered DraggableRegions collector while
		// `.gui-workbench-topbar > .gui-header { order: -1; }` keeps visual order.
		expect(headSlotTag !== undefined).toBe(true);
		expect(guiHeaderTag !== undefined).toBe(true);
		expect(guiHeaderTag!.line).toBeGreaterThan(headSlotTag!.line);

		await load(`
			<div class="gui-shell" data-ui-ready="true" style="width: 1280px; height: 800px; --gui-side-w: 256px; --gui-right-dock-w: 380px; --gui-global-controls-width: 194px; --gui-float-controls-width: 320px;">
				<div class="gui-main relative flex min-h-0 flex-1">
					<div class="gui-window-titleband" aria-hidden="true" data-gui-window-drag="band"></div>
					<div class="gui-rail"><div class="gui-rail-top" aria-hidden="true"></div></div>
					<div class="gui-side-keeper" data-panel="home">
						<div class="gui-pane-side gui-pane-side--immersive flex h-full flex-shrink-0 flex-col overflow-hidden"></div>
					</div>
					<div class="gui-chat-col relative flex min-w-0 flex-1 flex-col">
						<div class="gui-workbench-topbar" data-right-dock-lifted="true">
							<div id="gui-right-panel-head-slot" class="gui-right-panel-head-slot">
								<div class="gui-pane-head" data-gui-window-drag="band">
									<div class="gui-pane-head-strip">
										<div class="gui-surface-tabs">
											<button class="gui-surface-tab" data-tab-offscreen="true" role="tab" type="button">Hidden</button>
											<button class="gui-surface-tab" role="tab" type="button">Tab</button>
										</div>
									</div>
									<div class="gui-pane-head-tools"><button id="panel-add" type="button">+</button></div>
								</div>
							</div>
							<header class="gui-header gui-header--session gui-header--dock-lifted flex flex-shrink-0 items-center gap-2 px-4" data-right-dock-lifted="true" style="--gui-side-w-visible: 256px">
								<div class="gui-header-menu" data-gui-window-drag="off" style="left: 16px">
									<button class="gui-header-menu-btn" type="button">M</button>
									<button class="gui-header-command" data-gui-window-drag="off" type="button" style="width: 96px; height: 28px">Run</button>
								</div>
								<div class="gui-header-spacer" aria-hidden="true"></div>
								<div class="flex min-w-0 flex-1 items-center gap-0.5">
									<div class="gui-header-breadcrumb" data-header-breadcrumb="true">
										<button class="gui-breadcrumb-project" type="button">MusePi</button>
										<span class="gui-breadcrumb-sep">/</span>
										<button class="gui-breadcrumb-title" type="button">Session</button>
									</div>
								</div>
								<div class="ml-auto flex shrink-0 items-center gap-1">
									<div class="gui-header-session-controls flex shrink-0 items-center gap-1" data-gui-window-drag="off">
										<button class="gui-tool-btn h-7 w-7" id="hdr-more" type="button">:</button>
									</div>
								</div>
								<div class="gui-header-global-controls flex shrink-0 items-center gap-1" data-gui-window-drag="off">
									<button class="gui-tool-btn h-7 w-7" id="hdr-bell" type="button">B</button>
								</div>
							</header>
						</div>
					</div>
				</div>
			</div>`);
		expect(await regionOf(".gui-header")).toBe("drag");
		expect(await regionOf("#gui-right-panel-head-slot")).toBe("none");
		const visualOrder = await page.evaluate(() => {
			const header = document.querySelector(".gui-header")?.getBoundingClientRect();
			const slot = document.querySelector("#gui-right-panel-head-slot")?.getBoundingClientRect();
			const offscreenTab = document.querySelector('.gui-surface-tab[data-tab-offscreen="true"]');
			return {
				headerRight: header ? Math.round(header.right) : 0,
				slotLeft: slot ? Math.round(slot.left) : 0,
				offscreenVisibility: offscreenTab ? getComputedStyle(offscreenTab).visibility : null,
			};
		});
		expect(visualOrder.headerRight).toBeLessThanOrEqual(visualOrder.slotLeft);
		expect(visualOrder.offscreenVisibility).toBe("hidden");
		expect(await regionOf(".gui-header-breadcrumb")).toBe("drag");
		expect(await regionOf(".gui-breadcrumb-sep")).toBe("drag");
		expect(await regionOf(".gui-breadcrumb-project")).toBe("no-drag");
		expect(await regionOf(".gui-breadcrumb-title")).toBe("no-drag");
		expect(await regionOf("#hdr-more")).toBe("no-drag");
		expect(await regionOf("#hdr-bell")).toBe("no-drag");
		expect(await regionOf("#panel-add")).toBe("no-drag");
		const [blankLeft, blankMid, blankRight] = await probe([
			[560, 19],
			[680, 19],
			[800, 19],
		]);
		for (const entry of [blankLeft, blankMid, blankRight])
			expect({ hit: entry.hit, region: entry.region }).toEqual({ hit: entry.hit, region: "drag" });

		// When the right panel maximizes, `.gui-header` hides via visibility so
		// its DOM-later drag band cannot swallow clicks on the fixed head slot,
		// while the two fixed corner clusters stay visible and interactive.
		const maximizedVis = await page.evaluate(() => {
			document.documentElement.dataset.rightPanelMaximized = "true";
			try {
				const hdr = document.querySelector(".gui-header")!;
				const menu = document.querySelector(".gui-header-menu")!;
				const global = document.querySelector(".gui-header-global-controls")!;
				return {
					header: getComputedStyle(hdr).visibility,
					menu: getComputedStyle(menu).visibility,
					global: getComputedStyle(global).visibility,
				};
			} finally {
				delete document.documentElement.dataset.rightPanelMaximized;
			}
		});
		expect(maximizedVis).toEqual({ header: "hidden", menu: "visible", global: "visible" });
	});

	it("never marks one element as both a band and an opt-out", () => {
		// Scanned per JSX TAG, not per line: a formatter puts every attribute on
		// its own line, and the contradiction only becomes visible when the
		// whole tag is read. A spread attribute is out of reach for a string
		// scan; `check:types` rejects the duplicate-attribute spelling (TS17001)
		// and a spread that overrides at runtime is simply the later value.
		const contradictions: string[] = [];
		for (const file of walkSources(SRC, ".tsx")) {
			for (const tag of jsxTags(fs.readFileSync(file, "utf8"), path.relative(SRC, file))) {
				const modes = new Set(Array.from(tag.text.matchAll(/data-gui-window-drag="(band|off)"/g), m => m[1]));
				if (modes.size > 1) contradictions.push(`${path.relative(SRC, file)}:${tag.line}`);
			}
		}
		expect(contradictions).toEqual([]);
	});

	it("reads the shapes that broke the hand-rolled scanner, from real files", () => {
		// Regression cases taken from shipped files, not inline fixtures: the
		// previous scanner lost 121 of GuiHeader.tsx's 123 tags to a regex
		// literal, and an inline fixture could never show that.
		const guiHeader = path.join(
			path.resolve(SRC, "..", "..", ".."),
			"packages/client/ui-layout/src/client/GuiHeader.tsx",
		);
		const headerTags = jsxTags(fs.readFileSync(guiHeader, "utf8"), "GuiHeader.tsx");
		const header = headerTags.find(tag => tag.text.includes('"gui-header'));
		expect(header === undefined).toBe(false);
		// The regex at line 399 used to swallow everything after it.
		expect(headerTags.length).toBeGreaterThan(100);
		expect(headerTags.some(tag => tag.text.includes('"gui-header-spacer"'))).toBe(true);

		const companion = path.join(SRC, "plugins/ui-companion/page.tsx");
		const companionTags = jsxTags(fs.readFileSync(companion, "utf8"), "companion.tsx");
		expect(companionTags.length).toBeGreaterThan(80);
		// Past the old desync boundary (~line 668) the scan must still see tags.
		expect(companionTags.filter(tag => tag.line > 668).length).toBeGreaterThan(0);

		// The literal `<svg"` inside this test file's own strings is not a tag:
		// the parser knows it is data, the regex-based opener did not.
		const stringLiteral = path.join(SRC, "components/import-source-glyph.test.tsx");
		const glyphTags = jsxTags(fs.readFileSync(stringLiteral, "utf8"), "import-source-glyph.test.tsx");
		expect(glyphTags.every(tag => !tag.text.startsWith("<svg"))).toBe(true);
	});

	it("still reports a contradiction that a quoted > sits in front of", () => {
		// `title="a > b"` used to truncate the tag so the duplicate never surfaced.
		const source = `const A = () => (
			<div title="a > b" data-gui-window-drag="band" data-gui-window-drag="off" />
		);`;
		const [tag] = jsxTags(source, "fixture.tsx");
		expect(Array.from(tag.text.matchAll(/data-gui-window-drag="(band|off)"/g), m => m[1])).toEqual(["band", "off"]);
	});

	it("does not let a brace inside a string abort the scan", () => {
		// `{"a } b"}` used to drive the depth negative and skip the rest of the file.
		const source = `const A = () => (
			<nav aria-label={"a } b"} data-gui-window-drag="off">x</nav>
		);
		const B = () => <footer className="after" />;`;
		const tags = jsxTags(source, "fixture.tsx");
		expect(tags.some(tag => tag.text.includes("aria-label"))).toBe(true);
		expect(tags.some(tag => tag.text.includes('"after"'))).toBe(true);
	});

	it("fails loudly when a file cannot be parsed instead of skipping it", () => {
		// The guard's whole job is never to fall behind without saying so: an
		// unparsable file names itself rather than contributing zero tags.
		expect(() => jsxTags('const A = () => <div data-gui-window-drag="band"', "broken.tsx")).toThrow(
			/could not scan broken\.tsx/,
		);
	});

	it("keeps the renderer sheets free of the property", () => {
		for (const file of RENDERER_ENTRY_STYLES) {
			const source = stripCssComments(fs.readFileSync(path.join(STYLES, file), "utf8"));
			expect(source).not.toMatch(DECLARATION);
		}
	});
});
