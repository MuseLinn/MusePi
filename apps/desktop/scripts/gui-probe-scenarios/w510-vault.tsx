import { t } from "@musepi/client-core";
/**
 * W510 Vault probe: payment-card and contact rows, the Add card / Add contact
 * forms, the 5-way type filter and the Edit access panels, in the real
 * settings surface and stylesheet, light+dark, desktop and narrow.
 */
import type { CSSProperties } from "react";
import SecretsSettingsPage from "../../src/plugins/ui-secrets/page";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

const NOW = Date.now();

const BOTS = [
	{ id: "bot-a", name: "鲸娘" },
	{ id: "bot-b", name: "画师" },
];

const ENTRIES = [
	{
		name: "GITHUB_TOKEN",
		purpose: "拉取私有仓库",
		scope: "all",
		kind: "secret",
		bots: "all",
		delivery: "env",
		createdAt: NOW - 86_400_000,
		updatedAt: NOW - 86_400_000,
		lastUsedAt: NOW - 5 * 60_000,
	},
	{
		name: "VISA_PERSONAL",
		purpose: "买书",
		scope: "all",
		kind: "card",
		bots: ["bot-a"],
		card: { brand: "visa", last4: "4242", expMonth: 12, expYear: 2028, name: "LI LEI", billing: "HOME_ADDRESS" },
		delivery: "env",
		createdAt: NOW - 86_400_000,
		updatedAt: NOW - 86_400_000,
	},
	{
		name: "HOME_ADDRESS",
		purpose: "收货",
		scope: "all",
		kind: "contact",
		bots: "all",
		contact: { name: "Li Lei", hasAddress: true, hasPhone: true, hasEmail: true },
		delivery: "env",
		createdAt: NOW - 86_400_000,
		updatedAt: NOW - 86_400_000,
	},
	{
		name: "WORK_ADDRESS",
		purpose: "公司收货",
		scope: "all",
		kind: "contact",
		bots: "all",
		contact: { name: "Li Lei", hasAddress: true, hasPhone: false, hasEmail: false },
		delivery: "env",
		createdAt: NOW - 86_400_000,
		updatedAt: NOW - 86_400_000,
	},
	{
		name: "ACME_PORTAL",
		purpose: "团队门户",
		scope: "all",
		kind: "login",
		bots: "all",
		login: {
			site: "example.com",
			hosts: [],
			exactHost: false,
			username: "me@example.com",
			hasTotp: true,
			alsoOn: [],
			extraFields: [],
		},
		delivery: "env",
		createdAt: NOW - 86_400_000,
		updatedAt: NOW - 86_400_000,
	},
];

const UNLOCKED = {
	mode: "encrypted",
	count: 5,
	protectedBy: "key-file",
	connectors: { protectedBy: "key-file", locked: false },
};

const LOCKED = {
	mode: "encrypted",
	count: 5,
	protectedBy: "passphrase",
	locked: true,
	reason: "missing-passphrase",
	connectors: { protectedBy: "passphrase", locked: true },
};

function makeRpc(status: unknown = UNLOCKED) {
	return {
		request: async (method: string, params?: unknown) => {
			if (method === "secret.status") return status;
			if (method === "secret.list") return { entries: ENTRIES, count: ENTRIES.length };
			if (method === "secret.mcpGrants") return { servers: [] };
			if (method === "bot.list") return BOTS;
			if (method === "mcp.servers.list") return { servers: [] };
			if (method === "secret.set" || method === "secret.update") {
				const name = (params as { name?: string } | undefined)?.name;
				return { entry: ENTRIES.find(entry => entry.name === name) ?? ENTRIES[0] };
			}
			return { ok: true };
		},
	} as never;
}

const shell = (rpc: unknown) => {
	const contentMax = typeof window !== "undefined" && window.innerWidth < 1000 ? "560px" : "840px";
	return (
		<div
			className="gui-settings-main"
			style={{ width: "100%", height: "100%", background: "var(--color-background)" }}
		>
			<div className="gui-settings-surface" style={{ height: "100%", margin: 12 }}>
				<div
					className="gui-settings-content"
					style={{ "--gui-settings-content-max": contentMax, height: "100%" } as CSSProperties}
				>
					<h2 className="gui-settings-page-title">{t("settings.secrets")}</h2>
					<SecretsSettingsPage rpc={rpc as never} />
				</div>
			</div>
		</div>
	);
};

function setNativeValue(input: HTMLInputElement | null, value: string): void {
	if (!input) return;
	const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
	setter?.call(input, value);
	input.dispatchEvent(new Event("input", { bubbles: true }));
}

