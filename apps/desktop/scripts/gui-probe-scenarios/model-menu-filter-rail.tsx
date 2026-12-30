import { ModelSelector } from "@musepi/client-ui-composer/src/composer/ModelSelector";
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
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement, sleep } from "../gui-probe-helpers";

const MODELS = [
	{ id: "a1", name: "Alpha One", provider: "alpha", contextWindow: 200_000, reasoning: true },
	{ id: "a2", name: "Alpha Two", provider: "alpha", contextWindow: 128_000 },
	{ id: "a3", name: "Alpha Three", provider: "alpha", contextWindow: 64_000 },
	{ id: "b1", name: "Beta One", provider: "beta", contextWindow: 128_000 },
	{ id: "b2", name: "Beta Two", provider: "beta", contextWindow: 32_000 },
	{ id: "g1", name: "Gamma One", provider: "gamma", contextWindow: 1_000_000 },
	// Enough providers that the rail scrolls: the feather contract only exists
	// when the container actually overflows.
	{ id: "d1", name: "Delta One", provider: "delta", contextWindow: 128_000 },
	{ id: "e1", name: "Epsilon One", provider: "epsilon", contextWindow: 128_000 },
	{ id: "z1", name: "Zeta One", provider: "zeta", contextWindow: 128_000 },
	{ id: "h1", name: "Eta One", provider: "eta", contextWindow: 128_000 },
	{ id: "t1", name: "Theta One", provider: "theta", contextWindow: 128_000 },
	{ id: "i1", name: "Iota One", provider: "iota", contextWindow: 128_000 },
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

/** Wait until the wash has STOPPED moving: it transitions on transform for
 *  220ms, so a snapshot taken mid-flight reports a wash that is merely on its
 *  way to the right place. */
async function settleThumb(): Promise<void> {
	let last = "";
	let stable = 0;
	for (let attempt = 0; attempt < 40; attempt += 1) {
		const thumb = document.body.querySelector<HTMLElement>(".gui-model-rail-thumb");
		const now = thumb?.style.transform ?? "";
		stable = now !== "" && now === last ? stable + 1 : 0;
		last = now;
		if (stable >= 2 && Number(getComputedStyle(thumb!).opacity) === 1) return;
		await sleep(40);
	}
}

/** The fade-in wait, kept for the first placement. */
async function settleThumbPaint(): Promise<void> {
	for (let attempt = 0; attempt < 25; attempt += 1) {
		const thumb = document.body.querySelector<HTMLElement>(".gui-model-rail-thumb");
		if (thumb?.style.opacity === "1" && Number(getComputedStyle(thumb).opacity) === 1) return;
		await sleep(60);
	}
}

/** The inline translate the rail effect writes (x, y); null when unplaced. */
function thumbTranslate(node: HTMLElement | null): { x: number; y: number } | null {
	const match = /translate3d\(\s*(-?[\d.]+)px,\s*(-?[\d.]+)px/.exec(node?.style.transform ?? "");
	return match ? { x: Math.round(Number(match[1])), y: Math.round(Number(match[2])) } : null;
}

function snapshot(body: ParentNode) {
	const thumb = body.querySelector<HTMLElement>(".gui-model-rail-thumb");
	const active = body.querySelector<HTMLElement>("[data-rail-active]");
	const activeTop = active?.offsetTop ?? -1;
	const placed = thumbTranslate(thumb);
	const aligned = placed !== null && placed.y === activeTop && placed.x === (active?.offsetLeft ?? -1);
	return {
		railItems: body.querySelectorAll("[data-rail-key]").length,
		railLabels: [...body.querySelectorAll(".gui-model-rail-label")].map(node => (node.textContent ?? "").trim()),
		railAriaLabels: [...body.querySelectorAll("[data-rail-key]")].map(node => node.getAttribute("aria-label") ?? ""),
		// A row's mark is a brand svg for known providers, or the initials
		// chip for unknown ones (this fixture's alpha/beta/… are all unknown).
		railIconCount: [...body.querySelectorAll("[data-rail-key]")].filter(
			node => node.querySelector("svg") !== null || node.querySelector(".gui-model-brand-initials") !== null,
		).length,
		thumbWidth: Math.round(
			body.querySelector<HTMLElement>(".gui-model-rail-thumb")?.getBoundingClientRect().width ?? 0,
		),
		railSelected: body.querySelectorAll(".gui-model-rail-item[aria-selected='true']").length,
		activeKey: active?.getAttribute("data-rail-key") ?? "",
		aligned,
		coversRow: Math.abs(Math.round(thumb?.getBoundingClientRect().height ?? 0) - (active?.offsetHeight ?? 0)) <= 1,

		thumbOpacity: thumb ? Number(getComputedStyle(thumb).opacity) : -1,
		thumbInlineOpacity: thumb?.style.opacity ?? "missing",
		thumbTransform: thumb?.style.transform ?? "missing",
		railActiveCount: body.querySelectorAll("[data-rail-active]").length,
		headers: body.querySelectorAll(".gui-model-sec-head").length,
		expanded: [...body.querySelectorAll(".gui-model-sec-head")].map(node => node.getAttribute("aria-expanded")),
		rows: body.querySelectorAll(".gui-model-opt").length,
		providers: [...body.querySelectorAll(".gui-model-opt")].map(node => node.getAttribute("data-provider") ?? ""),
		rowBrands:
			body.querySelectorAll(".gui-model-opt > svg").length +
			body.querySelectorAll(".gui-model-opt > .gui-model-brand-initials").length,
		rowHeight: Math.round(body.querySelector<HTMLElement>(".gui-model-opt")?.getBoundingClientRect().height ?? 0),
		menuWidth: body.querySelector<HTMLElement>(".gui-model-menu")?.offsetWidth ?? 0,
		// Shortcut rows (favorites / recents) carry the provider line; provider
		// group rows carry the header instead.
		providerLines: body.querySelectorAll(".gui-model-opt-provider").length,
		rowsWithProviderLine: body.querySelectorAll(".gui-model-opt:has(.gui-model-opt-provider)").length,
		moreButton: body.querySelector(".gui-model-more") !== null,
		collapsed: body.querySelectorAll(".gui-collapse[aria-hidden='true']").length,
		// The wash must sit exactly on the icon it belongs to: its box and the
		// active row's box are read from LAYOUT (getBoundingClientRect), because
		// the row's own offsetLeft is relative to the padded rail and cannot be
		// compared to the thumb's viewport position directly.
		thumbBox: (() => {
			if (!thumb || !active) return null;
			const t = thumb.getBoundingClientRect();
			const a = active.getBoundingClientRect();
			// Compare the CONTENT offsets the component writes, not the painted
			// rects: a thumb inside the scroller is translated in content space,
			// so rects would differ by the scroll amount even when the placement is
			// exactly right.
			const placedX = Number.parseFloat(/translate3d\(\s*(-?[\d.]+)px/.exec(thumb.style.transform)?.[1] ?? "NaN");
			const placedY = Number.parseFloat(
				/translate3d\(\s*-?[\d.]+px,\s*(-?[\d.]+)px/.exec(thumb.style.transform)?.[1] ?? "NaN",
			);
			return {
				dx: Math.round((placedX - active.offsetLeft) * 100) / 100,
				dy: Math.round((placedY - active.offsetTop) * 100) / 100,
				dw: Math.round((t.width - a.width) * 100) / 100,
				dh: Math.round((t.height - a.height) * 100) / 100,
			};
		})(),
		// Scroll-edge feathering: the shared recipe writes these attributes and
		// the CSS masks the content on them, so this asserts the contract rather
		// than a picture.
		railFeather: {
			top: body.querySelector<HTMLElement>(".gui-model-rail")?.dataset.topScroll ?? "missing",
			bottom: body.querySelector<HTMLElement>(".gui-model-rail")?.dataset.bottomScroll ?? "missing",
		},
		listFeather: {
			top: body.querySelector<HTMLElement>(".gui-model-list")?.dataset.topScroll ?? "missing",
			bottom: body.querySelector<HTMLElement>(".gui-model-list")?.dataset.bottomScroll ?? "missing",
		},
		listMasked: (() => {
			const list = body.querySelector<HTMLElement>(".gui-model-list");
			if (!list) return "missing";
			// Chromium exposes both; either means the shared mask rule applied.
			const style = getComputedStyle(list);
			const mask = style.maskImage !== "none" ? style.maskImage : style.webkitMaskImage;
			return typeof mask === "string" && mask.length > 0 && mask !== "none";
		})(),
		// Every rounded layer in the menu, checked against its own parent: the
		// spec's rule is child radius = parent radius − the inset of the child's
		// edge box. Reported as the residual (0 = concentric, positive = the child
		// is too round for its inset, negative = too square).
		radiusLayers: (() => {
			const menu = body.querySelector<HTMLElement>(".gui-model-menu");
			const popup = menu?.closest<HTMLElement>(".gui-menu-popup");
			if (!menu || !popup) return null;
			const pairs: Array<[string, HTMLElement, HTMLElement]> = [];
			const rail = menu.querySelector<HTMLElement>(".gui-model-rail");
			const thumb = menu.querySelector<HTMLElement>(".gui-model-rail-thumb");
			const item =
				menu.querySelector<HTMLElement>("[data-rail-active]") ??
				menu.querySelector<HTMLElement>(".gui-model-rail-item");
			const row = menu.querySelector<HTMLElement>(".gui-model-opt");
			const think = menu.querySelector<HTMLElement>(".gui-model-menu-think");
			const search = menu.querySelector<HTMLElement>(".gui-model-menu-search");
			pairs.push(["popup", popup, popup.ownerDocument.body]);
			if (rail) pairs.push(["rail", rail, menu]);
			if (thumb) pairs.push(["thumb", thumb, rail ?? menu]);
			if (item) pairs.push(["railItem", item, rail ?? menu]);
			if (row) pairs.push(["row", row, menu.querySelector<HTMLElement>(".gui-model-list") ?? menu]);
			if (think) pairs.push(["think", think, menu]);
			if (search) pairs.push(["search", search, menu]);
			const out: Record<string, string> = {};
			for (const [name, child, parent] of pairs) {
				const cr = Number.parseFloat(getComputedStyle(child).borderTopLeftRadius);
				const pr = Number.parseFloat(getComputedStyle(parent).borderTopLeftRadius);
				const cb = child.getBoundingClientRect();
				const pb = parent.getBoundingClientRect();
				// The child's edge box against the parent's OUTER edge, on the
				// horizontal axis (the corner that carries the radius).
				const inset = Math.round((cb.left - pb.left) * 100) / 100;
				out[name] = `r=${cr} parent=${pr} inset=${inset} expect=${Math.round((pr - inset) * 100) / 100}`;
			}
			return out;
		})(),
		// Concentric check: pane radius == menu radius − menu padding, so the two
		// arcs share a centre. 0 means exactly concentric.
		thinkConcentric: (() => {
			const pane = body.querySelector<HTMLElement>(".gui-model-menu-think");
			const menu = body.querySelector<HTMLElement>(".gui-model-menu");
			if (!pane || !menu) return null;
			// The rounded surface is `.gui-menu-popup` (the menu inside it paints no
			// radius of its own), so the concentric reference is the popup's radius
			// minus the menu's padding.
			const popup = menu.closest<HTMLElement>(".gui-menu-popup") ?? menu;
			const paneRadius = Number.parseFloat(getComputedStyle(pane).borderTopLeftRadius);
			// The pane is inset from the popup's OUTER edge by the popup border (1px)
			// plus the menu's own bezel, so the concentric target subtracts both.
			const menuPad = Number.parseFloat(getComputedStyle(menu).paddingLeft);
			const popupBorder = Number.parseFloat(getComputedStyle(popup).borderTopWidth);
			const menuRadius = Number.parseFloat(getComputedStyle(popup).borderTopLeftRadius);
			return Math.round(Math.abs(menuRadius - popupBorder - menuPad - paneRadius) * 100) / 100;
		})(),
		// A band has a top border; a card does not.
		thinkBorderTop: (() => {
			const pane = body.querySelector<HTMLElement>(".gui-model-menu-think");
			return pane ? Number.parseFloat(getComputedStyle(pane).borderTopWidth) : -1;
		})(),
		// A card paints a surface; a band does not.
		thinkOpaque: (() => {
			const pane = body.querySelector<HTMLElement>(".gui-model-menu-think");
			if (!pane) return false;
			const bg = getComputedStyle(pane).backgroundColor;
			return bg !== "rgba(0, 0, 0, 0)" && bg !== "transparent";
		})(),
		// Inset hairline (the composer inner frame's recipe), not a drop shadow
		// that would lift the pane off the menu it belongs to.
		thinkInsetRim: (() => {
			const pane = body.querySelector<HTMLElement>(".gui-model-menu-think");
			return pane ? getComputedStyle(pane).boxShadow.includes("inset") : false;
		})(),
	};
}

let states: Record<string, ReturnType<typeof snapshot>> = {};
let tipText = "";
let tipShown: HTMLElement | null = null;
let tipVisible = false;
let tipHiddenAfterLeave = false;
/** Inner heights sampled across a fold: intermediate values mean it animated. */
let foldSamples: number[] = [];
let foldMetrics: Record<string, unknown> = {};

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
					<ModelSelector
						rpc={rpc}
						sessionId={null}
						presetId="alpha/a1"
						onSelect={() => {}}
						thinking={{
							value: "medium",
							resolved: null,
							efforts: ["minimal", "low", "medium", "high", "max"],
							ceiling: "high",
							onCommit: () => {},
						}}
					/>,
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
			// Focus scrolls the row into view and the scroll handler re-places the
			// wash; give that correction its own frame before measuring.
			await sleep(60);
			await settleThumb();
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
			await sleep(60);
			await settleThumb();
			states.fav = snapshot(document.body);

			// Measure the fold instead of assuming it: sample the collapsing
			// block's inner height every frame. A transition shows intermediate
			// values; a snap jumps straight to 0.
			const foldHead = document.body.querySelector<HTMLElement>(".gui-model-sec-head");
			const foldInner = () => document.body.querySelector<HTMLElement>(".gui-model-sec .gui-collapse-inner");
			// Which measure is truthful? A fold whose start value comes from
			// scrollHeight pops by the rounding gap before it eases.
			const innerEl = foldInner();
			if (innerEl) {
				foldMetrics = {
					computed: getComputedStyle(innerEl).height,
					clientHeight: innerEl.clientHeight,
					scrollHeight: innerEl.scrollHeight,
					offsetHeight: innerEl.offsetHeight,
					boxSizing: getComputedStyle(innerEl).boxSizing,
					padding: getComputedStyle(innerEl).padding,
					border: getComputedStyle(innerEl).borderWidth,
				};
			}
			foldSamples = [];
			if (foldHead) {
				foldHead.click();
				for (let i = 0; i < 12; i += 1) {
					const el = foldInner();
					foldSamples.push(el ? Number.parseFloat(getComputedStyle(el).height) || 0 : -1);
					await sleep(30);
				}
			}
			await sleep(320);
			states.favClosed = snapshot(document.body);

			// ── Regression: fold a provider, then filter TO it ──────────────
			// The header is the fold's only control and a provider header normally
			// repeats the rail selection, so it used to be suppressed in the filtered
			// view — an empty list with nothing to click.
			document.body.querySelector<HTMLElement>('[data-rail-key="all"]')?.click();
			await sleep(320);
			const providerHeads = [...document.body.querySelectorAll<HTMLElement>(".gui-model-sec-head")];
			const alphaHead = providerHeads.find(head => (head.textContent ?? "").trim().startsWith("alpha"));
			alphaHead?.click();
			await sleep(440);
			states.alphaFolded = snapshot(document.body);
			document.body.querySelector<HTMLElement>('[data-rail-key="alpha"]')?.click();
			await sleep(360);
			states.alphaFilteredFolded = snapshot(document.body);
			document.body.querySelector<HTMLElement>(".gui-model-sec-head")?.click();
			await sleep(480);
			states.alphaFilteredOpen = snapshot(document.body);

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
				// The wash sits on its icon, both axes and both sizes. A single
				// millipixel of layout rounding is expected; anything more is the wash
				// genuinely off its icon.
				thumbOffset: Math.max(
					Math.abs(all.thumbBox?.dx ?? 99),
					Math.abs(all.thumbBox?.dy ?? 99),
					Math.abs(all.thumbBox?.dw ?? 99),
					Math.abs(all.thumbBox?.dh ?? 99),
				),
				thumbOffsetBeta: Math.max(
					Math.abs(states.beta?.thumbBox?.dx ?? 99),
					Math.abs(states.beta?.thumbBox?.dy ?? 99),
					Math.abs(states.beta?.thumbBox?.dw ?? 99),
					Math.abs(states.beta?.thumbBox?.dh ?? 99),
				),
				thumbOffsetFav: Math.max(
					Math.abs(states.fav?.thumbBox?.dx ?? 99),
					Math.abs(states.fav?.thumbBox?.dy ?? 99),
					Math.abs(states.fav?.thumbBox?.dw ?? 99),
					Math.abs(states.fav?.thumbBox?.dh ?? 99),
				),
				// The rail really does overflow (so the feather contract above is not
				// vacuously true).
				railOverflows: (() => {
					const rail = body.querySelector<HTMLElement>(".gui-model-rail");
					return rail ? rail.scrollHeight > rail.clientHeight + 1 : false;
				})(),
				// The list and the rail feather their own edges.
				listFeather: all.listFeather,
				railFeather: all.railFeather,
				listMasked: all.listMasked,
				railFeatherTop: all.railFeather.top === "true",
				railFeatherBottom: all.railFeather.bottom === "true",
				listFeatherTop: all.listFeather.top === "true",
				listFeatherBottom: all.listFeather.bottom === "true",
				// The ladder is an inner concentric card, not a full-bleed band.
				// A fold that animates yields intermediate heights; a snap yields
				// the full height then zero.
				// Fold a provider, then filter to it: its rows may stay hidden, but the
				// header that owns the fold must survive the filter, and clicking it has
				// to bring the models back.
				alphaFoldedHeaders: states.alphaFolded?.headers ?? -1,
				alphaFilteredHeaders: states.alphaFilteredFolded?.headers ?? -1,
				alphaFilteredRows: states.alphaFilteredFolded?.rows ?? -1,
				alphaReopenedRows: states.alphaFilteredOpen?.rows ?? -1,
				foldMetrics,
				foldSamples,
				foldAnimated: foldSamples.filter(v => v > 0).length >= 3 && new Set(foldSamples).size >= 3,
				radiusLayers: all.radiusLayers,
				// One radius family inside one inset. The popup is xl (12) and
				// everything it holds is lg (8) sitting in its 4px bezel — the same
				// 16 → 12 step the composer takes, one rung down. A child at a
				// different inset (the search box used to be 12px in) or off the
				// ladder (a 7px row) is what reads as "the corners don't match".
				layerRadii: (() => {
					const layers = all.radiusLayers ?? {};
					const radii = Object.entries(layers)
						.filter(([name]) => name !== "popup" && name !== "rail")
						.map(([, text]) => Number.parseInt(/r=(\d+)/.exec(String(text))?.[1] ?? "-1", 10));
					return radii.length > 0 && radii.every(r => r === 8) ? 8 : radii.join(",");
				})(),
				// Only the menu's own content BLOCKS (search, ladder) are laid out
				// against the menu's padding box; the rail's 31px tiles sit inside
				// the rail's own padding and are not concentric children of the
				// popup, so they are excluded rather than averaged in.
				layerInsets: (() => {
					const layers = all.radiusLayers ?? {};
					const insets = Object.entries(layers)
						.filter(([name]) => name === "think" || name === "search")
						.map(([, text]) => Number.parseFloat(/inset=([\d.-]+)/.exec(String(text))?.[1] ?? "-1"));
					// Normalised out of the 0.96 enter scale the probe samples under.
					const seen = [...new Set(insets.map(v => Math.round(v / 0.96)))];
					return seen.join(",");
				})(),
				thinkConcentric: all.thinkConcentric,
				thinkBorderTop: all.thinkBorderTop,
				thinkOpaque: all.thinkOpaque,
				thinkInsetRim: all.thinkInsetRim,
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
			// A fold must EASE, not snap: the sampled inner height has to pass
			// through intermediate values on its way down. Zeroing the row cap in
			// the same render that started the fold made this a single 42 → 0 jump.
			foldAnimated: true,
			// Fold a provider, then filter TO it. Selecting a provider IS a request
			// to see its models, so the fold must not intercept it: the filtered
			// view shows the rows directly (no header, because there is nothing
			// left to fold — the rail already states the provider). The reported
			// bug was an empty list with no control at all.
			alphaFilteredRows: { min: 1 },
			alphaReopenedRows: { min: 1 },
			// Two fixed rows (all models, favorites) + one per provider.
			railItems: 11,
			railLabelsNonEmpty: true,
			railProviderLabels: ["alpha", "beta", "gamma", "delta", "epsilon", "zeta", "eta", "theta", "iota"],
			// One line per row: a two-line row made a 260-model list scroll like a
			// table.
			// The reference's row: one 34px line, so the probe allows its real size
			// plus the one-pixel optical rounding a headless frame reports.
			providerRowHeight: { min: 30, max: 36 },
			favoriteRowHeight: { min: 38, max: 46 },
			// Favorites + 3 provider groups: the pin gets its own foldable header.
			headersAll: 10,
			// 12 models + the pinned a1 also listed under alpha = 13 rows.
			rowsAll: 13,
			// The pinned a1 is listed in the favorites section AND under alpha:
			// one row for the pin + three in the provider group (regression 2).
			alphaRowsAll: 4,
			// The rail is icons only — a label line per provider made it a second
			// table; the mark plus the tooltip carries the name.
			railIconCount: 11,
			railLabels: 0,
			// Every row opens with the provider's brand mark (the chip that used to
			// repeat the section is gone).
			rowBrands: 13,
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
			// The wash is CENTRED on its icon: the two boxes coincide in both
			// axes and sizes. A padded-constant offset used to leave it half a
			// pixel off, which reads as "the highlight is not centred".
			// Half a pixel is the most layout rounding can round by; anything larger is
			// the wash genuinely sitting off its icon.
			thumbOffset: { max: 0.5 },
			thumbOffsetBeta: { max: 0.5 },
			thumbOffsetFav: { max: 0.5 },
			// Feather: the rail is short in this fixture, so only the LIST proves
			// the mask applied (it always overflows). The rail's attributes still
			// have to exist, which is what "the hook is subscribed" means.
			listMasked: true,
			// The rail overflows downward only (it starts at scroll 0), so its bottom
			// edge is the one that feathers.
			railFeatherTop: false,
			railFeatherBottom: true,
			railOverflows: true,
			// Inner card at the ladder's seat: pane radius == menu radius − menu
			// padding (0 = exactly concentric), no border-top band, a painted
			// surface, and an inset hairline rather than a drop shadow.
			// The true concentric value lands between two rungs of the 6-step ladder
			// (12 − 1px border − 4px bezel = 7), so a 1px step is the closest the
			// token scale can express and is what "visually concentric" means here.
			thinkConcentric: { max: 1 },
			thinkBorderTop: { max: 0 },
			thinkOpaque: true,
			thinkInsetRim: true,
			// Every surface in the menu rounds at the same rung (lg 8)...
			layerRadii: 8,
			// ...and they all sit at the same inset, so their corner arcs share a
			// centre with the popup they live in.
			layerInsets: "4",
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
