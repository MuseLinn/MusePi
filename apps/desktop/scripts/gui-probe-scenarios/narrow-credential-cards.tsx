/**
 * W518 extreme-narrow regression: one-time code, browser handoff and
 * credential-use cards in a 222px chat column (the `.gui-approval-wrap` inside
 * is ~194px wide) plus 320px baselines that must keep the normal narrow card
 * untouched.
 *
 * Before W518 the ~194px cards wrapped the handoff title mid-word and
 * ellipsized `login.example.com` to `login.exam…`. The compact container rules
 * only apply when the wrapper is <= 250px, so the 320px baselines assert the
 * original 15.5px title / inline chip layout.
 */
import { BrowserHandoffCard } from "@musepi/client-core/src/components/BrowserHandoffCard";
import { CredentialUseCard } from "@musepi/client-core/src/components/CredentialUseCard";
import { OneTimeCodeCard } from "@musepi/client-core/src/components/OneTimeCodeCard";
import {
	type GuiScenario,
	clickText,
	countAll,
	mount,
	readElement,
} from "../gui-probe-helpers";

const noop = async (): Promise<void> => {};

const SELECTORS = {
	card: ".gui-cred-card",
	tile: ".gui-cred-tile",
	title: ".gui-cred-title",
	identity: ".gui-cred-identity",
	heading: ".gui-cred-heading",
	chip: ".gui-cred-chip",
};

function column(root: HTMLElement, width: number): void {
	// The probe root is the chat column; the card's wrapper adds its own 14px
	// side margins, exactly as in the composer.
	root.style.width = `${width}px`;
}

function cardOverflow(body: ParentNode): number {
	const card = body.querySelector<HTMLElement>(".gui-cred-card");
	const wrap = body.querySelector<HTMLElement>(".gui-cred-wrap");
	if (!card) return 0;
	return Math.max(
		card.scrollWidth - card.clientWidth,
		wrap ? wrap.scrollWidth - wrap.clientWidth : 0,
	);
}

function snap(body: ParentNode): Record<string, unknown> {
	const card = body.querySelector<HTMLElement>(".gui-cred-card");
	const title = body.querySelector<HTMLElement>(".gui-cred-title");
	const identity = body.querySelector<HTMLElement>(".gui-cred-identity");
	const heading = body.querySelector<HTMLElement>(".gui-cred-heading");
	const chip = body.querySelector<HTMLElement>(".gui-cred-chip");
	const titleStyle = title ? getComputedStyle(title) : null;
	const identityStyle = identity ? getComputedStyle(identity) : null;
	const titleRect = title?.getBoundingClientRect();
	const identityRect = identity?.getBoundingClientRect();
	const headingRect = heading?.getBoundingClientRect();
	const chipRect = chip?.getBoundingClientRect();
	return {
		elements: {
			card: readElement(card),
			tile: readElement(body.querySelector(".gui-cred-tile")),
			title: readElement(title),
			identity: readElement(identity),
			heading: readElement(heading),
			chip: readElement(chip),
		},
		cardWidth: card ? Math.round(card.getBoundingClientRect().width) : 0,
		titleText: title?.textContent ?? null,
		titleFont: titleStyle?.fontSize ?? null,
		titleHeight: titleRect ? Math.round(titleRect.height * 10) / 10 : 0,
		identityText: identity?.textContent ?? null,
		identityClipped: identity ? identity.scrollWidth > identity.clientWidth + 1 : false,
		identityHeight: identityRect ? Math.round(identityRect.height * 10) / 10 : 0,
		identityWhiteSpace: identityStyle?.whiteSpace ?? null,
		identityTextOverflow: identityStyle?.textOverflow ?? null,
		chipText: chip?.textContent ?? null,
		chipPresent: chip !== null,
		chipBelowHeading:
			chipRect !== undefined && headingRect !== undefined
				? chipRect.top >= headingRect.bottom - 1
				: false,
		titleAttrs: countAll(body, "[title]"),
		primaryCount: countAll(body, ".gui-btn-primary"),
		overflowPx: cardOverflow(body),
	};
}

const CODE_WIDTH = { min: 180, max: 330 };

