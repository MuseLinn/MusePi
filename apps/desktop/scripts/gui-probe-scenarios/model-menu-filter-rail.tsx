/**
 * The model menu is a rail + a list, and a pin is a shortcut, not a move.
 *
 * Two regressions this guards:
 *  1. Favorites/recents were authored with a label KEY and no label string, so
 *     the header render guard (`sec.label && …`) dropped their chevron — the
 *     section could not be folded and had no title.
 *  2. Provider groups were built from rows that EXCLUDED favorites, so pinning
 *     a model made it vanish from the provider that serves it.
 *
 * The rail adds a third contract: one filter at a time (all / favorites / one
 * provider), a single traveling thumb that sits exactly on the active row, and
 * ↑↓/click switching without doubling the list.
 */
import type { CSSProperties } from "react";
import { ModelSelector } from "../../src/components/ModelSelector";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement, sleep } from "../gui-probe-helpers";

const MODELS = [
	{ id: "a1", name: "Alpha One", provider: "alpha", contextWindow: 200_000 },
	{ id: "a2", name: "Alpha Two", provider: "alpha", contextWindow: 128_000 },
	{ id: "a3", name: "Alpha Three", provider: "alpha", contextWindow: 64_000 },
	{ id: "b1", name: "Beta One", provider: "beta", contextWindow: 128_000 },
	{ id: "b2", name: "Beta Two", provider: "beta", contextWindow: 32_000 },
	{ id: "g1", name: "Gamma One", provider: "gamma", contextWindow: 1_000_000 },
];

const FAV_KEY = "musepi-gui-fav-models";

/** Catalog only; nothing is persisted through the RPC. */
const rpc = {
	request: async (method: string) => {
		if (method === "models.listAvailable" || method === "models.list") return MODELS;
		return null;
	},
	addEventListener: () => () => {},
} as never;

const seat = (children: React.ReactNode) => (
	<div style={{ width: 780, padding: 40, background: "var(--color-surface)" } as CSSProperties}>{children}</div>
);

/** The thumb fades in once it is placed; wait for that paint, not a fixed ms. */
async function settleThumb(): Promise<void> {
	for (let attempt = 0; attempt < 25; attempt += 1) {
		const thumb = document.body.querySelector<HTMLElement>(".gui-model-rail-thumb");
		if (thumb?.style.opacity === "1" && Number(getComputedStyle(thumb).opacity) === 1) return;
		await sleep(60);
	}
}

