/**
 * W505 credential cards: one-time code and browser handoff.
 *
 * Real components + the real stylesheet in headless Chromium, at every state
 * the reader meets: the code form (focused input, format error, submit error,
 * received line, long purpose) and the handoff flow (waiting, failed takeover,
 * in control, handed back, skipped, no origin, long reason). Assertions cover
 * structure, copy, roles, disabled state, focus and zero horizontal overflow.
 *
 * Both runs are the same scenario file: `--width 1180` (desktop, 460px card)
 * and `--width 860` (root constrained to 320px to emulate the narrow column).
 */
import { BrowserHandoffCard } from "@musepi/client-core/src/components/BrowserHandoffCard";
import { OneTimeCodeCard } from "@musepi/client-core/src/components/OneTimeCodeCard";
import {
	type GuiScenario,
	clickText,
	countAll,
	measure,
	mount,
	typeInto,
} from "../gui-probe-helpers";

const SELECTORS = {
	card: ".gui-cred-card",
	tile: ".gui-cred-tile",
	title: ".gui-cred-title",
	identity: ".gui-cred-identity",
	chip: ".gui-cred-chip",
	purpose: ".gui-cred-purpose",
	instruction: ".gui-cred-instruction",
	input: ".gui-cred-code-input",
	inputrow: ".gui-cred-inputrow",
	inputactions: ".gui-cred-inputactions",
	actions: ".gui-cred-actions",
	primary: ".gui-btn-primary",
	cancel: ".gui-cred-cancel",
	skip: ".gui-cred-skip",
	note: ".gui-cred-note",
	error: ".gui-cred-error",
	settled: ".gui-cred-card--settled",
	statusIcon: ".gui-cred-status-icon",
	statusText: ".gui-cred-status-text",
};

const noop = async (): Promise<void> => {};

/** The dock column is full width: desktop run reaches the 460px card; narrow caps at 320. */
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
	const input = body.querySelector<HTMLInputElement>(".gui-cred-code-input");
	const chip = body.querySelector(".gui-cred-chip");
	const alert = body.querySelector('[role="alert"]');
	const settled = body.querySelector(".gui-cred-card--settled");
	const primary = body.querySelector<HTMLButtonElement>(".gui-btn-primary");
	return {
		elements: measure(body, SELECTORS),
		titleText: body.querySelector(".gui-cred-title")?.textContent ?? null,
		identityText: body.querySelector(".gui-cred-identity")?.textContent ?? null,
		chipText: chip?.textContent ?? null,
		chipActive: chip?.classList.contains("gui-cred-chip--active") ?? false,
		purposeText: body.querySelector(".gui-cred-purpose")?.textContent ?? null,
		instructionText: body.querySelector(".gui-cred-instruction")?.textContent ?? null,
		primaryText: primary?.textContent ?? null,
		skipText: body.querySelector(".gui-cred-skip")?.textContent ?? null,
		cancelText: body.querySelector(".gui-cred-cancel")?.textContent ?? null,
		noteText: body.querySelector(".gui-cred-note")?.textContent ?? null,
		errorText: alert?.textContent ?? null,
		errorRole: alert?.getAttribute("role") ?? null,
		errorCount: countAll(body, '[role="alert"]'),
		statusLine: body.querySelector(".gui-cred-status-text")?.textContent ?? null,
		statusRole: settled?.getAttribute("role") ?? null,
		ariaLive: settled?.getAttribute("aria-live") ?? null,
		settledPresent: settled !== null,
		autocomplete: input?.getAttribute("autocomplete") ?? null,
		inputValue: input?.value ?? null,
		inputFocused: input !== null && document.activeElement === input,
		inputDisabled: input?.disabled ?? false,
		primaryDisabled: primary?.disabled ?? false,
		primaryCount: countAll(body, ".gui-btn-primary"),
		inputCount: countAll(body, "input"),
		buttonCount: countAll(body, "button"),
		titleAttrs: countAll(body, "[title]"),
		cardHeight: card ? Math.round(card.getBoundingClientRect().height) : 0,
		cardWidth: card ? Math.round(card.getBoundingClientRect().width) : 0,
		overflowPx: cardOverflow(body),
	};
}

const SETTLED_CARD = { "box.h": { min: 40, max: 60 } };

