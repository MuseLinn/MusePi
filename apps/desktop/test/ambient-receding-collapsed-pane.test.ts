import "./happy-dom-shim";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const VFX_CSS_PATH = resolve(import.meta.dir, "../src/styles/gui-visual-effects.css");

/** Extract all individual selectors from every rule block that declares `opacity`
 *  (or `transition`) under `[data-ambient-receding="on"]`. */
function extractAmbientRecedingSelectors(css: string): {
	all: string[];
	typing: string[];
	streaming: string[];
} {
	const cleaned = css.replace(/\/\*[\s\S]*?\*\//g, "");
	const all: string[] = [];
	const typing: string[] = [];
	const streaming: string[] = [];

	// Match top-level and @media-nested rule blocks
	const ruleRe = /([^{}@]+)\{([^{}]+)\}/g;
	for (const match of cleaned.matchAll(ruleRe)) {
		const rawSelector = match[1]?.trim() ?? "";
		const body = match[2] ?? "";
		if (!rawSelector.includes("data-ambient-receding")) continue;
		if (!/\bopacity\s*:|\btransition\s*:/.test(body)) continue;
		const selectors = rawSelector
			.split(",")
			.map(s => s.replace(/\s+/g, " ").trim())
			.filter(Boolean);
		for (const sel of selectors) {
			// Skip hover/focus-within wake selectors when checking opacity-forcing rules
			all.push(sel);
			if (sel.includes('data-focus-mode="typing"') && !sel.includes(":hover") && !sel.includes(":focus-within")) {
				typing.push(sel);
			}
			if (sel.includes('data-focus-mode="streaming"') && !sel.includes(":hover") && !sel.includes(":focus-within")) {
				streaming.push(sel);
			}
		}
	}
	return { all, typing, streaming };
}

function buildSidebarDom(opts: {
	focusMode: "idle" | "typing" | "streaming";
	dataPeek?: boolean;
	dataPeekOpen?: boolean;
	dataPanel?: string;
	collapsedClass?: boolean;
	promotedContributed?: boolean;
	rightClosed?: boolean;
	rightCollapsed?: boolean;
	rightMaximized?: boolean;
}) {
	document.documentElement.dataset.ambientReceding = "on";
	document.documentElement.dataset.focusMode = opts.focusMode;
	document.body.innerHTML = "";

	const keeper = document.createElement("div");
	keeper.className = "gui-side-keeper";
	if (opts.dataPeek) keeper.dataset.peek = "true";
	if (opts.dataPeekOpen) keeper.dataset.peekOpen = "true";
	if (opts.dataPanel) keeper.dataset.panel = opts.dataPanel;

	const collapsed = opts.collapsedClass ? " gui-pane-side--collapsed" : "";

	const homePane = document.createElement("aside");
	homePane.className = `gui-pane-side gui-pane-side--immersive${collapsed}`;

	const scheduledPane = document.createElement("aside");
	scheduledPane.className = `gui-pane-side gui-pane-side--immersive gui-scheduled-slot${collapsed}`;

	const capabilityPane = document.createElement("aside");
	capabilityPane.className = `gui-pane-side gui-pane-side--immersive gui-capability-slot${collapsed}`;

	const contributedWrap = document.createElement("div");
	contributedWrap.dataset.contributedPanel = "bot";
	if (opts.promotedContributed) contributedWrap.dataset.promoted = "true";
	const contributedPane = document.createElement("aside");
	contributedPane.className = `gui-pane-side gui-pane-side--immersive gui-contributed-slot${collapsed}`;
	contributedWrap.append(contributedPane);

	keeper.append(homePane, scheduledPane, capabilityPane, contributedWrap);

	const rightPane = document.createElement("aside");
	rightPane.className = [
		"gui-pane-right--inner",
		opts.rightClosed ? "gui-pane-right--inner--closed" : "",
		opts.rightCollapsed ? "gui-pane-right--collapsed" : "",
		opts.rightMaximized ? "gui-pane-right--maximized" : "",
	]
		.filter(Boolean)
		.join(" ");

	const rail = document.createElement("nav");
	rail.className = "gui-rail";
	const rightRail = document.createElement("nav");
	rightRail.className = "gui-right-rail";

	document.body.append(rail, keeper, rightPane, rightRail);
	return { homePane, scheduledPane, capabilityPane, contributedPane, rightPane, rail, rightRail };
}

function matchingSelectors(el: Element, selectors: readonly string[]): string[] {
	return selectors.filter(sel => {
		try {
			return el.matches(sel);
		} catch {
			return false;
		}
	});
}

describe("ambient receding never resurfaces collapsed or hidden panes", () => {
	const css = readFileSync(VFX_CSS_PATH, "utf8");
	const { all, typing, streaming } = extractAmbientRecedingSelectors(css);

	test("collapsed left sidebar in peek mode matches zero ambient-receding rules while typing or streaming", () => {
		for (const focusMode of ["typing", "streaming"] as const) {
			const { homePane, scheduledPane, capabilityPane, contributedPane } = buildSidebarDom({
				focusMode,
				dataPeek: true,
			});
			for (const pane of [homePane, scheduledPane, capabilityPane, contributedPane]) {
				expect(matchingSelectors(pane, all)).toEqual([]);
			}
		}
	});

	test("collapsed left sidebar with hover-peek active still never matches ambient-receding rules", () => {
		const { homePane, scheduledPane, capabilityPane, contributedPane } = buildSidebarDom({
			focusMode: "typing",
			dataPeek: true,
			dataPeekOpen: true,
			dataPanel: "home",
			promotedContributed: true,
		});
		for (const pane of [homePane, scheduledPane, capabilityPane, contributedPane]) {
			expect(matchingSelectors(pane, all)).toEqual([]);
		}
	});

	test("docked sidebar recedes ONLY the active visible pane, never inactive siblings or --collapsed panes", () => {
		const dom = buildSidebarDom({
			focusMode: "typing",
			dataPanel: "home",
			promotedContributed: false,
		});
		expect(matchingSelectors(dom.homePane, typing).length).toBeGreaterThan(0);
		expect(matchingSelectors(dom.scheduledPane, all)).toEqual([]);
		expect(matchingSelectors(dom.capabilityPane, all)).toEqual([]);
		expect(matchingSelectors(dom.contributedPane, all)).toEqual([]);

		const collapsedDom = buildSidebarDom({
			focusMode: "typing",
			dataPanel: "home",
			collapsedClass: true,
		});
		expect(matchingSelectors(collapsedDom.homePane, all)).toEqual([]);

		const contributedDom = buildSidebarDom({
			focusMode: "streaming",
			dataPanel: "bot",
			promotedContributed: true,
		});
		expect(matchingSelectors(contributedDom.contributedPane, streaming).length).toBeGreaterThan(0);
		expect(matchingSelectors(contributedDom.homePane, all)).toEqual([]);
	});

	test("closed or collapsed right panel never matches ambient-receding rules, while open panel does", () => {
		const closedDom = buildSidebarDom({ focusMode: "typing", rightClosed: true });
		expect(matchingSelectors(closedDom.rightPane, all)).toEqual([]);

		const collapsedDom = buildSidebarDom({ focusMode: "streaming", rightCollapsed: true });
		expect(matchingSelectors(collapsedDom.rightPane, all)).toEqual([]);

		const openDom = buildSidebarDom({ focusMode: "typing" });
		expect(matchingSelectors(openDom.rightPane, typing).length).toBeGreaterThan(0);
		expect(matchingSelectors(openDom.rail, typing).length).toBeGreaterThan(0);
		expect(matchingSelectors(openDom.rightRail, typing).length).toBeGreaterThan(0);
	});
});