export default {
	"code-fill-222": {
		capture: ".gui-cred-card",
		async render(root) {
			column(root, 222);
			await mount(
				<OneTimeCodeCard
					request={{
						requestId: "n1",
						purpose: "登录时填写邮箱收到的验证码。",
						origin: "https://login.example.com/inbox",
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
			cardWidth: CODE_WIDTH,
			titleText: "需要一次性验证码",
			titleFont: "14px",
			titleHeight: { max: 24 },
			identityText: "login.example.com",
			identityClipped: false,
			identityTextOverflow: "clip",
			identityWhiteSpace: "normal",
			titleAttrs: 0,
			primaryCount: 1,
			overflowPx: 0,
		},
	},

	"handoff-pending-222": {
		capture: ".gui-cred-card",
		async render(root) {
			column(root, 222);
			await mount(
				<BrowserHandoffCard
					request={{
						requestId: "n2",
						reason: "请在浏览器里完成两步验证后继续。",
						origin: "https://login.example.com/sign-in",
					}}
					onTakeOver={noop}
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
			cardWidth: CODE_WIDTH,
			titleText: "需要接管浏览器",
			titleFont: "14px",
			titleHeight: { max: 24 },
			identityText: "login.example.com",
			identityClipped: false,
			chipPresent: true,
			chipText: "待接管",
			chipBelowHeading: true,
			titleAttrs: 0,
			primaryCount: 1,
			overflowPx: 0,
		},
	},

	"handoff-taken-222": {
		capture: ".gui-cred-card",
		async render(root) {
			column(root, 222);
			await mount(
				<BrowserHandoffCard
					request={{
						requestId: "n3",
						reason: "请在浏览器里完成两步验证后继续。",
						origin: "https://login.example.com/sign-in",
					}}
					onTakeOver={noop}
					onAnswer={noop}
					onSettled={noop}
				/>,
				root,
			);
			await clickText(root, "button", "接管浏览器");
		},
		async measure(body) {
			return snap(body);
		},
		expect: {
			cardWidth: CODE_WIDTH,
			titleText: "已接管浏览器",
			titleFont: "14px",
			titleHeight: { max: 24 },
			identityText: "login.example.com",
			identityClipped: false,
			chipPresent: true,
			chipText: "已接管",
			chipBelowHeading: true,
			titleAttrs: 0,
			primaryCount: 1,
			overflowPx: 0,
		},
	},

	"use-contact-222": {
		capture: ".gui-cred-card",
		async render(root) {
			column(root, 222);
			await mount(
				<CredentialUseCard
					request={{
						requestId: "n4",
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
			cardWidth: CODE_WIDTH,
			titleText: "使用联系人信息？",
			titleFont: "14px",
			titleHeight: { max: 24 },
			identityText: "checkout.example.org",
			identityClipped: false,
			chipPresent: false,
			titleAttrs: 0,
			primaryCount: 1,
			overflowPx: 0,
		},
	},

	"code-fill-320": {
		capture: ".gui-cred-card",
		async render(root) {
			column(root, 320);
			await mount(
				<OneTimeCodeCard
					request={{
						requestId: "n5",
						purpose: "登录时填写邮箱收到的验证码。",
						origin: "https://login.example.com/inbox",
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
			cardWidth: { min: 288, max: 296 },
			titleText: "需要一次性验证码",
			titleFont: "15.5px",
			titleHeight: { max: 24 },
			identityText: "login.example.com",
			titleAttrs: 0,
			primaryCount: 1,
			overflowPx: 0,
		},
	},

	"handoff-taken-320": {
		capture: ".gui-cred-card",
		async render(root) {
			column(root, 320);
			await mount(
				<BrowserHandoffCard
					request={{
						requestId: "n6",
						reason: "请在浏览器里完成两步验证后继续。",
						origin: "https://login.example.com/sign-in",
					}}
					onTakeOver={noop}
					onAnswer={noop}
					onSettled={noop}
				/>,
				root,
			);
			await clickText(root, "button", "接管浏览器");
		},
		async measure(body) {
			return snap(body);
		},
		expect: {
			cardWidth: { min: 288, max: 296 },
			titleText: "已接管浏览器",
			titleFont: "15.5px",
			titleHeight: { max: 24 },
			identityText: "login.example.com",
			chipPresent: true,
			chipText: "已接管",
			chipBelowHeading: false,
			titleAttrs: 0,
			primaryCount: 1,
			overflowPx: 0,
		},
	},
} satisfies Record<string, GuiScenario>;