export default {
	"code-fill": {
		capture: ".gui-cred-card",
		async render(root) {
			sizeRoot(root);
			await mount(
				<OneTimeCodeCard
					request={{
						requestId: "c1",
						purpose: "登录时填写邮箱收到的验证码。",
						origin: "https://author.ieee.org/login",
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
			card: { "box.w": { min: 280, max: 470 }, "box.h": { min: 160, max: 300 } },
			tile: { "box.w": { min: 34, max: 38 }, "box.h": { min: 34, max: 38 } },
			titleText: "需要一次性验证码",
			identityText: "author.ieee.org",
			purposeText: "登录时填写邮箱收到的验证码。",
			primaryText: "填入并继续",
			cancelText: "取消",
			primaryCount: 1,
			autocomplete: "one-time-code",
			inputFocused: true,
			inputDisabled: false,
			primaryDisabled: true,
			errorCount: 0,
			titleAttrs: 0,
			inputrow: { display: "flex" },
			inputactions: { display: "flex" },
			note: { display: "flex" },
			overflowPx: 0,
		},
	},

	"code-error-format": {
		capture: ".gui-cred-card",
		async render(root) {
			sizeRoot(root);
			await mount(
				<OneTimeCodeCard
					request={{
						requestId: "c2",
						purpose: "登录时填写邮箱收到的验证码。",
						origin: "https://author.ieee.org/login",
					}}
					onAnswer={noop}
					onSettled={noop}
				/>,
				root,
			);
			const input = root.querySelector<HTMLInputElement>(".gui-cred-code-input");
			if (!input) throw new Error("code input missing");
			await typeInto(input, "12");
		},
		async measure(body) {
			return snap(body);
		},
		expect: {
			errorText: "验证码应为 4–12 位数字或字母。",
			errorRole: "alert",
			errorCount: 1,
			inputValue: "12",
			inputDisabled: false,
			primaryDisabled: true,
			settledPresent: false,
			overflowPx: 0,
		},
	},

	"code-error-submit": {
		capture: ".gui-cred-card",
		async render(root) {
			sizeRoot(root);
			await mount(
				<OneTimeCodeCard
					request={{
						requestId: "c3",
						purpose: "登录时填写邮箱收到的验证码。",
						origin: "https://author.ieee.org/login",
					}}
					onAnswer={async () => {
						throw new Error("Unknown code request: c3");
					}}
					onSettled={noop}
				/>,
				root,
			);
			const input = root.querySelector<HTMLInputElement>(".gui-cred-code-input");
			if (!input) throw new Error("code input missing");
			await typeInto(input, "123 456");
			await clickText(root, "button", "填入并继续");
		},
		async measure(body) {
			return snap(body);
		},
		expect: {
			errorText: "Unknown code request: c3",
			errorRole: "alert",
			errorCount: 1,
			inputValue: "123 456",
			inputDisabled: false,
			primaryDisabled: false,
			inputCount: 1,
			statusLine: null,
			overflowPx: 0,
		},
	},

	"code-received": {
		capture: ".gui-cred-card",
		async render(root) {
			sizeRoot(root);
			await mount(
				<OneTimeCodeCard
					request={{
						requestId: "c4",
						purpose: "登录时填写邮箱收到的验证码。",
						origin: "https://author.ieee.org/login",
					}}
					onAnswer={noop}
					onSettled={noop}
				/>,
				root,
			);
			const input = root.querySelector<HTMLInputElement>(".gui-cred-code-input");
			if (!input) throw new Error("code input missing");
			await typeInto(input, "A1B2-C3");
			await clickText(root, "button", "填入并继续");
		},
		async measure(body) {
			return {
				...snap(body),
				leaked: (body as HTMLElement).innerHTML.includes("A1B2C3"),
			};
		},
		expect: {
			card: { ...SETTLED_CARD, "box.w": { min: 280, max: 470 } },
			settled: { display: "flex", ...SETTLED_CARD },
			statusRole: "status",
			ariaLive: "polite",
			statusLine: "已收到验证码 · 将填入 author.ieee.org",
			statusIcon: { "box.w": { min: 20, max: 24 }, "box.h": { min: 20, max: 24 } },
			inputCount: 0,
			buttonCount: 0,
			primaryCount: 0,
			leaked: false,
			overflowPx: 0,
		},
	},

	"code-long-purpose": {
		capture: ".gui-cred-card",
		async render(root) {
			sizeRoot(root);
			await mount(
				<OneTimeCodeCard
					request={{
						requestId: "c5",
						purpose:
							"请在浏览器中打开邮箱，找到来自 accounts.example.com 的登录邮件，把其中 6 位验证码填到下面。若一封邮件里出现多个号码，请使用最新收到的那一个；这是用于确认本次登录的一次性验证码，几分钟内有效。参考地址：https://example.com/very/long/path/without/any/spaces/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
						origin: "https://accounts.example.com",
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
			primaryCount: 1,
			inputFocused: true,
			overflowPx: 0,
			titleAttrs: 0,
		},
	},

	"handoff-pending": {
		capture: ".gui-cred-card",
		async render(root) {
			sizeRoot(root);
			await mount(
				<BrowserHandoffCard
					request={{
						requestId: "h1",
						reason: "请在浏览器里完成两步验证，看到仪表盘后回来交还。",
						origin: "https://accounts.example.com/login",
						botId: "bot-a",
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
			card: { "box.w": { min: 280, max: 470 }, "box.h": { min: 170, max: 320 } },
			tile: { "box.w": { min: 34, max: 38 }, "box.h": { min: 34, max: 38 } },
			titleText: "需要接管浏览器",
			chipText: "待接管",
			chipActive: false,
			identityText: "accounts.example.com",
			purposeText: "请在浏览器里完成两步验证，看到仪表盘后回来交还。",
			primaryText: "接管浏览器",
			skipText: "跳过",
			primaryCount: 1,
			instructionText: null,
			errorCount: 0,
			titleAttrs: 0,
			actions: { display: "flex" },
			chip: { display: "block" },
			overflowPx: 0,
		},
	},

	"handoff-error": {
		capture: ".gui-cred-card",
		async render(root) {
			sizeRoot(root);
			await mount(
				<BrowserHandoffCard
					request={{
						requestId: "h2",
						reason: "请在浏览器里完成两步验证，看到仪表盘后回来交还。",
						origin: "https://accounts.example.com/login",
					}}
					onTakeOver={async () => {
						throw new Error("Could not open the browser panel");
					}}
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
			titleText: "需要接管浏览器",
			chipText: "待接管",
			chipActive: false,
			primaryText: "接管浏览器",
			primaryDisabled: false,
			skipText: "跳过",
			instructionText: null,
			errorText: "Could not open the browser panel",
			errorRole: "alert",
			errorCount: 1,
			overflowPx: 0,
		},
	},

	"handoff-taken": {
		capture: ".gui-cred-card",
		async render(root) {
			sizeRoot(root);
			await mount(
				<BrowserHandoffCard
					request={{
						requestId: "h3",
						reason: "请在浏览器里完成两步验证，看到仪表盘后回来交还。",
						origin: "https://accounts.example.com/login",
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
			card: { "box.w": { min: 280, max: 470 }, "box.h": { min: 210, max: 380 } },
			titleText: "已接管浏览器",
			chipText: "已接管",
			chipActive: true,
			identityText: "accounts.example.com",
			purposeText: "请在浏览器里完成两步验证，看到仪表盘后回来交还。",
			instructionText: "请在浏览器面板完成操作，处理完后回来交还。",
			primaryText: "处理完了，交还",
			skipText: "跳过这次",
			primaryCount: 1,
			errorCount: 0,
			instruction: { display: "flex" },
			overflowPx: 0,
		},
	},

	"handoff-done": {
		capture: ".gui-cred-card",
		async render(root) {
			sizeRoot(root);
			await mount(
				<BrowserHandoffCard
					request={{
						requestId: "h4",
						reason: "请在浏览器里完成两步验证，看到仪表盘后回来交还。",
						origin: "https://accounts.example.com/login",
					}}
					onTakeOver={noop}
					onAnswer={noop}
					onSettled={noop}
				/>,
				root,
			);
			await clickText(root, "button", "接管浏览器");
			await clickText(root, "button", "处理完了，交还");
		},
		async measure(body) {
			return snap(body);
		},
		expect: {
			card: { ...SETTLED_CARD, "box.w": { min: 280, max: 470 } },
			settled: { display: "flex", ...SETTLED_CARD },
			statusRole: "status",
			ariaLive: "polite",
			statusLine: "已交还控制 · Agent 会继续",
			buttonCount: 0,
			primaryCount: 0,
			overflowPx: 0,
		},
	},

	"handoff-skip": {
		capture: ".gui-cred-card",
		async render(root) {
			sizeRoot(root);
			await mount(
				<BrowserHandoffCard
					request={{
						requestId: "h5",
						reason: "请在浏览器里完成两步验证，看到仪表盘后回来交还。",
						origin: "https://accounts.example.com/login",
					}}
					onTakeOver={noop}
					onAnswer={noop}
					onSettled={noop}
				/>,
				root,
			);
			await clickText(root, "button", "跳过");
		},
		async measure(body) {
			return snap(body);
		},
		expect: {
			card: { ...SETTLED_CARD, "box.w": { min: 280, max: 470 } },
			settled: { display: "flex", ...SETTLED_CARD },
			statusRole: "status",
			ariaLive: "polite",
			statusLine: "已跳过这次",
			buttonCount: 0,
			overflowPx: 0,
		},
	},

	"handoff-no-origin": {
		capture: ".gui-cred-card",
		async render(root) {
			sizeRoot(root);
			await mount(
				<BrowserHandoffCard
					request={{ requestId: "h6", reason: "请在浏览器里确认设备登录后继续。" }}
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
			titleText: "需要接管浏览器",
			identityText: null,
			purposeText: "请在浏览器里确认设备登录后继续。",
			chipText: "待接管",
			primaryText: "接管浏览器",
			skipText: "跳过",
			overflowPx: 0,
		},
	},

	"handoff-long-reason": {
		capture: ".gui-cred-card",
		async render(root) {
			sizeRoot(root);
			await mount(
				<BrowserHandoffCard
					request={{
						requestId: "h7",
						reason:
							"请先在这个标签页里完成登录：账号已经填好，你只需在手机上确认推送，然后检查页面是否出现「已通过验证」的提示。\n如果没有出现提示，请刷新一次并确认地址栏仍是 accounts.example.com；完成后点击下面的按钮交还给我。补充说明：https://accounts.example.com/auth/continue?token=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
						origin: "https://accounts.example.com",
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
			card: { "box.w": { min: 280, max: 470 } },
			titleText: "需要接管浏览器",
			identityText: "accounts.example.com",
			primaryText: "接管浏览器",
			skipText: "跳过",
			primaryCount: 1,
			overflowPx: 0,
			titleAttrs: 0,
		},
	},
} satisfies Record<string, GuiScenario>;