/** Inline translateY the rail effect writes; -1 when it never positioned. */
function thumbTop(node: HTMLElement | null): number {
	const match = /translate3d\(0(?:px)?,\s*(-?[\d.]+)px/.exec(node?.style.transform ?? "");
	return match ? Math.round(Number(match[1])) : -1;
}

function snapshot(body: ParentNode) {
	const thumb = body.querySelector<HTMLElement>(".gui-model-rail-thumb");
	const active = body.querySelector<HTMLElement>("[data-rail-active]");
	const activeTop = active?.offsetTop ?? -1;
	const top = thumbTop(thumb);
	return {
		railItems: body.querySelectorAll("[data-rail-key]").length,
		railLabels: [...body.querySelectorAll(".gui-model-rail-label")].map(node => (node.textContent ?? "").trim()),
		railAriaLabels: [...body.querySelectorAll("[data-rail-key]")].map(node => node.getAttribute("aria-label") ?? ""),
		railIconCount: [...body.querySelectorAll("[data-rail-key]")].filter(node => node.querySelector("svg") !== null).length,
		thumbWidth: Math.round(body.querySelector<HTMLElement>(".gui-model-rail-thumb")?.getBoundingClientRect().width ?? 0),
		railSelected: body.querySelectorAll(".gui-model-rail-item[aria-selected='true']").length,
		activeKey: active?.getAttribute("data-rail-key") ?? "",
		aligned: top === activeTop,
		coversRow: Math.abs(Math.round(thumb?.getBoundingClientRect().height ?? 0) - (active?.offsetHeight ?? 0)) <= 1,
		
		thumbOpacity: thumb ? Number(getComputedStyle(thumb).opacity) : -1,
		thumbInlineOpacity: thumb?.style.opacity ?? "missing",
		thumbTransform: thumb?.style.transform ?? "missing",
		railActiveCount: body.querySelectorAll("[data-rail-active]").length,
		headers: body.querySelectorAll(".gui-model-sec-head").length,
		expanded: [...body.querySelectorAll(".gui-model-sec-head")].map(node => node.getAttribute("aria-expanded")),
		rows: body.querySelectorAll(".gui-model-opt").length,
		providers: [...body.querySelectorAll(".gui-model-opt")].map(node => node.getAttribute("data-provider") ?? ""),
		rowBrands: body.querySelectorAll(".gui-model-opt > svg").length,
		rowHeight: Math.round(body.querySelector<HTMLElement>(".gui-model-opt")?.getBoundingClientRect().height ?? 0),
		menuWidth: body.querySelector<HTMLElement>(".gui-model-menu")?.offsetWidth ?? 0,
		// Shortcut rows (favorites / recents) carry the provider line; provider
		// group rows carry the header instead.
		providerLines: body.querySelectorAll(".gui-model-opt-provider").length,
		rowsWithProviderLine: body.querySelectorAll(".gui-model-opt:has(.gui-model-opt-provider)").length,
		moreButton: body.querySelector(".gui-model-more") !== null,
		collapsed: body.querySelectorAll(".gui-collapse[aria-hidden='true']").length,
	};
}

let states: Record<string, ReturnType<typeof snapshot>> = {};
let tipText = "";
let tipShown: HTMLElement | null = null;
let tipVisible = false;
let tipHiddenAfterLeave = false;

const scenarios = {
	"model-menu-filter-rail": {
		// `viewport`, not the menu element: the menu is a `position: fixed`
		// portal over a frosted pane, and an element screenshot of it paints
		// empty (same reason the probe's own captureSelector notes for
		// html/body).
		capture: "viewport",
		async render(root) {
			// Pinned BEFORE mount: the selector reads the store on first render.
			localStorage.setItem(FAV_KEY, JSON.stringify(["alpha/a1"]));
			await mount(
				seat(
					<ModelSelector rpc={rpc} sessionId={null} presetId="alpha/a1" onSelect={() => {}} />,
				),
				root,
			);
			await sleep(120);
			root.querySelector<HTMLElement>(".gui-model-btn")?.click();
			await sleep(320);
			await settleThumb();
			states = { all: snapshot(document.body) };

			document.body.querySelector<HTMLElement>('[data-rail-key="beta"]')?.click();
			await sleep(280);
			states.beta = snapshot(document.body);

			// The rail names its rows itself: a pill beside the icon, gone when the
			// pointer leaves (the reference's own tip; a native title would sit under
			// the pointer and cover the icon below).
			const gammaRow = document.body.querySelector<HTMLElement>('[data-rail-key="gamma"]');
			// React translates a bubbling `pointerover`/`pointerout` pair into
			// enter/leave, so that is what a real pointer sends.
			gammaRow?.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
			// The FIRST hover in a while waits 450ms (a tooltip's own delay); a
			// neighbour right after is instant.
			await sleep(520);
			tipShown = document.body.querySelector<HTMLElement>(".gui-model-rail-tip");
			tipText = (tipShown?.textContent ?? "").trim();
			// Read opacity while the node is still mounted: hiding it unmounts it,
			// and a detached node reports no computed style at all.
			tipVisible = tipShown !== null && getComputedStyle(tipShown).visibility === "visible";
			gammaRow?.dispatchEvent(new PointerEvent("pointerout", { bubbles: true }));
			await sleep(140);
			tipHiddenAfterLeave = document.body.querySelector(".gui-model-rail-tip") === null;

			document.body.querySelector<HTMLElement>('[data-rail-key="fav"]')?.click();
			await sleep(280);
			states.fav = snapshot(document.body);

			document.body.querySelector<HTMLElement>(".gui-model-sec-head")?.click();
			await sleep(320);
			states.favClosed = snapshot(document.body);

			// Leave the rail on a provider for the screenshot: the visible list is
			// one provider's rows, which is what the filter means.
			document.body.querySelector<HTMLElement>('[data-rail-key="alpha"]')?.click();
			await sleep(260);
		},
		measure(body: ParentNode) {
			const menu = body.querySelector<HTMLElement>(".gui-model-menu");
			const rail = body.querySelector<HTMLElement>(".gui-model-rail");
			const all = states.all ?? snapshot(body);
			return {
				railItems: all.railItems,
				// Icons only: every rail row renders a mark and carries its name in
				// the tooltip / aria-label, never as a visible label line.
				railIconCount: all.railIconCount,
				railLabelsNonEmpty: all.railAriaLabels.length > 0 && all.railAriaLabels.every(label => label.length > 0),
				railLabels: all.railLabels.length,
				railProviderLabels: all.railAriaLabels.slice(2),
				headersAll: all.headers,
				rowsAll: all.rows,
				alphaRowsAll: all.providers.filter(provider => provider === "alpha").length,
				rowBrands: all.rowBrands,
				rowHeight: all.rowHeight,
				// One width for every filter: a provider group must not resize the menu.
				menuWidthAll: all.menuWidth,
				menuWidthBeta: states.beta?.menuWidth ?? -1,
				menuWidthFav: states.fav?.menuWidth ?? -1,
				// Favorites mixes providers, so its rows name the provider under
				// the model; provider groups keep the reference's one-line rows.
				providerLinesAll: all.providerLines,
				rowsWithProviderLineAll: all.rowsWithProviderLine,
				providerLinesBeta: states.beta?.providerLines ?? -1,
				// No fold in the middle of the list: it grows as it is scrolled.
				moreButton: all.moreButton,
				// The two row kinds differ by design: a favorite carries the provider
				// line, a provider group does not. Read each from the state that has it.
				favoriteRowHeight: states.fav?.rowHeight ?? -1,
				providerRowHeight: states.beta?.rowHeight ?? -1,
				thumbWidth: all.thumbWidth,
				thumbAlignedAll: all.aligned,
				thumbCoversRow: all.coversRow,
				thumbOpacityAll: all.thumbOpacity,
				thumbInlineOpacityAll: all.thumbInlineOpacity,
				railActiveCountAll: all.railActiveCount,
				thumbTransformAll: all.thumbTransform,
				railSelectedAll: all.railSelected,
				betaRows: states.beta?.rows ?? -1,
				betaProviders: states.beta?.providers ?? [],
				betaActiveKey: states.beta?.activeKey ?? "",
				thumbAlignedBeta: states.beta?.aligned ?? false,
				railSelectedBeta: states.beta?.railSelected ?? -1,
				favRows: states.fav?.rows ?? -1,
				favHeaders: states.fav?.headers ?? -1,
				favExpanded: states.fav?.expanded ?? [],
				favClosedExpanded: states.favClosed?.expanded ?? [],
				favClosedCollapsed: states.favClosed?.collapsed ?? -1,
				railSelectedFavClosed: states.favClosed?.railSelected ?? -1,
				tipText,
				tipVisible,
				tipHiddenAfterLeave,
				elements: {
					menu: readElement(menu),
					rail: readElement(rail),
					railThumb: readElement(body.querySelector<HTMLElement>(".gui-model-rail-thumb")),
				},
			};
		},
		expect: {
			// Two fixed rows (all models, favorites) + one per provider.
			railItems: 5,
			railLabelsNonEmpty: true,
			railProviderLabels: ["alpha", "beta", "gamma"],
			// One line per row: a two-line row made a 260-model list scroll like a
			// table.
			// The reference's row: one 34px line, so the probe allows its real size
			// plus the one-pixel optical rounding a headless frame reports.
			providerRowHeight: { min: 30, max: 36 },
			favoriteRowHeight: { min: 38, max: 46 },
			// Favorites + 3 provider groups: the pin gets its own foldable header.
			headersAll: 4,
			// 6 models + the pinned a1 also listed under alpha = 7 rows.
			rowsAll: 7,
			// The pinned a1 is listed in the favorites section AND under alpha:
			// one row for the pin + three in the provider group (regression 2).
			alphaRowsAll: 4,
			// The rail is icons only — a label line per provider made it a second
			// table; the mark plus the tooltip carries the name.
			railIconCount: 5,
			railLabels: 0,
			// Every row opens with the provider's brand mark (the chip that used to
			// repeat the section is gone).
			rowBrands: 7,
			thumbWidth: { min: 29, max: 33 },
			// One thumb, positioned by the active row, not painted per row.
			thumbAlignedAll: true,
			railActiveCountAll: 1,
			thumbCoversRow: true,
			thumbOpacityAll: 1,
			railSelectedAll: 1,
			// A provider filter shows that provider's rows and nothing else.
			betaRows: 2,
			betaProviders: ["beta", "beta"],
			betaActiveKey: "beta",
			thumbAlignedBeta: true,
			railSelectedBeta: 1,
			// Favorites filter: one section, its header present (regression 1).
			favRows: 1,
			favHeaders: 1,
			favExpanded: ["true"],
			// Folding the favorites header actually hides the rows…
			favClosedExpanded: ["false"],
			favClosedCollapsed: 1,
			// …and the selection stays on the rail while the list folds.
			railSelectedFavClosed: 1,
			// Favorites mixes providers: one provider line per row, and the row
			// grows to fit it. The provider group has none.
			providerLinesAll: 1,
			rowsWithProviderLineAll: 1,
			providerLinesBeta: 0,
			// No "show more" row at all.
			moreButton: false,
			// One width for every filter.
			menuWidthAll: { min: 440, max: 500 },
			menuWidthBeta: { min: 440, max: 500 },
			menuWidthFav: { min: 440, max: 500 },
			// Reference geometry: a 43px column of 31px squares.
			rail: { "box.w": 43 },
			railThumb: { "box.w": 31, "box.h": 31 },
			tipText: "gamma",
			tipVisible: true,
			tipHiddenAfterLeave: true,
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;