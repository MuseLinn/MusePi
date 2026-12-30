import { t } from "@musepi/client-core";
/**
 * W501 Vault probe: per-bot grants + login extensions (extra fields, alsoOn,
 * edit/authorize panel) in the real settings surface and stylesheet, light+dark,
 * desktop and narrow.
 */
import type { CSSProperties } from "react";
import SecretsSettingsPage from "../../src/plugins/ui-secrets/page";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement, sleep } from "../gui-probe-helpers";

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
		name: "STRIPE_KEY",
		purpose: "收款 webhook",
		scope: "all",
		kind: "secret",
		bots: ["bot-a"],
		delivery: "file",
		createdAt: NOW - 86_400_000,
		updatedAt: NOW - 86_400_000,
	},
	{
		name: "ACME_PORTAL",
		purpose: "团队门户",
		scope: "all",
		kind: "login",
		bots: ["bot-a", "bot-b"],
		login: {
			site: "example.com",
			hosts: [],
			exactHost: false,
			username: "me@example.com",
			hasTotp: true,
			alsoOn: ["https://accounts.example.com", "https://sso.example.org:8443"],
			extraFields: [
				{ label: "Account ID", hidden: true },
				{ label: "PIN", hidden: true },
			],
		},
		delivery: "env",
		createdAt: NOW - 86_400_000,
		updatedAt: NOW - 86_400_000,
	},
	{
		name: "GITLAB_LOGIN",
		purpose: "代码托管",
		scope: "all",
		kind: "login",
		bots: "all",
		login: {
			site: "gitlab.com",
			hosts: ["gitlab.com"],
			exactHost: true,
			username: "octo",
			hasTotp: false,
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
	count: 4,
	protectedBy: "key-file",
	connectors: { protectedBy: "key-file", locked: false },
};

const LOCKED = {
	mode: "encrypted",
	count: 4,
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
			if (method === "secret.mcpGrants") {
				return {
					servers: [{ server: "github", target: "url:https://mcp.github.example/api", keys: ["GITHUB_TOKEN"] }],
				};
			}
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

function rowByName(body: ParentNode, name: string): HTMLElement | null {
	return body.querySelector<HTMLElement>(`[data-secret-name="${name}"]`);
}

function baseMeasure(body: ParentNode) {
	const content = body.querySelector<HTMLElement>(".gui-settings-content");
	const row = (name: string) => rowByName(body, name);
	const tagOf = (name: string) => row(name)?.querySelector("[data-secret-bots-tag]")?.textContent?.trim() ?? null;
	const detailOf = (name: string) =>
		row(name)?.querySelector("[data-secret-login-detail]")?.textContent?.trim() ?? null;
	const metaOf = (name: string) => row(name)?.querySelector(".gui-secret-row-meta-line")?.textContent?.trim() ?? "";
	const editButtons = [...body.querySelectorAll<HTMLButtonElement>('[data-secret-action="edit"]')];
	const addLogin = body.querySelector<HTMLButtonElement>('[data-secret-action="add-login"]');
	return {
		rows: [...body.querySelectorAll<HTMLElement>("[data-secret-name]")].map(node => node.dataset.secretName ?? ""),
		botsOf: Object.fromEntries(
			["GITHUB_TOKEN", "STRIPE_KEY", "ACME_PORTAL", "GITLAB_LOGIN"].map(name => [
				name,
				row(name)?.dataset.secretBots ?? null,
			]),
		),
		tagStripe: tagOf("STRIPE_KEY"),
		tagAcme: tagOf("ACME_PORTAL"),
		tagGithub: tagOf("GITHUB_TOKEN"),
		metaStripe: metaOf("STRIPE_KEY"),
		metaAcme: metaOf("ACME_PORTAL"),
		detailAcme: detailOf("ACME_PORTAL"),
		detailGitlab: detailOf("GITLAB_LOGIN"),
		editButtons: editButtons.length,
		editDisabled: editButtons.every(button => button.disabled),
		addLoginExists: addLogin !== null,
		addLoginDisabled: addLogin?.disabled ?? false,
		lockedTitle: (body.textContent ?? "").includes("保险库已锁定"),
		horizontalOverflow: content ? content.scrollWidth > content.clientWidth + 1 : false,
		pageOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
	};
}

function panelMeasure(body: ParentNode) {
	const panel = body.querySelector<HTMLFormElement>("form[data-secret-edit-form]");
	const loginForm = body.querySelector<HTMLFormElement>('form[data-secret-form="login"]');
	const form = panel ?? loginForm;
	const radios = [...(form?.querySelectorAll<HTMLButtonElement>('[data-secret-bots-block] [role="radio"]') ?? [])];
	const botChecks = [...(form?.querySelectorAll<HTMLButtonElement>("[data-secret-bot]") ?? [])];
	const extraRows = [...(form?.querySelectorAll<HTMLElement>("[data-secret-extra-row]") ?? [])];
	const alsoRows = [...(form?.querySelectorAll<HTMLElement>("[data-secret-also-row]") ?? [])];
	const save = form?.querySelector<HTMLButtonElement>('button[type="submit"]');
	const saveRect = save?.getBoundingClientRect();
	const content = body.querySelector<HTMLElement>(".gui-settings-content");
	return {
		...baseMeasure(body),
		editPanel: panel?.getAttribute("data-secret-edit-form") ?? null,
		loginForm: loginForm?.getAttribute("data-secret-form") ?? null,
		botsMode:
			radios.length > 0
				? (radios.find(radio => radio.getAttribute("aria-checked") === "true")?.textContent?.trim() ?? null)
				: null,
		botChecks: botChecks.map(button => `${button.dataset.secretBot}:${button.getAttribute("aria-checked")}`),
		extraRows: extraRows.length,
		alsoRows: alsoRows.length,
		extraValueTypes: extraRows.map(
			row => row.querySelector<HTMLInputElement>('[data-secret-field$="-extra-value"]')?.type ?? null,
		),
		extraPlaceholders: extraRows.map(
			row => row.querySelector<HTMLInputElement>('[data-secret-field$="-extra-value"]')?.placeholder ?? null,
		),
		hasSiteField: form?.querySelector('[data-secret-field="edit-site"]') !== null,
		hasUsernameField: form?.querySelector('[data-secret-field="edit-username"]') !== null,
		hasClearTotp: form?.querySelector('[data-secret-field="edit-clear-totp"]') !== null,
		// The edit panel never carries a login-password input; masked extra-field
		// values (type=password) are expected and counted separately.
		hasPasswordField:
			form?.querySelector('[data-secret-field="login-password"], [data-secret-field="edit-password"]') !== null,
		passwordInputs: form?.querySelectorAll('input[type="password"]').length ?? 0,
		alsoOnValue: form?.querySelector<HTMLInputElement>('[data-secret-field$="-also-on"]')?.value ?? null,
		saveVisible:
			saveRect !== undefined &&
			saveRect.top >= 0 &&
			saveRect.bottom <= window.innerHeight + 1 &&
			saveRect.height > 0,
		contentScrollTop: content?.scrollTop ?? 0,
	};
}

async function renderList(root: HTMLElement, status: unknown = UNLOCKED): Promise<void> {
	localStorage.clear();
	await mount(shell(makeRpc(status)), root);
	await sleep(220);
}

async function fillLoginBase(root: HTMLElement): Promise<void> {
	const fields: Array<[string, string]> = [
		["login-name", "ACME_PORTAL"],
		["login-site", "example.com"],
		["login-username", "me@example.com"],
		["login-password", "hunter2-long"],
		["login-totp", "JBSWY3DPEHPK3PXP"],
		["login-purpose", "团队门户"],
	];
	for (const [field, value] of fields) {
		setNativeValue(root.querySelector<HTMLInputElement>(`[data-secret-field="${field}"]`), value);
		await sleep(15);
	}
}

async function fillAddLoginExtras(root: HTMLElement): Promise<void> {
	const form = root.querySelector<HTMLFormElement>('form[data-secret-form="login"]');
	if (!form) return;
	await fillLoginBase(root);
	form.querySelector<HTMLButtonElement>('[data-secret-action="login-extra-add"]')?.click();
	await sleep(60);
	form.querySelector<HTMLButtonElement>('[data-secret-action="login-extra-add"]')?.click();
	await sleep(60);
	const rows = [...form.querySelectorAll<HTMLElement>("[data-secret-extra-row]")];
	setNativeValue(
		rows[0]?.querySelector<HTMLInputElement>('[data-secret-field="login-extra-label"]') ?? null,
		"Account ID",
	);
	setNativeValue(
		rows[0]?.querySelector<HTMLInputElement>('[data-secret-field="login-extra-value"]') ?? null,
		"acct-42",
	);
	await sleep(40);
	rows[0]?.querySelector<HTMLButtonElement>('[data-secret-field="login-extra-hidden"]')?.click();
	await sleep(40);
	setNativeValue(rows[1]?.querySelector<HTMLInputElement>('[data-secret-field="login-extra-label"]') ?? null, "PIN");
	setNativeValue(rows[1]?.querySelector<HTMLInputElement>('[data-secret-field="login-extra-value"]') ?? null, "4321");
	await sleep(40);
	form.querySelector<HTMLButtonElement>('[data-secret-action="login-also-on-add"]')?.click();
	await sleep(60);
	setNativeValue(
		form.querySelector<HTMLInputElement>('[data-secret-field="login-also-on"]'),
		"https://accounts.example.com/login",
	);
	await sleep(100);
}

async function openEdit(root: HTMLElement, name: string): Promise<void> {
	root.querySelector<HTMLButtonElement>(`[data-secret-name="${name}"] [data-secret-action="edit"]`)?.click();
	await sleep(200);
}

export default {
	"w501-vault-list": {
		capture: ".gui-settings-main",
		async render(root) {
			await renderList(root);
		},
		measure(body) {
			return baseMeasure(body);
		},
		expect: {
			rows: ["GITHUB_TOKEN", "STRIPE_KEY", "ACME_PORTAL", "GITLAB_LOGIN"],
			tagStripe: "仅 鲸娘",
			tagAcme: "仅 2 个 Bot",
			tagGithub: null,
			metaStripe: "文件 · 仅 鲸娘 · 收款 webhook",
			metaAcme: "example.com · me@example.com · 仅 2 个 Bot · 团队门户",
			editButtons: 4,
			editDisabled: false,
			horizontalOverflow: false,
			pageOverflow: false,
		},
	},
	"w501-add-login-extras": {
		capture: ".gui-settings-main",
		async render(root) {
			await renderList(root);
			root.querySelector<HTMLButtonElement>('[data-secret-action="add-login"]')?.click();
			await sleep(180);
			await fillAddLoginExtras(root);
		},
		measure(body) {
			return panelMeasure(body);
		},
		expect: {
			loginForm: "login",
			extraRows: 2,
			alsoRows: 1,
			extraValueTypes: ["text", "password"],
			alsoOnValue: "https://accounts.example.com/login",
			hasSiteField: false,
			horizontalOverflow: false,
			pageOverflow: false,
		},
	},
	"w501-add-login-extras-lower": {
		capture: ".gui-settings-main",
		async render(root) {
			await renderList(root);
			root.querySelector<HTMLButtonElement>('[data-secret-action="add-login"]')?.click();
			await sleep(180);
			await fillAddLoginExtras(root);
			const content = root.querySelector<HTMLElement>(".gui-settings-content");
			if (content) content.scrollTop = content.scrollHeight;
			await sleep(140);
		},
		measure(body) {
			return panelMeasure(body);
		},
		expect: {
			loginForm: "login",
			saveVisible: true,
			extraRows: 2,
			alsoRows: 1,
			horizontalOverflow: false,
		},
	},
	"w501-edit-login": {
		capture: ".gui-settings-main",
		async render(root) {
			await renderList(root);
			await openEdit(root, "ACME_PORTAL");
		},
		measure(body) {
			return panelMeasure(body);
		},
		expect: {
			editPanel: "ACME_PORTAL",
			botsMode: "指定 Bot",
			botChecks: ["bot-a:true", "bot-b:true"],
			hasSiteField: true,
			hasUsernameField: true,
			hasClearTotp: true,
			extraRows: 2,
			alsoRows: 2,
			extraValueTypes: ["password", "password"],
			hasPasswordField: false,
			passwordInputs: 2,
			horizontalOverflow: false,
			pageOverflow: false,
		},
	},
	"w501-edit-login-lower": {
		capture: ".gui-settings-main",
		async render(root) {
			await renderList(root);
			await openEdit(root, "ACME_PORTAL");
			const content = root.querySelector<HTMLElement>(".gui-settings-content");
			// The HeightMorph transition is still settling right after open: scroll
			// once now and once after it finishes so the bottom is really reached.
			if (content) content.scrollTop = content.scrollHeight;
			await sleep(320);
			if (content) content.scrollTop = content.scrollHeight;
			await sleep(160);
		},
		measure(body) {
			return panelMeasure(body);
		},
		expect: {
			editPanel: "ACME_PORTAL",
			saveVisible: true,
			horizontalOverflow: false,
		},
	},
	"w501-edit-secret": {
		capture: ".gui-settings-main",
		async render(root) {
			await renderList(root);
			await openEdit(root, "STRIPE_KEY");
		},
		measure(body) {
			return panelMeasure(body);
		},
		expect: {
			editPanel: "STRIPE_KEY",
			botsMode: "指定 Bot",
			botChecks: ["bot-a:true", "bot-b:false"],
			hasSiteField: false,
			hasUsernameField: false,
			extraRows: 0,
			alsoRows: 0,
			horizontalOverflow: false,
		},
	},
	"w501-vault-locked": {
		capture: ".gui-settings-main",
		async render(root) {
			await renderList(root, LOCKED);
		},
		measure(body) {
			return baseMeasure(body);
		},
		expect: {
			lockedTitle: true,
			addLoginExists: true,
			addLoginDisabled: true,
			editButtons: 4,
			editDisabled: true,
			horizontalOverflow: false,
		},
	},
} satisfies Record<string, GuiScenario>;
