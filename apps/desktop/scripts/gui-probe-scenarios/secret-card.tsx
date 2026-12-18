/**
 * The secret card at every state a reader meets, so a layout change can be
 * judged against the whole set rather than the one state in hand.
 *
 * W499 restructure: header tile + title + mono identity line, 13px purpose,
 * grouped login form with shared Checkbox + Segmented, one-quiet/one-primary
 * action row, one lock-note footer with optional help link, and a single
 * compact status bar once answered.
 *
 * What this probe can answer: geometry, hierarchy order, which lines exist,
 * contrast of the state classes. What it cannot: `:hover` and `:focus-visible`,
 * because a synthetic screenshot pass never establishes a real pointer.
 * Hold-to-reveal is checked by the component's own test instead.
 */
import { SecretCard } from "@musepi/client-core/src/components/SecretCard";
import {
	type GuiScenario,
	clickText,
	countAll,
	measure,
	mount,
	readElement,
	typeInto,
} from "../gui-probe-helpers";

const SELECTORS = {
	card: ".gui-secret-card",
	tile: ".gui-secret-tile",
	monogram: ".gui-secret-monogram",
	title: ".gui-secret-title",
	identity: ".gui-secret-identity",
	purpose: ".gui-secret-purpose",
	close: ".gui-ask-card-x",
	chevron: ".gui-ask-card-chevron",
	badge: ".gui-ask-card-badge",
	scope: ".gui-secret-scope",
	scopeLabel: ".gui-secret-scope-label",
	seg: ".gui-secret-scope .gui-seg",
	privacy: ".gui-secret-private-note",
	insecure: ".gui-secret-insecure",
	field: ".gui-secret-field",
	check: ".gui-secret-exact",
	checkBox: ".gui-secret-exact [role='checkbox']",
	inputrow: ".gui-secret-inputrow",
	actions: ".gui-secret-actions",
	alts: ".gui-secret-alts",
	altChip: ".gui-secret-alt-chip",
	altHint: ".gui-secret-alts-hint",
	primary: ".gui-btn-primary",
	help: ".gui-secret-help",
	error: ".gui-secret-error",
	settled: ".gui-secret-card--settled",
	settledIcon: ".gui-secret-settled-icon",
	settledText: ".gui-secret-settled-text",
	settledLink: ".gui-secret-settled-link",
	settledClose: ".gui-secret-settled-close",
};

const noop = async (): Promise<void> => {};

/** The card stops at 460px; a state that scrolls or clips shows up as a bound. */
const CARD_BOUND = { "box.w": { min: 300, max: 470 }, "box.h": { min: 60, max: 900 } };

function cardOverflow(body: ParentNode): number {
	const node = body.querySelector<HTMLElement>(".gui-secret-card");
	if (!node) return 0;
	const inner = body.querySelector<HTMLElement>(".gui-approval-wrap") ?? node;
	return Math.max(node.scrollWidth - node.clientWidth, inner.scrollWidth - inner.clientWidth);
}

function texts(body: ParentNode): {
	titleText: string | null;
	identityText: string | null;
	purposeText: string | null;
	primaryButtons: number;
	segItems: number;
	segRoles: number;
} {
	return {
		titleText: body.querySelector(".gui-secret-title")?.textContent ?? null,
		identityText: body.querySelector(".gui-secret-identity")?.textContent ?? null,
		purposeText: body.querySelector(".gui-secret-purpose")?.textContent ?? null,
		primaryButtons: countAll(body, ".gui-btn-primary"),
		segItems: countAll(body, ".gui-seg-item"),
		segRoles: countAll(body, ".gui-secret-scope [role='radiogroup']"),
	};
}

