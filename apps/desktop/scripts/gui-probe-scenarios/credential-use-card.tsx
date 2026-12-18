/**
 * W508 credential-use confirmation card (payment card / contact, asked every
 * time). Real component + real stylesheet in headless Chromium:
 *
 * - card-pending / contact-pending: the two questions (tile, mono origin host,
 *   entry-name pill, summary, "Will fill in:" labels, lock note, two answers)
 * - error: a failed answer stays on the card with role="alert" for retry
 * - allowed / denied: the 42px role="status" line after each decision
 * - long-content: long name / summary / field labels wrap without overflow
 *
 * `--width 1180` is the desktop run; `--width 860` is the narrow run, where the
 * root is capped at 320px so the card renders at the narrow dock width.
 */
import { CredentialUseCard } from "@musepi/client-core/src/components/CredentialUseCard";
import {
	type GuiScenario,
	clickText,
	countAll,
	measure,
	mount,
} from "../gui-probe-helpers";

const SELECTORS = {
	card: ".gui-cred-card",
	tile: ".gui-cred-tile",
	title: ".gui-cred-title",
	identity: ".gui-cred-identity",
	entryName: ".gui-cred-use-name",
	summary: ".gui-cred-use-summary",
	fields: ".gui-cred-use-fields",
	note: ".gui-cred-note",
	primary: ".gui-btn-primary",
	skip: ".gui-cred-skip",
	cancel: ".gui-cred-cancel",
	actions: ".gui-cred-actions",
	error: ".gui-cred-error",
	settled: ".gui-cred-card--settled",
	statusIcon: ".gui-cred-status-icon",
	statusText: ".gui-cred-status-text",
};

const noop = async (): Promise<void> => {};

function sizeRoot(root: HTMLElement): void {
	root.style.width = "100%";
	if (typeof window !== "undefined" && window.innerWidth < 1000) root.style.maxWidth = "320px";
}

function cardOverflow(body: ParentNode): number {
	const card = body.querySelector<HTMLElement>(".gui-cred-card");
	if (!card) return 0;
	const wrap = body.querySelector<HTMLElement>(".gui-approval-wrap") ?? card;
	return Math.max(card.scrollWidth - card.clientWidth, wrap.scrollWidth - wrap.clientWidth);
}

function snap(body: ParentNode): Record<string, unknown> {
	const card = body.querySelector<HTMLElement>(".gui-cred-card");
	const alert = body.querySelector('[role="alert"]');
	const settled = body.querySelector(".gui-cred-card--settled");
	const primary = body.querySelector<HTMLButtonElement>(".gui-btn-primary");
	const skip = body.querySelector<HTMLButtonElement>(".gui-cred-skip");
	return {
		elements: measure(body, SELECTORS),
		titleText: body.querySelector(".gui-cred-title")?.textContent ?? null,
		identityText: body.querySelector(".gui-cred-identity")?.textContent ?? null,
		nameText: body.querySelector(".gui-cred-use-name")?.textContent ?? null,
		summaryText: body.querySelector(".gui-cred-use-summary")?.textContent ?? null,
		fieldsText: body.querySelector(".gui-cred-use-fields")?.textContent ?? null,
		noteText: body.querySelector(".gui-cred-note")?.textContent ?? null,
		iconHref: body.querySelector(".gui-cred-tile use")?.getAttribute("href") ?? null,
		errorText: alert?.textContent ?? null,
		errorRole: alert?.getAttribute("role") ?? null,
		errorCount: countAll(body, '[role="alert"]'),
		primaryText: primary?.textContent ?? null,
		primaryDisabled: primary?.disabled ?? false,
		skipText: skip?.textContent ?? null,
		skipDisabled: skip?.disabled ?? false,
		primaryCount: countAll(body, ".gui-btn-primary"),
		buttonCount: countAll(body, "button"),
		titleAttrs: countAll(body, "[title]"),
		statusLine: body.querySelector(".gui-cred-status-text")?.textContent ?? null,
		statusRole: settled?.getAttribute("role") ?? null,
		ariaLive: settled?.getAttribute("aria-live") ?? null,
		statusIconHref: body.querySelector(".gui-cred-status-icon use")?.getAttribute("href") ?? null,
		settledPresent: settled !== null,
		cardWidth: card ? Math.round(card.getBoundingClientRect().width) : 0,
		cardHeight: card ? Math.round(card.getBoundingClientRect().height) : 0,
		overflowPx: cardOverflow(body),
	};
}

