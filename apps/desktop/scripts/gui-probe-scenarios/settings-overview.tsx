/**
 * Settings overview page, as the settings shell renders it.
 *
 * The page used to open on two 11px accent pills (`gui-group-label`, the
 * session-list group badge) with a bare faint sentence under the first, while
 * every other settings page opens on a 15px/600 section title. These
 * scenarios pin the converged shape: standard section titles (no pill
 * border/radius), attention items as full agent-card rows, status readouts
 * on the usage stat-card face, and quick links as real button cards — at
 * desktop width, in both themes.
 */
import OverviewSettingsPage from "../../src/plugins/ui-settings-overview/page";
import { countAll, type GuiScenario, measure, mount, sleep } from "../gui-probe-helpers";

/** A canned RpcClient: resolves each read the page makes, nothing else. */
function fakeRpc(replies: Record<string, unknown>) {
	return {
		request: async (method: string) =>
			method in replies ? replies[method] : Promise.reject(new Error(`unexpected ${method}`)),
	} as never;
}

const healthyRpc = () =>
	fakeRpc({
		"memory.status": { id: "local", status: { backend: "local", active: true, projectLessons: 3, globalLessons: 4 } },
		"bot.list": [{ id: "main", name: "鲸娘主人" }],
		"connectors.list": {
			servers: [
				{ name: "GitHub", status: "connected" },
				{ name: "Mail", status: "disconnected" },
			],
		},
		"models.listAvailable": Array.from({ length: 12 }, (_, i) => ({
			id: `m${i}`,
			providerLabel: i < 6 ? "DeepSeek" : i < 10 ? "Magpie" : "Custom",
		})),
		"stats.dashboard": {
			overall: {
				totalInputTokens: 1000,
				totalOutputTokens: 500,
				totalCacheReadTokens: 200,
				totalCacheWriteTokens: 100,
			},
			timeSeries: [{ timestamp: Date.now(), tokens: 1800, requests: 3 }],
		},
	});

const attentionRpc = () =>
	fakeRpc({
		"memory.status": { id: "off", status: { backend: "off", active: false } },
		"bot.list": [{ id: "main", name: "鲸娘主人" }],
		"connectors.list": { servers: [{ status: "disconnected" }, { status: "disconnected" }] },
		"models.listAvailable": [],
		"stats.dashboard": {
			overall: { totalInputTokens: 0, totalOutputTokens: 0, totalCacheReadTokens: 0, totalCacheWriteTokens: 0 },
			timeSeries: [],
		},
	});

const FIRST_TITLE = ".gui-overview .gui-settings-section:first-of-type .gui-settings-section-title";

const SELECTORS = {
	root: ".gui-overview",
	title: FIRST_TITLE,
	attention: ".gui-overview-attention",
	firstLink: ".gui-overview-link",
	firstStat: ".gui-overview-card",
};

function extraMeasure(body: ParentNode) {
	const title = body.querySelector<HTMLElement>(FIRST_TITLE);
	const root = body.querySelector<HTMLElement>(".gui-overview");
	const titleStyle = title ? getComputedStyle(title) : null;
	return {
		titleFontSize: titleStyle?.fontSize ?? "",
		titleFontWeight: titleStyle?.fontWeight ?? "",
		// The pill this page used to wear carried a 1px border and a 999px
		// radius; the standard section title carries neither.
		titleBorderTopWidth: titleStyle?.borderTopWidth ?? "",
		overflowX: root ? root.scrollWidth - root.clientWidth : -1,
		statValues: Array.from(body.querySelectorAll(".gui-overview-card-number")).map(el => el.textContent ?? ""),
		// Cards wear the on-pane glass edge (inset bands), never a flat border.
		cardHasInsetEdge: (() => {
			const card = body.querySelector<HTMLElement>(".gui-overview-card");
			return card && getComputedStyle(card).boxShadow.includes("inset") ? 1 : 0;
		})(),
		// No gradient wash: the diagonal sheen layer that used to ride these
		// faces (on ::before, so the element's own background reads clean
		// either way) is gone — the flat on-pane tint carries the face, like
		// the inputs. Both layers must measure "none".
		cardGradientFree: (() => {
			const card = body.querySelector<HTMLElement>(".gui-overview-card");
			if (!card) return "missing";
			const own = getComputedStyle(card).backgroundImage;
			const sheen = getComputedStyle(card, "::before").backgroundImage;
			return own === "none" && sheen === "none" ? "none" : `own=${own} before=${sheen}`;
		})(),
	};
}

/**
 * The probe body centres `#root` as a flex item, so an unwrapped page
 * shrink-wraps to its grid floors (210px) and measures a phone layout at
 * desktop width. The settings content column is 840px by token, so the
 * stage is 840px — the same fixed-stage pattern bot-settings-dialog uses —
 * and the `box.w` assertions below pin that the stage really filled.
 */
const page = (rpc: ReturnType<typeof fakeRpc>) => (
	<div style={{ width: 840 }}>
		<OverviewSettingsPage rpc={rpc} cwd="/tmp" />
	</div>
);

const scenarios = {
	"settings-overview-clear": {
		capture: ".gui-overview",
		async render(root: HTMLElement) {
			await mount(page(healthyRpc()), root);
			await sleep(120);
		},
		async measure(body: ParentNode) {
			return {
				elements: measure(body, SELECTORS),
				...extraMeasure(body),
				statCount: countAll(body, ".gui-overview-card"),
				linkCount: countAll(body, ".gui-overview-link"),
				attentionCount: countAll(body, ".gui-overview-attention"),
			};
		},
		expect: {
			titleFontSize: "15px",
			titleFontWeight: "600",
			titleBorderTopWidth: "0px",
			title: { borderRadius: "0px" },
			root: { "box.w": { min: 800 } },
			// A full card row, not the old bare faint sentence.
			attention: { "box.h": { min: 54 } },
			// Quick links are button cards with a tile, title and chevron.
			firstLink: { "box.h": { min: 50 }, cursor: "pointer" },
			// Six glance cards (models/connectors/usage/bots/lessons/appearance)
			// on the glass face.
			statCount: 6,
			cardHasInsetEdge: 1,
			cardGradientFree: "none",
			linkCount: 6,
			attentionCount: 1,
			overflowX: { max: 0 },
		},
	},
	"settings-overview-attention": {
		capture: ".gui-overview",
		async render(root: HTMLElement) {
			await mount(page(attentionRpc()), root);
			await sleep(120);
		},
		async measure(body: ParentNode) {
			return {
				elements: measure(body, SELECTORS),
				...extraMeasure(body),
				statCount: countAll(body, ".gui-overview-card"),
				linkCount: countAll(body, ".gui-overview-link"),
				attentionCount: countAll(body, ".gui-overview-attention"),
			};
		},
		expect: {
			// Memory off, no models, no connected connector: three action rows.
			attentionCount: 3,
			attention: { "box.h": { min: 54 } },
			// The lessons card hides while memory is off (the attention
			// card above already carries that state), leaving five cards.
			statCount: 5,
			cardHasInsetEdge: 1,
			cardGradientFree: "none",
			linkCount: 6,
			overflowX: { max: 0 },
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