function metrics(body: ParentNode): Record<string, unknown> {
	const content = body.querySelector<HTMLElement>(".gui-settings-content");
	const form = body.querySelector<HTMLFormElement>("form[data-secret-form]");
	const panel = body.querySelector<HTMLFormElement>("form[data-secret-edit-form]");
	const active = form ?? panel;
	const row = (name: string) => body.querySelector<HTMLElement>(`[data-secret-name="${name}"]`);
	const metaOf = (name: string) => row(name)?.querySelector(".gui-secret-row-meta-line")?.textContent?.trim() ?? null;
	const filters = [...body.querySelectorAll<HTMLElement>(".gui-secret-filter [role='radio']")].map(
		node => node.textContent?.trim() ?? "",
	);
	const addCard = body.querySelector<HTMLButtonElement>('[data-secret-action="add-card"]');
	const addContact = body.querySelector<HTMLButtonElement>('[data-secret-action="add-contact"]');
	const editButtons = [...body.querySelectorAll<HTMLButtonElement>('[data-secret-action="edit"]')];
	const save = active?.querySelector<HTMLButtonElement>('button[type="submit"]');
	const saveRect = save?.getBoundingClientRect();
	const selectTrigger = active?.querySelector(".gui-select-trigger")?.textContent?.trim() ?? null;
	return {
		rows: [...body.querySelectorAll<HTMLElement>("[data-secret-name]")].map(node => node.dataset.secretName ?? ""),
		filters,
		addCardExists: addCard !== null,
		addContactExists: addContact !== null,
		addDisabled: addCard?.disabled ?? false,
		editButtons: editButtons.length,
		editDisabled: editButtons.length > 0 && editButtons.every(button => button.disabled),
		cardMeta: metaOf("VISA_PERSONAL"),
		contactMeta: metaOf("HOME_ADDRESS"),
		cardBrand: row("VISA_PERSONAL")?.dataset.secretBrand ?? null,
		cardLast4: row("VISA_PERSONAL")?.dataset.secretLast4 ?? null,
		formKind: form?.getAttribute("data-secret-form") ?? null,
		editPanel: panel?.getAttribute("data-secret-edit-form") ?? null,
		numberMasked: active?.querySelector<HTMLInputElement>('[data-secret-field="card-number"]')?.type === "password",
		cvcMasked: active?.querySelector<HTMLInputElement>('[data-secret-field="card-cvc"]')?.type === "password",
		brandHint:
			form
				?.querySelector('[data-secret-field="card-number"]')
				?.closest(".gui-settings-field")
				?.querySelector(".gui-settings-field-hint")
				?.textContent?.trim() ?? null,
		selectTrigger,
		fieldCount: active?.querySelectorAll("[data-secret-field]").length ?? 0,
		editMonth: active?.querySelector<HTMLInputElement>('[data-secret-field="edit-card-exp-month"]')?.value ?? null,
		editHolder: active?.querySelector<HTMLInputElement>('[data-secret-field="edit-card-holder"]')?.value ?? null,
		contactRows: active?.querySelectorAll("[data-secret-contact-row]").length ?? 0,
		saveVisible:
			saveRect !== undefined &&
			saveRect.top >= 0 &&
			saveRect.bottom <= window.innerHeight + 1 &&
			saveRect.height > 0,
		lockedTitle: (body.textContent ?? "").includes("保险库已锁定"),
		horizontalOverflow: content ? content.scrollWidth > content.clientWidth + 1 : false,
		pageOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
	};
}

async function renderList(root: HTMLElement, status: unknown = UNLOCKED): Promise<void> {
	localStorage.clear();
	await mount(shell(makeRpc(status)), root);
	await sleep(220);
}

async function fillCard(root: HTMLElement): Promise<void> {
	const form = root.querySelector<HTMLFormElement>('form[data-secret-form="card"]');
	if (!form) return;
	const values: Array<[string, string]> = [
		["card-name", "VISA_PERSONAL"],
		["card-number", "4242 4242 4242 4242"],
		["card-exp-month", "12"],
		["card-exp-year", "2028"],
		["card-cvc", "123"],
		["card-holder", "LI LEI"],
		["card-purpose", "买书"],
	];
	for (const [field, value] of values) {
		setNativeValue(form.querySelector<HTMLInputElement>(`[data-secret-field="${field}"]`), value);
		await sleep(20);
	}
	form.querySelector<HTMLButtonElement>(".gui-select-trigger")?.click();
	await sleep(80);
	const option = [...document.querySelectorAll<HTMLElement>(".gui-select-opt")].find(node =>
		(node.textContent ?? "").includes("HOME_ADDRESS"),
	);
	option?.click();
	await sleep(80);
}

