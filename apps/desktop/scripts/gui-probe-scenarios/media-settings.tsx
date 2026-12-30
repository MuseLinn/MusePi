/**
 * Media generation providers settings page (`设置 → 图像与视频生成`).
 *
 * Verifies the exact regressions reported from screenshots:
 *  - Hero card pointer-light `::after` ring hugs the outer card border
 *    instead of colliding with floating orb pseudo-elements.
 *  - Filter `Segmented` labels/badges never truncate (`scrollWidth <= clientWidth + 1`).
 *  - Toolbar add/collapse `Button` renders a valid sprite icon (`#oc-add` / `#oc-close`).
 *  - `<Card>` surfaces keep non-zero padding regardless of CSS chunk order.
 *  - Custom provider card shows tactile multi-select capability pills and password toggle.
 */
import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import MediaSettingsPage from "../../src/plugins/ui-settings-media/page";
import { clickText, type GuiScenario, mount, readBox } from "../gui-probe-helpers";

const FIXTURE_PROVIDERS = {
	builtin: [
		{
			id: "agnes",
			label: "Agnes",
			kind: "image" as const,
			source: "builtin" as const,
			authType: "apiKey" as const,
			configured: true,
			models: ["agnes-image-2.1-flash", "agnes-image-2.0"],
		},
		{
			id: "agnes",
			label: "Agnes",
			kind: "video" as const,
			source: "builtin" as const,
			authType: "apiKey" as const,
			configured: true,
			models: ["agnes-video-v2.0"],
		},
		{
			id: "agnes-global",
			label: "Agnes (Global)",
			kind: "image" as const,
			source: "builtin" as const,
			authType: "apiKey" as const,
			configured: true,
			models: ["agnes-image-2.1-flash"],
		},
		{
			id: "agnes-global",
			label: "Agnes (Global)",
			kind: "video" as const,
			source: "builtin" as const,
			authType: "apiKey" as const,
			configured: true,
			models: ["agnes-video-v2.0"],
		},
		{
			id: "openai",
			label: "OpenAI",
			kind: "image" as const,
			source: "builtin" as const,
			authType: "apiKey" as const,
			configured: false,
		},
		{
			id: "openai-codex",
			label: "OpenAI Codex (ChatGPT)",
			kind: "image" as const,
			source: "builtin" as const,
			authType: "oauth" as const,
			configured: false,
		},
		{
			id: "antigravity",
			label: "Antigravity",
			kind: "image" as const,
			source: "builtin" as const,
			authType: "oauth" as const,
			configured: false,
		},
		{
			id: "xai",
			label: "xAI Grok Imagine",
			kind: "image" as const,
			source: "builtin" as const,
			authType: "both" as const,
			configured: false,
		},
		{
			id: "gemini",
			label: "Gemini",
			kind: "image" as const,
			source: "builtin" as const,
			authType: "apiKey" as const,
			configured: false,
		},
		{
			id: "openrouter",
			label: "OpenRouter",
			kind: "image" as const,
			source: "builtin" as const,
			authType: "apiKey" as const,
			configured: false,
		},
		{
			id: "minimax",
			label: "MiniMax",
			kind: "image" as const,
			source: "builtin" as const,
			authType: "apiKey" as const,
			configured: false,
		},
		{
			id: "meta",
			label: "Meta Muse Image",
			kind: "image" as const,
			source: "builtin" as const,
			authType: "apiKey" as const,
			configured: false,
		},
	],
	extension: [],
};

function makeRpc(): RpcClient {
	return {
		request: async (method: string) => {
			if (method === "media.providers") return FIXTURE_PROVIDERS;
			if (method === "settings.get") return {};
			return {};
		},
		addEventListener: () => () => {},
	} as unknown as RpcClient;
}

const wrap = (node: React.ReactNode) => (
	<div className="gui-media-probe-shell" style={{ padding: "18px 20px", maxWidth: "780px", width: "100%" }}>
		{node}
	</div>
);

