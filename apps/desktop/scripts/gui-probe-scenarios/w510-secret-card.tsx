/**
 * W510: real SecretCard card / contact collection forms (filled state), so the
 * layout, masking, brand preview, billing select and scope picker can be
 * judged visually in the chat card family.
 */
import { SecretCard } from "@musepi/client-core/src/components/SecretCard";
import type { GuiScenario } from "../gui-probe-helpers";
import { countAll, mount, sleep, typeInto } from "../gui-probe-helpers";

const noop = async (): Promise<void> => {};

async function fill(root: HTMLElement, field: string, value: string): Promise<void> {
	const input = root.querySelector<HTMLInputElement>(`[data-secret-field="${field}"]`);
	if (!input) return;
	await typeInto(input, value);
	await sleep(40);
}

function metrics(): Record<string, unknown> {
	const card = document.querySelector<HTMLElement>(".gui-secret-card");
	const number = document.querySelector<HTMLInputElement>('[data-secret-field="card-number"]');
	const cvc = document.querySelector<HTMLInputElement>('[data-secret-field="card-cvc"]');
	const form = document.querySelector<HTMLElement>("[data-secret-form]");
	return {
		cardPresent: card !== null,
		cardOverflow: card ? Math.max(card.scrollWidth - card.clientWidth, 0) : 0,
		titleText: document.querySelector(".gui-secret-title")?.textContent ?? null,
		identityText: document.querySelector(".gui-secret-identity")?.textContent ?? null,
		formKind: form?.getAttribute("data-secret-form") ?? null,
		title: document.querySelector(".gui-secret-title")?.textContent ?? null,
		primaryButtons: countAll(document.body, ".gui-actions .gui-btn-primary, .gui-secret-actions .gui-btn-primary"),
		numberMasked: number
			? number.type === "password" && (number.getAttribute("style") ?? "").includes("text-security")
			: false,
		cvcMasked: cvc ? cvc.type === "password" : false,
		brandHint:
			document.querySelector('[data-secret-form="card"] .gui-secret-field-hint')?.textContent?.trim() ?? null,
		selectTrigger: document.querySelector(".gui-select-trigger")?.textContent?.trim() ?? null,
		fieldsCount: countAll(document.body, "[data-secret-field]"),
		allButtons: countAll(document.body, ".gui-secret-actions .gui-btn"),
		noteText: document.querySelector(".gui-secret-private-note")?.textContent?.trim() ?? null,
		scopeRowPresent: document.querySelector(".gui-secret-scope") !== null,
		scopeRowCount: countAll(document.body, ".gui-secret-scope-row"),
		botRowPresent: document.querySelector("[data-secret-bot-row]") !== null,
		botRowLabel: document.querySelector("[data-secret-bot-row] .gui-secret-scope-label")?.textContent ?? null,
		botOptions: [...document.querySelectorAll("[data-secret-bot-row] .gui-seg-item")].map(
			el => `${el.textContent?.trim()}:${el.getAttribute("aria-checked")}`,
		),
		segTotal: countAll(document.body, ".gui-seg-item"),
	};
}