/** W518 additions: extra login fields, alsoOn, bot grant pick, allow wording, HTTP and provider hint. */
function w518Snap(body: ParentNode): Record<string, unknown> {
	const extraKinds = [...body.querySelectorAll<HTMLElement>("[data-secret-extra-field]")].map(el => {
		const field = el.querySelector<HTMLInputElement>("input");
		const masked = (field?.getAttribute("style") ?? "").includes("-webkit-text-security");
		return `${el.getAttribute("data-secret-extra-field")}:${field?.getAttribute("type") ?? "?"}:${
			masked ? "masked" : "plain"
		}:${el.querySelector(".gui-secret-reveal") ? "reveal" : "no-reveal"}`;
	});
	const botOptions = [...body.querySelectorAll("[data-secret-bot-row] .gui-seg-item")].map(
		el => `${el.textContent?.trim()}:${el.getAttribute("aria-checked")}`,
	);
	const alsoOn = body.querySelector("[data-secret-also-on]");
	const hint = body.querySelector("[data-secret-provider-hint]");
	const botRow = body.querySelector("[data-secret-bot-row]");
	return {
		extraKinds,
		extraCount: extraKinds.length,
		alsoOnText: alsoOn?.querySelector(".gui-secret-alsoon-label")?.textContent ?? null,
		alsoOnChips: [...body.querySelectorAll(".gui-secret-alsoon-chip")].map(el => el.textContent),
		scopeRowPresent: body.querySelector(".gui-secret-scope") !== null,
		scopeRowCount: countAll(body, ".gui-secret-scope-row"),
		botRowPresent: botRow !== null,
		botRowLabel: botRow?.querySelector(".gui-secret-scope-label")?.textContent ?? null,
		botOptions,
		allowBotText: body.querySelector("[data-secret-allow-bot]")?.textContent ?? null,
		replaceBotText: body.querySelector("[data-secret-replace-bot]")?.textContent ?? null,
		replaceButtonPresent: [...body.querySelectorAll("button")].some(
			item => item.textContent?.trim() === "替换值",
		),
		primaryText: body.querySelector(".gui-btn-primary")?.textContent ?? null,
		primaryDisabled: body.querySelector<HTMLButtonElement>(".gui-btn-primary")?.disabled ?? false,
		fieldLabels: [...body.querySelectorAll(".gui-secret-field-label")].map(el => el.textContent),
		monogramText: body.querySelector(".gui-secret-monogram")?.textContent ?? null,
		lockText: body.querySelector(".gui-secret-private-note")?.textContent?.trim() ?? null,
		hintText: hint?.textContent ?? null,
		hintClass: hint?.className ?? null,
		inputCount: countAll(body, "input"),
		segTotal: countAll(body, ".gui-seg-item"),
		notes: countAll(body, ".gui-note"),
		errorCount: countAll(body, "[role='alert']"),
		overflowPx: cardOverflow(body),
	};
}