function inspectMedia(body: ParentNode) {
	const banner = body.querySelector<HTMLElement>(".gui-media-banner");
	const afterStyle = banner ? getComputedStyle(banner, "::after") : null;
	const afterWidth = afterStyle ? Number.parseFloat(afterStyle.width) : 0;
	const bannerWidth = banner ? banner.getBoundingClientRect().width : 0;
	const segItems = Array.from(body.querySelectorAll<HTMLElement>(".gui-seg-item"));
	const segClipped = segItems.some(el => {
		const lbl = el.querySelector<HTMLElement>(".gui-seg-item-label");
		return lbl ? lbl.scrollWidth > lbl.clientWidth + 1 : el.scrollWidth > el.clientWidth + 1;
	});
	const addBtn = body.querySelector<HTMLButtonElement>(".gui-media-toolbar .gui-pbtn");
	const addIconHref = addBtn?.querySelector("svg use")?.getAttribute("href") ?? "";
	const activeCard = body.querySelector<HTMLElement>(".gui-media-provider--on");
	const routingCard = body.querySelector<HTMLElement>(".gui-media-routing-card");
	const customCard = body.querySelector<HTMLElement>(".gui-media-custom-card");
	const docOverflow = document.documentElement.scrollWidth > document.documentElement.clientWidth + 1;
	const imageOrderChips = body.querySelectorAll('[data-media-order-kind="image"] .gui-media-order-chip').length;
	return {
		bannerWidth,
		afterWidth,
		afterMatchesBanner: bannerWidth > 0 && Math.abs(afterWidth - bannerWidth) <= 4,
		afterAnimation: afterStyle?.animationName ?? "",
		afterFilter: afterStyle?.filter ?? "",
		segClipped,
		segCount: segItems.length,
		addIconHref,
		activeCardPadTop: activeCard ? Number.parseFloat(getComputedStyle(activeCard).paddingTop) : 0,
		routingCardPadTop: routingCard ? Number.parseFloat(getComputedStyle(routingCard).paddingTop) : 0,
		customCardPadTop: customCard ? Number.parseFloat(getComputedStyle(customCard).paddingTop) : 0,
		hasSecretToggle: body.querySelector(".gui-media-custom-card .gui-media-secret-toggle") !== null,
		imageOrderChips,
		docOverflow,
		bannerBox: readBox(banner),
	};
}

const scenarios = {
	"default-ready": {
		capture: ".gui-media-probe-shell",
		async render(root: HTMLElement) {
			await mount(wrap(<MediaSettingsPage rpc={makeRpc()} />), root);
			await new Promise(resolve => setTimeout(resolve, 60));
		},
		async measure(body: ParentNode) {
			const m = inspectMedia(body);
			return {
				elements: {
					check: {
						box: m.bannerBox,
						segClipped: m.segClipped,
						afterMatchesBanner: m.afterMatchesBanner,
						afterAnimation: m.afterAnimation,
						afterFilter: m.afterFilter,
						addIconHref: m.addIconHref,
						activeCardPadTop: m.activeCardPadTop,
						routingCardPadTop: m.routingCardPadTop,
						docOverflow: m.docOverflow,
						imageOrderChips: m.imageOrderChips,
					},
				},
			};
		},
		expect: {
			check: {
				segClipped: false,
				afterMatchesBanner: true,
				afterAnimation: "none",
				afterFilter: "none",
				addIconHref: "#oc-add",
				activeCardPadTop: { min: 14 },
				routingCardPadTop: { min: 10 },
				docOverflow: false,
				imageOrderChips: 2,
			},
		},
	},

	"custom-form-open": {
		capture: ".gui-media-probe-shell",
		async render(root: HTMLElement) {
			await mount(wrap(<MediaSettingsPage rpc={makeRpc()} />), root);
			await new Promise(resolve => setTimeout(resolve, 60));
			await clickText(root, ".gui-media-toolbar button", t("settings.mediaCustomProvidersAdd"));
			await new Promise(resolve => setTimeout(resolve, 320));
		},
		async measure(body: ParentNode) {
			const m = inspectMedia(body);
			return {
				elements: {
					check: {
						box: m.bannerBox,
						addIconHref: m.addIconHref,
						customCardPadTop: m.customCardPadTop,
						hasSecretToggle: m.hasSecretToggle,
						segClipped: m.segClipped,
						docOverflow: m.docOverflow,
					},
				},
			};
		},
		expect: {
			check: {
				addIconHref: "#oc-close",
				customCardPadTop: { min: 14 },
				hasSecretToggle: true,
				segClipped: false,
				docOverflow: false,
			},
		},
	},
};

export default scenarios satisfies Record<string, GuiScenario>;