export default {
	"w510-secret-card": {
		capture: ".gui-approval-wrap",
		async render(root) {
			await mount(
				<SecretCard
					request={{
						requestId: "w510-card",
						name: "VISA_PERSONAL",
						purpose: "买一本电子书",
						kind: "card",
						billingContacts: ["HOME_ADDRESS", "WORK"],
						billing: "HOME_ADDRESS",
					}}
					onAnswer={noop}
				/>,
				root,
			);
			await sleep(200);
			await fill(root, "card-number", "4242 4242 4242 4242");
			await fill(root, "card-exp-month", "12");
			await fill(root, "card-exp-year", "2028");
			await fill(root, "card-cvc", "123");
			await fill(root, "card-name", "LI LEI");
			await sleep(150);
		},
		measure: metrics,
		expect: {
			cardPresent: true,
			cardOverflow: 0,
			titleText: "保存支付卡",
			identityText: "支付卡",
			formKind: "card",
			numberMasked: true,
			cvcMasked: true,
			selectTrigger: "HOME_ADDRESS",
			primaryButtons: 1,
			// Workbench card (no botId): scope row present, no bot control.
			scopeRowPresent: true,
			scopeRowCount: 1,
			botRowPresent: false,
			segTotal: 2,
		},
	},
	"w510-secret-card-contact": {
		capture: ".gui-approval-wrap",
		async render(root) {
			await mount(
				<SecretCard
					request={{
						requestId: "w510-contact",
						name: "HOME_ADDRESS",
						purpose: "结算时填写收货地址",
						kind: "contact",
					}}
					onAnswer={noop}
				/>,
				root,
			);
			await sleep(200);
			await fill(root, "contact-name", "Li Lei");
			await fill(root, "contact-email", "lilei@example.com");
			await fill(root, "contact-phone", "+86 138 0000 0000");
			await fill(root, "contact-line1", "No. 1 Main Street");
			await fill(root, "contact-city", "Beijing");
			await fill(root, "contact-postalCode", "100000");
			await fill(root, "contact-country", "CN");
			await sleep(150);
		},
		measure: metrics,
		expect: {
			cardPresent: true,
			cardOverflow: 0,
			titleText: "保存联系人信息",
			identityText: "联系人信息",
			formKind: "contact",
			fieldsCount: 9,
			primaryButtons: 1,
			// Workbench contact (no botId): scope row present, no bot control.
			scopeRowPresent: true,
			scopeRowCount: 1,
			botRowPresent: false,
			segTotal: 2,
		},
	},
	"w510-secret-card-bot": {
		capture: ".gui-approval-wrap",
		async render(root) {
			await mount(
				<SecretCard
					request={{
						requestId: "w510-card-bot",
						name: "VISA_PERSONAL",
						purpose: "买一本电子书",
						kind: "card",
						billingContacts: ["HOME_ADDRESS", "WORK"],
						billing: "HOME_ADDRESS",
						botId: "nova",
						botName: "Nova",
					}}
					onAnswer={noop}
				/>,
				root,
			);
			await sleep(200);
			await fill(root, "card-number", "4242 4242 4242 4242");
			await fill(root, "card-exp-month", "12");
			await fill(root, "card-exp-year", "2028");
			await fill(root, "card-cvc", "123");
			await fill(root, "card-name", "LI LEI");
			await sleep(150);
		},
		measure: metrics,
		expect: {
			cardPresent: true,
			cardOverflow: 0,
			titleText: "保存支付卡",
			identityText: "支付卡",
			formKind: "card",
			numberMasked: true,
			cvcMasked: true,
			selectTrigger: "HOME_ADDRESS",
			primaryButtons: 1,
			// Bot card: only the bot grant row; the scope picker is gone.
			scopeRowPresent: false,
			scopeRowCount: 0,
			botRowPresent: true,
			botRowLabel: "哪些 Bot 可以使用",
			botOptions: ["仅 Nova:true", "所有 Bot:false"],
			segTotal: 2,
		},
	},
	"w510-secret-card-contact-bot": {
		capture: ".gui-approval-wrap",
		async render(root) {
			await mount(
				<SecretCard
					request={{
						requestId: "w510-contact-bot",
						name: "HOME_ADDRESS",
						purpose: "结算时填写收货地址",
						kind: "contact",
						botId: "nova",
						botName: "Nova",
					}}
					onAnswer={noop}
				/>,
				root,
			);
			await sleep(200);
			await fill(root, "contact-name", "Li Lei");
			await fill(root, "contact-email", "lilei@example.com");
			await fill(root, "contact-phone", "+86 138 0000 0000");
			await fill(root, "contact-line1", "No. 1 Main Street");
			await fill(root, "contact-city", "Beijing");
			await fill(root, "contact-postalCode", "100000");
			await fill(root, "contact-country", "CN");
			await sleep(150);
		},
		measure: metrics,
		expect: {
			cardPresent: true,
			cardOverflow: 0,
			titleText: "保存联系人信息",
			identityText: "联系人信息",
			formKind: "contact",
			fieldsCount: 9,
			primaryButtons: 1,
			// Bot contact: only the bot grant row; the scope picker is gone.
			scopeRowPresent: false,
			scopeRowCount: 0,
			botRowPresent: true,
			botRowLabel: "哪些 Bot 可以使用",
			botOptions: ["仅 Nova:true", "所有 Bot:false"],
			segTotal: 2,
		},
	},
} satisfies Record<string, GuiScenario>;