async function fillContact(root: HTMLElement): Promise<void> {
	const form = root.querySelector<HTMLFormElement>('form[data-secret-form="contact"]');
	if (!form) return;
	const values: Array<[string, string]> = [
		["contact-entry-name", "HOME_ADDRESS"],
		["contact-name", "Li Lei"],
		["contact-line1", "No. 1 Main Street"],
		["contact-city", "Beijing"],
		["contact-postalCode", "100000"],
		["contact-country", "CN"],
		["contact-phone", "+86 138 0000 0000"],
		["contact-email", "lilei@example.com"],
		["contact-purpose", "收货"],
	];
	for (const [field, value] of values) {
		setNativeValue(form.querySelector<HTMLInputElement>(`[data-secret-field="${field}"]`), value);
		await sleep(20);
	}
}

export default {
	"w510-vault-list": {
		capture: ".gui-settings-main",
		async render(root) {
			await renderList(root);
		},
		measure: metrics,
		expect: {
			rows: ["GITHUB_TOKEN", "VISA_PERSONAL", "HOME_ADDRESS", "WORK_ADDRESS", "ACME_PORTAL"],
			filters: ["全部 · 5", "登录 · 1", "密钥 · 1", "卡片 · 1", "联系人 · 2"],
			addCardExists: true,
			addContactExists: true,
			editButtons: 5,
			cardBrand: "visa",
			cardLast4: "4242",
			cardMeta: "Visa •••• 4242 · 有效至 12/2028 · LI LEI · 账单：HOME_ADDRESS · 仅 鲸娘 · 买书",
			contactMeta: "Li Lei · 有地址 · 有电话 · 有邮箱 · 收货",
			horizontalOverflow: false,
			pageOverflow: false,
		},
	},
	"w510-vault-add-card": {
		capture: ".gui-settings-main",
		async render(root) {
			await renderList(root);
			root.querySelector<HTMLButtonElement>('[data-secret-action="add-card"]')?.click();
			await sleep(200);
			await fillCard(root);
		},
		measure: metrics,
		expect: {
			formKind: "card",
			numberMasked: true,
			cvcMasked: true,
			brandHint: "识别为 Visa",
			selectTrigger: "HOME_ADDRESS",
			horizontalOverflow: false,
			pageOverflow: false,
		},
	},
	"w510-vault-add-card-lower": {
		capture: ".gui-settings-main",
		async render(root) {
			await renderList(root);
			root.querySelector<HTMLButtonElement>('[data-secret-action="add-card"]')?.click();
			await sleep(200);
			await fillCard(root);
			const content = root.querySelector<HTMLElement>(".gui-settings-content");
			if (content) content.scrollTop = content.scrollHeight;
			await sleep(180);
		},
		measure: metrics,
		expect: { formKind: "card", saveVisible: true, horizontalOverflow: false },
	},
	"w510-vault-add-contact": {
		capture: ".gui-settings-main",
		async render(root) {
			await renderList(root);
			root.querySelector<HTMLButtonElement>('[data-secret-action="add-contact"]')?.click();
			await sleep(200);
			await fillContact(root);
		},
		measure: metrics,
		expect: { formKind: "contact", fieldCount: 11, horizontalOverflow: false, pageOverflow: false },
	},
	"w510-vault-edit-card": {
		capture: ".gui-settings-main",
		async render(root) {
			await renderList(root);
			root
				.querySelector<HTMLButtonElement>('[data-secret-name="VISA_PERSONAL"] [data-secret-action="edit"]')
				?.click();
			await sleep(260);
		},
		measure: metrics,
		expect: {
			editPanel: "VISA_PERSONAL",
			editMonth: "12",
			editHolder: "LI LEI",
			selectTrigger: "HOME_ADDRESS",
			horizontalOverflow: false,
			pageOverflow: false,
		},
	},
	"w510-vault-edit-contact": {
		capture: ".gui-settings-main",
		async render(root) {
			await renderList(root);
			root
				.querySelector<HTMLButtonElement>('[data-secret-name="HOME_ADDRESS"] [data-secret-action="edit"]')
				?.click();
			await sleep(260);
		},
		measure: metrics,
		expect: { editPanel: "HOME_ADDRESS", contactRows: 9, horizontalOverflow: false, pageOverflow: false },
	},
	"w510-vault-locked": {
		capture: ".gui-settings-main",
		async render(root) {
			await renderList(root, LOCKED);
		},
		measure: metrics,
		expect: {
			lockedTitle: true,
			addDisabled: true,
			editButtons: 5,
			editDisabled: true,
			horizontalOverflow: false,
		},
	},
} satisfies Record<string, GuiScenario>;