const SETTLED_CARD = { "box.h": { min: 40, max: 60 }, "box.w": { min: 280, max: 470 } };

const LONG_NAME = "CORPORATE_TRAVEL_CARD_FOR_INTERNATIONAL_BOOKINGS_2028_PRIMARY_ACCOUNT";
const LONG_SUMMARY =
	"Visa •••• 4242 · 12/2028 · 旅行与差旅专用卡，仅用于公司预订与报销；补充说明：https://example.com/very/long/path/without/any/spaces/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const LONG_FIELDS = [
	"卡号",
	"有效期（月/年）",
	"安全码（卡片背面 3–4 个数字）",
	"持卡人姓名",
	"账单邮寄地址（需与发卡行登记一致）",
	"账单邮编",
];

export default {
	"card-pending": {
		capture: ".gui-cred-card",
		async render(root) {
			sizeRoot(root);
			await mount(
				<CredentialUseCard
					request={{
						requestId: "u1",
						kind: "card",
						name: "VISA_PERSONAL",
						origin: "https://shop.example.com:8443/checkout",
						summary: "Visa •••• 4242 · 12/2028",
						fields: ["卡号", "有效期", "安全码"],
					}}
					onAnswer={noop}
					onSettled={noop}
				/>,
				root,
			);
		},
		async measure(body) {
			return snap(body);
		},
		expect: {
			card: { "box.w": { min: 280, max: 470 }, "box.h": { min: 170, max: 340 } },
			tile: { "box.w": { min: 34, max: 38 }, "box.h": { min: 34, max: 38 } },
			titleText: "使用这张卡？",
			identityText: "shop.example.com:8443",
			nameText: "VISA_PERSONAL",
			summaryText: "Visa •••• 4242 · 12/2028",
			fieldsText: "将填入：卡号 · 有效期 · 安全码",
			noteText: "只填入当前浏览器页面，不会自动提交或支付。",
			iconHref: "#oc-briefcase",
			primaryText: "允许这次使用",
			skipText: "不用了",
			primaryCount: 1,
			buttonCount: 2,
			primaryDisabled: false,
			skipDisabled: false,
			titleAttrs: 0,
			errorCount: 0,
			settledPresent: false,
			actions: { display: "flex" },
			note: { display: "flex" },
			overflowPx: 0,
		},
	},

	"contact-pending": {
		capture: ".gui-cred-card",
		async render(root) {
			sizeRoot(root);
			await mount(
				<CredentialUseCard
					request={{
						requestId: "u2",
						kind: "contact",
						name: "HOME_ADDRESS",
						origin: "https://checkout.example.org/pay",
						summary: "联系人 · 李雷",
						fields: ["姓名", "邮箱", "电话"],
					}}
					onAnswer={noop}
					onSettled={noop}
				/>,
				root,
			);
		},
		async measure(body) {
			return snap(body);
		},
		expect: {
			card: { "box.w": { min: 280, max: 470 }, "box.h": { min: 170, max: 340 } },
			tile: { "box.w": { min: 34, max: 38 }, "box.h": { min: 34, max: 38 } },
			titleText: "使用联系人信息？",
			identityText: "checkout.example.org",
			nameText: "HOME_ADDRESS",
			summaryText: "联系人 · 李雷",
			fieldsText: "将填入：姓名 · 邮箱 · 电话",
			noteText: "只填入当前浏览器页面，不会自动提交或支付。",
			iconHref: "#oc-user",
			primaryText: "允许这次使用",
			skipText: "不用了",
			primaryCount: 1,
			buttonCount: 2,
			titleAttrs: 0,
			errorCount: 0,
			settledPresent: false,
			overflowPx: 0,
		},
	},

	error: {
		capture: ".gui-cred-card",
		async render(root) {
			sizeRoot(root);
			await mount(
				<CredentialUseCard
					request={{
						requestId: "u3",
						kind: "card",
						name: "VISA_PERSONAL",
						origin: "https://shop.example.com/checkout",
						summary: "Visa •••• 4242 · 12/2028",
						fields: ["卡号", "有效期", "安全码"],
					}}
					onAnswer={async () => {
						throw new Error("This card could not be used right now.");
					}}
					onSettled={noop}
				/>,
				root,
			);
			await clickText(root, "button", "允许这次使用");
		},
		async measure(body) {
			return snap(body);
		},
		expect: {
			errorText: "This card could not be used right now.",
			errorRole: "alert",
			errorCount: 1,
			settledPresent: false,
			primaryText: "允许这次使用",
			primaryDisabled: false,
			skipText: "不用了",
			skipDisabled: false,
			summaryText: "Visa •••• 4242 · 12/2028",
			primaryCount: 1,
			buttonCount: 2,
			overflowPx: 0,
		},
	},

	allowed: {
		capture: ".gui-cred-card",
		async render(root) {
			sizeRoot(root);
			await mount(
				<CredentialUseCard
					request={{
						requestId: "u4",
						kind: "card",
						name: "VISA_PERSONAL",
						origin: "https://shop.example.com/checkout",
						summary: "Visa •••• 4242 · 12/2028",
						fields: ["卡号", "有效期", "安全码"],
					}}
					onAnswer={noop}
					onSettled={noop}
				/>,
				root,
			);
			await clickText(root, "button", "允许这次使用");
		},
		async measure(body) {
			return snap(body);
		},
		expect: {
			card: SETTLED_CARD,
			settled: { display: "flex", ...SETTLED_CARD },
			settledPresent: true,
			statusRole: "status",
			ariaLive: "polite",
			statusLine: "已允许 · 仅填入当前页面",
			statusIconHref: "#oc-check",
			primaryCount: 0,
			buttonCount: 0,
			overflowPx: 0,
		},
	},

	denied: {
		capture: ".gui-cred-card",
		async render(root) {
			sizeRoot(root);
			await mount(
				<CredentialUseCard
					request={{
						requestId: "u5",
						kind: "card",
						name: "VISA_PERSONAL",
						origin: "https://shop.example.com/checkout",
						summary: "Visa •••• 4242 · 12/2028",
						fields: ["卡号", "有效期", "安全码"],
					}}
					onAnswer={noop}
					onSettled={noop}
				/>,
				root,
			);
			await clickText(root, "button", "不用了");
		},
		async measure(body) {
			return snap(body);
		},
		expect: {
			card: SETTLED_CARD,
			settled: { display: "flex", ...SETTLED_CARD },
			settledPresent: true,
			statusRole: "status",
			ariaLive: "polite",
			statusLine: "已拒绝 · 不会写入页面",
			statusIconHref: "#oc-close",
			primaryCount: 0,
			buttonCount: 0,
			overflowPx: 0,
		},
	},

	"long-content": {
		capture: ".gui-cred-card",
		async render(root) {
			sizeRoot(root);
			await mount(
				<CredentialUseCard
					request={{
						requestId: "u6",
						kind: "card",
						name: LONG_NAME,
						origin: "https://checkout.a-very-long-subdomain.example.com:8443/pay",
						summary: LONG_SUMMARY,
						fields: LONG_FIELDS,
					}}
					onAnswer={noop}
					onSettled={noop}
				/>,
				root,
			);
		},
		async measure(body) {
			return snap(body);
		},
		expect: {
			card: { "box.w": { min: 280, max: 470 } },
			titleText: "使用这张卡？",
			identityText: "checkout.a-very-long-subdomain.example.com:8443",
			nameText: LONG_NAME,
			summaryText: LONG_SUMMARY,
			fieldsText: `将填入：${LONG_FIELDS.join(" · ")}`,
			iconHref: "#oc-briefcase",
			primaryText: "允许这次使用",
			skipText: "不用了",
			primaryCount: 1,
			buttonCount: 2,
			titleAttrs: 0,
			errorCount: 0,
			overflowPx: 0,
		},
	},
} satisfies Record<string, GuiScenario>;