export default {
	"secret-card-fill": {
		async render(root) {
			await mount(
				<SecretCard
					request={{
						requestId: "s1",
						name: "ACME_TOKEN",
						purpose: "Read the ticket that reported this failure.",
						kind: "fill",
						delivery: "env",
						helpUrl: "https://example.com/docs/acme-token",
					}}
					onAnswer={noop}
				/>,
				root,
			);
		},
		async measure(body) {
			return {
				elements: {
					...measure(body, SELECTORS),
					// Both actions share the primary input row on the trailing edge.
					secondNote: readElement(body.querySelectorAll(".gui-note")[1] ?? null),
				},
				...texts(body),
				notes: countAll(body, ".gui-note"),
				locks: countAll(body, ".gui-secret-private-note"),
				helpHref: body.querySelector<HTMLAnchorElement>(".gui-secret-help")?.getAttribute("href") ?? null,
				helpTarget: body.querySelector<HTMLAnchorElement>(".gui-secret-help")?.getAttribute("target") ?? null,
				helpRel: body.querySelector<HTMLAnchorElement>(".gui-secret-help")?.getAttribute("rel") ?? null,
				inputActions: countAll(body, ".gui-secret-inputactions .gui-btn"),
				quietButtons: countAll(body, ".gui-secret-cancel"),
				scopeRowPresent: body.querySelector(".gui-secret-scope") !== null,
				botRowPresent: body.querySelector("[data-secret-bot-row]") !== null,
				overflowPx: cardOverflow(body),
			};
		},
		expect: {
			card: CARD_BOUND,
			tile: { "box.w": { min: 34, max: 38 }, "box.h": { min: 34, max: 38 } },
			titleText: "需要一个密钥",
			identityText: "$MUSEPI_SECRET_ACME_TOKEN",
			purposeText: "Read the ticket that reported this failure.",
			primaryButtons: 1,
			// Workbench (no botId): scope row present, no bot control.
			scopeRowPresent: true,
			botRowPresent: false,
			segRoles: 1,
			segItems: 2,
			primary: { display: "flex" },
			inputrow: { display: "flex" },
			scope: { display: "block" },
			seg: { display: "inline-flex" },
			privacy: { display: "flex" },
			help: { display: "flex" },
			helpHref: "https://example.com/docs/acme-token",
			helpTarget: "_blank",
			helpRel: "noopener noreferrer",
			inputActions: 2,
			quietButtons: 1,
			notes: 0,
			locks: 1,
			overflowPx: 0,
		},
	},

	"secret-card-fill-file": {
		async render(root) {
			await mount(
				<SecretCard
					request={{
						requestId: "s1b",
						name: "DEPLOY_KEY",
						purpose: "Sign the release.",
						kind: "fill",
						delivery: "file",
					}}
					onAnswer={noop}
				/>,
				root,
			);
		},
		async measure(body) {
			return {
				elements: measure(body, SELECTORS),
				...texts(body),
				notes: countAll(body, ".gui-note"),
				locks: countAll(body, ".gui-secret-private-note"),
				lockText: body.querySelector(".gui-secret-private-note")?.textContent?.trim() ?? null,
				helpCount: countAll(body, ".gui-secret-help"),
				overflowPx: cardOverflow(body),
			};
		},
		expect: {
			card: CARD_BOUND,
			identityText: "$MUSEPI_SECRET_DEPLOY_KEY",
			helpCount: 0,
			notes: 0,
			locks: 1,
			overflowPx: 0,
		},
	},

	"secret-card-allow": {
		async render(root) {
			await mount(
				<SecretCard
					request={{ requestId: "s3", name: "ACME_TOKEN", purpose: "Read the issue.", kind: "allow" }}
					onAnswer={noop}
					onOpenVault={noop}
				/>,
				root,
			);
		},
		async measure(body) {
			return {
				elements: measure(body, SELECTORS),
				...texts(body),
				actionButtons: countAll(body, ".gui-secret-actions .gui-btn"),
				replaceQuiet: body.querySelector(".gui-secret-replace")?.classList.contains("gui-btn-quiet") ?? false,
				scopePicks: countAll(body, ".gui-secret-scope"),
				inputrowCount: countAll(body, ".gui-secret-inputrow"),
				overflowPx: cardOverflow(body),
			};
		},
		expect: {
			card: CARD_BOUND,
			identityText: "$MUSEPI_SECRET_ACME_TOKEN",
			primaryButtons: 1,
			privacy: { display: "flex" },
			actions: { display: "flex", "box.h": { max: 80 } },
			actionButtons: 3,
			replaceQuiet: true,
			scopePicks: 0,
			inputrowCount: 0,
			overflowPx: 0,
		},
	},

	"secret-card-login": {
		async render(root) {
			await mount(
				<SecretCard
					request={{
						requestId: "s4",
						name: "IEEE_ACCOUNT",
						purpose: "Sign in to check the submission status.",
						kind: "login",
						site: "author.ieee.org",
					}}
					onAnswer={noop}
				/>,
				root,
			);
		},
		async measure(body) {
			return {
				elements: measure(body, SELECTORS),
				...texts(body),
				monogramText: body.querySelector(".gui-secret-monogram")?.textContent ?? null,
				fields: countAll(body, ".gui-secret-field"),
				inputs: countAll(body, "input"),
				nativeChecks: countAll(body, "input[type='checkbox']"),
				checkLabel: body.querySelector(".gui-secret-exact [role='checkbox']")?.textContent?.trim() ?? null,
				hints: countAll(body, ".gui-secret-field-hint"),
				primaryLabel: body.querySelector(".gui-btn-primary")?.textContent?.trim() ?? null,
				helpHidden: body.querySelector(".gui-secret-help") === null,
				scopeRowPresent: body.querySelector(".gui-secret-scope") !== null,
				botRowPresent: body.querySelector("[data-secret-bot-row]") !== null,
				overflowPx: cardOverflow(body),
			};
		},
		expect: {
			card: CARD_BOUND,
			tile: { "box.w": { min: 34, max: 38 }, "box.h": { min: 34, max: 38 } },
			titleText: "需要登录",
			identityText: "author.ieee.org",
			monogramText: "IE",
			fields: 4,
			inputs: 4,
			nativeChecks: 0,
			checkLabel: "仅限这个确切地址（不含子域）",
			hints: 1,
			primaryLabel: "保存登录",
			primaryButtons: 1,
			// Workbench login (no botId): scope row present, no bot control.
			scopeRowPresent: true,
			botRowPresent: false,
			segRoles: 1,
			segItems: 2,
			check: { display: "block" },
			checkBox: { display: "inline-flex", "box.h": { min: 22, max: 30 } },
			scope: { display: "block" },
			privacy: { display: "flex" },
			actions: { display: "flex" },
			helpHidden: true,
			overflowPx: 0,
		},
	},

	"secret-card-login-alts": {
		async render(root) {
			await mount(
				<SecretCard
					request={{
						requestId: "s5",
						name: "IEEE_ACCOUNT",
						purpose: "Sign in to check the submission status.",
						kind: "login",
						site: "author.ieee.org",
						helpUrl: "https://example.com/login-help",
						alternatives: [{ name: "IEEE_OLD", purpose: "old", site: "author.ieee.org", username: "linm" }],
					}}
					onAnswer={noop}
				/>,
				root,
			);
		},
		async measure(body) {
			return {
				elements: measure(body, SELECTORS),
				...texts(body),
				chips: countAll(body, ".gui-secret-alt-chip"),
				altHintText: body.querySelector(".gui-secret-alts-hint")?.textContent ?? null,
				overflowPx: cardOverflow(body),
			};
		},
		expect: {
			card: CARD_BOUND,
			alts: { display: "flex" },
			altChip: { display: "flex" },
			chips: 1,
			altHintText: "选中后，Agent 之后可以直接使用你选的那个。",
			help: { display: "flex" },
			overflowPx: 0,
		},
	},

	"secret-card-replace": {
		async render(root) {
			await mount(
				<SecretCard
					request={{ requestId: "s3b", name: "ACME_TOKEN", purpose: "Read the issue.", kind: "allow" }}
					onAnswer={noop}
				/>,
				root,
			);
			// Pressing Replace value turns the same card into the fill state.
			await clickText(root, "button", "替换值");
		},
		async measure(body) {
			return {
				elements: measure(body, SELECTORS),
				...texts(body),
				// Nothing to measure means no scope pick: the absence itself is the
				// contract, verified by the test that asserts no scope is sent.
				scopePicks: countAll(body, ".gui-secret-scope"),
				primaryButtons: countAll(body, ".gui-btn-primary"),
				overflowPx: cardOverflow(body),
			};
		},
		expect: {
			card: CARD_BOUND,
			titleText: "替换已保存的密钥",
			identityText: "$MUSEPI_SECRET_ACME_TOKEN",
			scopePicks: 0,
			primaryButtons: 1,
			inputrow: { display: "flex" },
			privacy: { display: "flex" },
			overflowPx: 0,
		},
	},

	"secret-card-narrow": {
		async render(root) {
			root.style.maxWidth = "320px";
			await mount(
				<SecretCard
					request={{
						requestId: "s6",
						name: "IEEE_ACCOUNT",
						purpose: "Sign in to check the submission status of TAES-2026-5714.",
						kind: "login",
						site: "author.ieee.org",
					}}
					onAnswer={noop}
				/>,
				root,
			);
		},
		async measure(body) {
			return {
				elements: measure(body, SELECTORS),
				...texts(body),
				overflowPx: cardOverflow(body),
			};
		},
		expect: {
			// A narrow column must shrink the card, not squeeze it into a stack.
			card: { "box.w": { min: 260, max: 330 } },
			scope: { display: "block" },
			overflowPx: 0,
		},
	},

	"secret-card-short": {
		async render(root) {
			await mount(
				<SecretCard
					request={{
						requestId: "s8",
						name: "ACME_TOKEN",
						purpose: "Read the ticket that reported this failure.",
						kind: "fill",
						delivery: "env",
					}}
					onAnswer={noop}
				/>,
				root,
			);
			const input = root.querySelector<HTMLInputElement>(".gui-secret-masked input");
			if (!input) throw new Error("secret input missing");
			await typeInto(input, "abc");
		},
		async measure(body) {
			return {
				elements: measure(body, SELECTORS),
				...texts(body),
				saveDisabled: body.querySelector<HTMLButtonElement>(".gui-secret-save")?.disabled ?? false,
				primaryDisabled: body.querySelector<HTMLButtonElement>(".gui-btn-primary")?.disabled ?? false,
				locks: countAll(body, ".gui-secret-private-note"),
				footErrors: countAll(body, ".gui-secret-private-note .gui-error"),
				footText: body.querySelector(".gui-secret-private-note")?.textContent?.trim() ?? null,
				overflowPx: cardOverflow(body),
			};
		},
		expect: {
			card: CARD_BOUND,
			saveDisabled: true,
			primaryDisabled: true,
			locks: 1,
			footErrors: 1,
			overflowPx: 0,
		},
	},

	"secret-card-error": {
		async render(root) {
			await mount(
				<SecretCard
					request={{
						requestId: "s9",
						name: "ACME_TOKEN",
						purpose: "Read the ticket that reported this failure.",
						kind: "fill",
						delivery: "env",
					}}
					onAnswer={async () => {
						throw new Error("Secret value must be at least 8 characters");
					}}
				/>,
				root,
			);
			const input = root.querySelector<HTMLInputElement>(".gui-secret-masked input");
			if (!input) throw new Error("secret input missing");
			await typeInto(input, "s3cret-value");
			await clickText(root, "button", "保存");
		},
		async measure(body) {
			return {
				elements: measure(body, SELECTORS),
				...texts(body),
				errorText: body.querySelector("[role='alert']")?.textContent?.trim() ?? null,
				inputPresent: body.querySelector("input") !== null,
				settledPresent: body.querySelector(".gui-secret-card--settled") !== null,
				overflowPx: cardOverflow(body),
			};
		},
		expect: {
			card: CARD_BOUND,
			error: { display: "block" },
			errorText: "Secret value must be at least 8 characters",
			inputPresent: true,
			settledPresent: false,
			overflowPx: 0,
		},
	},

	"secret-card-saved": {
		async render(root) {
			await mount(
				<SecretCard
					request={{
						requestId: "s10",
						name: "ACME_TOKEN",
						purpose: "Read the ticket that reported this failure.",
						kind: "fill",
						delivery: "env",
					}}
					onAnswer={noop}
					onOpenVault={noop}
					onSettled={noop}
				/>,
				root,
			);
			const input = root.querySelector<HTMLInputElement>(".gui-secret-masked input");
			if (!input) throw new Error("secret input missing");
			await typeInto(input, "s3cret-value-2026");
			await clickText(root, "button", "保存");
		},
		async measure(body) {
			return {
				elements: measure(body, SELECTORS),
				...texts(body),
				settledTextValue: body.querySelector(".gui-secret-settled-text")?.textContent ?? null,
				linkLabel: body.querySelector(".gui-secret-settled-link")?.textContent ?? null,
				role: body.querySelector(".gui-secret-card--settled")?.getAttribute("role") ?? null,
				ariaLive: body.querySelector(".gui-secret-card--settled")?.getAttribute("aria-live") ?? null,
				inputs: countAll(body, "input"),
				formPresent: body.querySelector(".gui-secret-body") !== null,
				leaked: ((body as HTMLElement).innerHTML ?? "").includes("s3cret-value-2026"),
				overflowPx: cardOverflow(body),
			};
		},
		expect: {
			card: { "box.w": { min: 300, max: 470 }, "box.h": { min: 40, max: 60 } },
			settled: { display: "flex", "box.h": { min: 40, max: 60 } },
			settledIcon: { "box.w": { min: 20, max: 24 }, "box.h": { min: 20, max: 24 } },
			settledTextValue: "已保存 · ACME_TOKEN",
			linkLabel: "在保险库中查看",
			role: "status",
			ariaLive: "polite",
			inputs: 0,
			formPresent: false,
			leaked: false,
			overflowPx: 0,
		},
	},

	"secret-card-allowed": {
		async render(root) {
			await mount(
				<SecretCard
					request={{ requestId: "s11", name: "ACME_TOKEN", purpose: "Read the issue.", kind: "allow" }}
					onAnswer={noop}
					onOpenVault={noop}
					onSettled={noop}
				/>,
				root,
			);
			await clickText(root, "button", "允许");
		},
		async measure(body) {
			return {
				elements: measure(body, SELECTORS),
				...texts(body),
				settledTextValue: body.querySelector(".gui-secret-settled-text")?.textContent ?? null,
				linkLabel: body.querySelector(".gui-secret-settled-link")?.textContent ?? null,
				formPresent: body.querySelector(".gui-secret-body") !== null,
				overflowPx: cardOverflow(body),
			};
		},
		expect: {
			card: { "box.w": { min: 300, max: 470 }, "box.h": { min: 40, max: 60 } },
			settled: { display: "flex", "box.h": { min: 40, max: 60 } },
			settledTextValue: "已允许 · ACME_TOKEN",
			linkLabel: "在保险库中查看",
			primaryButtons: 0,
			formPresent: false,
			overflowPx: 0,
		},
	},

	"secret-card-folded": {
		capture: ".gui-secret-card",
		async render(root) {
			await mount(
				<SecretCard
					request={{
						requestId: "s7",
						name: "ACME_TOKEN",
						purpose: "Read the ticket that reported this failure.",
						kind: "fill",
						delivery: "env",
					}}
					onAnswer={noop}
					collapsed
					onToggleCollapsed={noop}
					badge="1 / 2"
				/>,
				root,
			);
		},
		async measure(body) {
			const card = readElement(body.querySelector(".gui-secret-card"));
			return {
				elements: measure(body, SELECTORS),
				...texts(body),
				cardHeight: card?.box.h ?? null,
				bodyPresent: body.querySelector(".gui-secret-body") !== null,
				scopePresent: body.querySelector(".gui-secret-scope") !== null,
				actionsPresent: body.querySelector(".gui-secret-inputrow") !== null,
				overflowPx: cardOverflow(body),
			};
		},
		expect: {
			// Folded: header only — tile, title, credential identity and queue
			// badge stay readable; the form and its actions are gone.
			titleText: "需要一个密钥",
			identityText: "$MUSEPI_SECRET_ACME_TOKEN",
			tile: { "box.w": { min: 34, max: 38 } },
			badge: { display: "block" },
			chevron: { display: "block", "box.w": { min: 10, max: 20 } },
			bodyPresent: false,
			scopePresent: false,
			actionsPresent: false,
			overflowPx: 0,
		},
	},

	"secret-card-login-extra": {
		async render(root) {
			await mount(
				<SecretCard
					request={{
						requestId: "s12",
						name: "IEEE_ACCOUNT",
						purpose: "Sign in to check the submission status.",
						kind: "login",
						site: "author.ieee.org",
						extraFields: [{ label: "PIN" }, { label: "会员号", hidden: false }],
						alsoOn: ["https://pay.example.org:8443/login", "https://billing.example.net/portal"],
						botId: "nova",
						botName: "Nova",
					}}
					onAnswer={noop}
					onSettled={noop}
				/>,
				root,
			);
			const inputs = [...root.querySelectorAll<HTMLInputElement>("input")];
			await typeInto(inputs[1]!, "linm@example.com");
			await typeInto(inputs[2]!, "p@ssword-value");
			await typeInto(inputs[4]!, "4821");
			await typeInto(inputs[5]!, "MEM-8842");
		},
		async measure(body) {
			return { elements: measure(body, SELECTORS), ...texts(body), ...w518Snap(body) };
		},
		expect: {
			card: CARD_BOUND,
			titleText: "需要登录",
			identityText: "author.ieee.org",
			fieldLabels: ["登录页地址", "用户名或邮箱", "密码", "两步验证设置密钥（可选）", "PIN", "会员号"],
			extraCount: 2,
			extraKinds: ["PIN:password:masked:reveal", "会员号:text:plain:no-reveal"],
			alsoOnText: "也会在这些站点填入：",
			alsoOnChips: ["pay.example.org:8443", "billing.example.net"],
			// Bot login card: only the bot grant row; no scope picker or scope wording.
			scopeRowPresent: false,
			scopeRowCount: 0,
			botRowPresent: true,
			botRowLabel: "哪些 Bot 可以使用",
			botOptions: ["仅 Nova:true", "所有 Bot:false"],
			lockText: "在本机加密保存。智能体会自己填写登录页，看不到密码，也看不到验证码。",
			primaryText: "保存登录",
			primaryDisabled: false,
			segTotal: 2,
			notes: 0,
			errorCount: 0,
			overflowPx: 0,
		},
	},

	"secret-card-fill-bot": {
		async render(root) {
			await mount(
				<SecretCard
					request={{
						requestId: "s13",
						name: "ACME_TOKEN",
						purpose: "Read the ticket that reported this failure.",
						kind: "fill",
						delivery: "env",
						botId: "nova",
						botName: "Nova",
					}}
					onAnswer={noop}
					onSettled={noop}
				/>,
				root,
			);
		},
		async measure(body) {
			return { elements: measure(body, SELECTORS), ...texts(body), ...w518Snap(body) };
		},
		expect: {
			card: CARD_BOUND,
			titleText: "需要一个密钥",
			identityText: "$MUSEPI_SECRET_ACME_TOKEN",
			// Bot fill card: the scope row is gone; only the bot grant remains.
			scopeRowPresent: false,
			scopeRowCount: 0,
			botRowPresent: true,
			botRowLabel: "哪些 Bot 可以使用",
			botOptions: ["仅 Nova:true", "所有 Bot:false"],
			segTotal: 2,
			primaryText: "保存",
			primaryDisabled: true,
			errorCount: 0,
			overflowPx: 0,
		},
	},

	"secret-card-allow-bot": {
		async render(root) {
			await mount(
				<SecretCard
					request={{
						requestId: "s14",
						name: "ACME_TOKEN",
						purpose: "Read the issue.",
						kind: "allow",
						botId: "nova",
						botName: "Nova",
					}}
					onAnswer={noop}
					onSettled={noop}
				/>,
				root,
			);
		},
		async measure(body) {
			return { elements: measure(body, SELECTORS), ...texts(body), ...w518Snap(body) };
		},
		expect: {
			card: CARD_BOUND,
			titleText: "允许使用这个密钥",
			allowBotText: "允许后 Nova 也可以使用它。",
			scopeRowPresent: false,
			botRowPresent: false,
			replaceButtonPresent: true,
			primaryText: "允许",
			segTotal: 0,
			errorCount: 0,
			overflowPx: 0,
		},
	},

	"secret-card-allow-login": {
		async render(root) {
			await mount(
				<SecretCard
					request={{
						requestId: "s15",
						name: "IEEE_ACCOUNT",
						purpose: "Sign in to check the submission status.",
						kind: "allow",
						site: "author.ieee.org",
						botId: "nova",
						botName: "Nova",
					}}
					onAnswer={noop}
					onSettled={noop}
				/>,
				root,
			);
		},
		async measure(body) {
			return { elements: measure(body, SELECTORS), ...texts(body), ...w518Snap(body) };
		},
		expect: {
			card: CARD_BOUND,
			titleText: "允许使用这个已保存的登录",
			identityText: "author.ieee.org",
			monogramText: "IE",
			allowBotText: "允许后 Nova 也可以使用这个登录。",
			lockText: "允许后仅对当前工作目录及其子目录生效；Agent 会自行填入登录页，仍看不到密码或验证码。",
			scopeRowPresent: false,
			botRowPresent: false,
			replaceButtonPresent: false,
			primaryText: "允许",
			inputCount: 0,
			segTotal: 0,
			errorCount: 0,
			overflowPx: 0,
		},
	},

	"secret-card-http-header": {
		async render(root) {
			await mount(
				<SecretCard
					request={{
						requestId: "s16",
						name: "HTTP_API",
						purpose: "Call the deployment API.",
						kind: "fill",
						delivery: "http",
						http: {
							scheme: "header",
							header: "X-API-Key",
							origins: ["https://api.example.com", "https://admin.example.com"],
						},
					}}
					onAnswer={noop}
					onSettled={noop}
				/>,
				root,
			);
		},
		async measure(body) {
			return { elements: measure(body, SELECTORS), ...texts(body), ...w518Snap(body) };
		},
		expect: {
			card: CARD_BOUND,
			titleText: "需要一个密钥",
			identityText: "https://api.example.com、https://admin.example.com",
			lockText:
				"值只由这台电脑在请求 https://api.example.com、https://admin.example.com 时放进请求头（X-API-Key），Agent 看不到它。",
			scopeRowPresent: true,
			botRowPresent: false,
			inputCount: 1,
			primaryText: "保存",
			primaryDisabled: true,
			notes: 0,
			errorCount: 0,
			overflowPx: 0,
		},
	},

	"secret-card-provider-hint": {
		async render(root) {
			await mount(
				<SecretCard
					request={{
						requestId: "s17",
						name: "ACME_TOKEN",
						purpose: "Read the ticket that reported this failure.",
						kind: "fill",
						delivery: "env",
						providerHint: "还没有保存的密钥。可在 设置 → 智能体 → 保险库 添加。",
						alternatives: [{ name: "OLD_KEY", purpose: "older key" }],
					}}
					onAnswer={noop}
					onSettled={noop}
				/>,
				root,
			);
		},
		async measure(body) {
			return { elements: measure(body, SELECTORS), ...texts(body), ...w518Snap(body) };
		},
		expect: {
			card: CARD_BOUND,
			hintText: "还没有保存的密钥。可在 设置 → 智能体 → 保险库 添加。",
			hintClass: "gui-secret-alts-hint",
			alts: { display: "flex" },
			scopeRowPresent: true,
			botRowPresent: false,
			segTotal: 2,
			overflowPx: 0,
		},
	},
} satisfies Record<string, GuiScenario>;
