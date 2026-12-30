import { t } from "@musepi/client-core";
/**
 * W500 Vault settings page probe: real SecretsSettingsPage in the real settings
 * surface/stylesheet, light+dark, desktop and narrow.
 *
 * Scenarios:
 *  - list (mixed logins/secrets, counts, row metadata, 2FA mark, search field);
 *  - add-login form (filled, exact-host checked) and its lower half scrolled in;
 *  - Logins filter applied;
 *  - search by site/username/name;
 *  - locked vault: add-login/add-secret disabled.
 */
import type { CSSProperties } from "react";
import SecretsSettingsPage from "../../src/plugins/ui-secrets/page";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement, sleep } from "../gui-probe-helpers";

const NOW = Date.now();

const ENTRIES = [
	{
		name: "GITHUB_TOKEN",
		purpose: "拉取私有仓库",
		scope: "all",
		kind: "secret",
		delivery: "env",
		createdAt: NOW - 86_400_000,
		updatedAt: NOW - 86_400_000,
		lastUsedAt: NOW - 5 * 60_000,
	},
	{
		name: "STRIPE_KEY",
		purpose: "收款 webhook",
		scope: ["D:\\work"],
		kind: "secret",
		delivery: "file",
		createdAt: NOW - 86_400_000,
		updatedAt: NOW - 86_400_000,
	},
	{
		name: "ACME_PORTAL",
		purpose: "团队门户",
		scope: "all",
		kind: "login",
		login: {
			site: "example.com",
			hosts: [],
			exactHost: false,
			username: "me@example.com",
			hasTotp: true,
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
		login: {
			site: "gitlab.com",
			hosts: ["gitlab.com"],
			exactHost: true,
			username: "octo",
			hasTotp: false,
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

function makeRpc(status: unknown = UNLOCKED, entries: unknown[] = ENTRIES) {
	return {
		request: async (method: string) => {
			if (method === "secret.status") return status;
			if (method === "secret.list") return { entries, count: entries.length };
			if (method === "secret.mcpGrants") {
				return {
					servers: [{ server: "github", target: "url:https://mcp.github.example/api", keys: ["GITHUB_TOKEN"] }],
				};
			}
			if (method === "mcp.servers.list") return { servers: [] };
			if (method === "secret.set") return { entry: entries[0] };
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

function boxOf(node: Element | null) {
	if (!node) return null;
	const rect = node.getBoundingClientRect();
	return {
		x: Math.round(rect.x),
		y: Math.round(rect.y),
		w: Math.round(rect.width),
		h: Math.round(rect.height),
	};
}

function rowsOf(body: ParentNode): string[] {
	return [...body.querySelectorAll<HTMLElement>("[data-secret-name]")].map(node => node.dataset.secretName ?? "");
}

function filteredRows(body: ParentNode, names: string[]) {
	return names.map(name => body.querySelector<HTMLElement>(`[data-secret-name="${name}"]`));
}

function measure(body: ParentNode) {
	const content = body.querySelector<HTMLElement>(".gui-settings-content");
	const page = body.querySelector<HTMLElement>(".gui-secret-section");
	const search = body.querySelector<HTMLInputElement>(".gui-search-input");
	const filters = [...body.querySelectorAll<HTMLElement>(".gui-secret-filter [role='radio']")].map(
		node => node.textContent?.trim() ?? "",
	);
	const [githubRow, stripeRow, acmeRow, gitlabRow] = filteredRows(body, [
		"GITHUB_TOKEN",
		"STRIPE_KEY",
		"ACME_PORTAL",
		"GITLAB_LOGIN",
	]);
	const metaOf = (row: HTMLElement | null | undefined) =>
		row?.querySelector<HTMLElement>(".gui-secret-row-meta-line")?.textContent?.trim() ?? "";
	const addLogin = body.querySelector<HTMLButtonElement>('[data-secret-action="add-login"]');
	const addSecret = body.querySelector<HTMLButtonElement>(".gui-secret-listhead-actions .gui-btn-primary");
	const form = body.querySelector<HTMLFormElement>('form[data-secret-form="login"]');
	const exact = body.querySelector<HTMLButtonElement>('[data-secret-field="exact-host"]');
	const password = body.querySelector<HTMLInputElement>('[data-secret-field="login-password"]');
	const totp = body.querySelector<HTMLInputElement>('[data-secret-field="login-totp"]');
	const saveButton = form?.querySelector<HTMLButtonElement>('button[type="submit"]');
	const saveRect = saveButton?.getBoundingClientRect();
	return {
		addLoginExists: addLogin !== null,
		addLoginDisabled: addLogin?.disabled ?? false,
		addSecretDisabled: addSecret?.disabled ?? false,
		lockedTitle: (body.textContent ?? "").includes("保险库已锁定"),
		protectionLocked: body.querySelector<HTMLElement>("[data-secret-protection]")?.dataset.secretLocked ?? null,
		filters,
		rows: rowsOf(body),
		loginRows: body.querySelectorAll('[data-secret-kind="login"]').length,
		secretRows: body.querySelectorAll('[data-secret-kind="secret"]').length,
		twoFaTags: body.querySelectorAll('[data-secret-2fa="true"]').length,
		twoFaText: body.querySelector('[data-secret-2fa="true"]')?.textContent?.trim() ?? null,
		githubMeta: metaOf(githubRow),
		stripeMeta: metaOf(stripeRow),
		acmeMeta: metaOf(acmeRow),
		gitlabMeta: metaOf(gitlabRow),
		gitlabTwoFa:
			gitlabRow?.querySelector("[data-secret-2fa]") !== undefined &&
			gitlabRow?.querySelector("[data-secret-2fa]") !== null,
		searchPlaceholder: search?.getAttribute("placeholder") ?? null,
		searchValue: search?.value ?? null,
		formExists: form !== null,
		formKind: form?.getAttribute("data-secret-form") ?? null,
		formFieldCount: form?.querySelectorAll("[data-secret-field]").length ?? 0,
		passwordType: password?.getAttribute("type") ?? null,
		totpType: totp?.getAttribute("type") ?? null,
		passwordValueLength: password?.value?.length ?? 0,
		exactChecked: exact?.getAttribute("aria-checked") ?? null,
		scopeHint: (form?.textContent ?? "").includes("对所有会话生效"),
		saveButtonVisible:
			saveRect !== undefined &&
			saveRect.top >= 0 &&
			saveRect.bottom <= window.innerHeight + 1 &&
			saveRect.height > 0,
		contentScrollTop: content?.scrollTop ?? 0,
		contentScrollable: content ? content.scrollHeight > content.clientHeight + 1 : false,
		horizontalOverflow: body
			? (body as Element).querySelector(".gui-settings-content") !== null &&
				(content ? content.scrollWidth > content.clientWidth + 1 : false)
			: false,
		pageOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
		page: readElement(page),
		contentBox: boxOf(content),
		formBox: boxOf(form),
	};
}

function setNativeValue(input: HTMLInputElement | null, value: string): void {
	if (!input) return;
	const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
	setter?.call(input, value);
	input.dispatchEvent(new Event("input", { bubbles: true }));
}

function clickRadio(root: ParentNode, text: string): void {
	const radio = [...root.querySelectorAll<HTMLButtonElement>(".gui-secret-filter [role='radio']")].find(node =>
		(node.textContent ?? "").includes(text),
	);
	radio?.click();
}

async function fillLoginForm(root: HTMLElement): Promise<void> {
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
		await sleep(20);
	}
	root.querySelector<HTMLButtonElement>('[data-secret-field="exact-host"]')?.click();
	await sleep(80);
}

async function renderList(root: HTMLElement, status: unknown = UNLOCKED): Promise<void> {
	localStorage.clear();
	await mount(shell(makeRpc(status)), root);
	await sleep(200);
}

export default {
	"w500-vault-list": {
		capture: ".gui-settings-main",
		async render(root) {
			await renderList(root);
		},
		measure(body) {
			return measure(body);
		},
		expect: {
			addLoginExists: true,
			filters: ["全部 · 4", "登录 · 2", "密钥 · 2", "卡片 · 0", "联系人 · 0"],
			rows: ["GITHUB_TOKEN", "STRIPE_KEY", "ACME_PORTAL", "GITLAB_LOGIN"],
			loginRows: 2,
			secretRows: 2,
			twoFaTags: 1,
			twoFaText: "2FA",
			searchPlaceholder: "搜索保险库",
			horizontalOverflow: false,
			pageOverflow: false,
		},
	},
	"w500-vault-add-login": {
		capture: ".gui-settings-main",
		async render(root) {
			await renderList(root);
			root.querySelector<HTMLButtonElement>('[data-secret-action="add-login"]')?.click();
			await sleep(180);
			await fillLoginForm(root);
		},
		measure(body) {
			return measure(body);
		},
		expect: {
			formExists: true,
			formKind: "login",
			passwordType: "password",
			totpType: "password",
			passwordValueLength: 12,
			exactChecked: "true",
			scopeHint: true,
			horizontalOverflow: false,
			pageOverflow: false,
		},
	},
	"w500-vault-add-login-lower": {
		capture: ".gui-settings-main",
		async render(root) {
			await renderList(root);
			root.querySelector<HTMLButtonElement>('[data-secret-action="add-login"]')?.click();
			await sleep(180);
			await fillLoginForm(root);
			const content = root.querySelector<HTMLElement>(".gui-settings-content");
			if (content) content.scrollTop = content.scrollHeight;
			await sleep(120);
		},
		measure(body) {
			return measure(body);
		},
		expect: {
			formExists: true,
			saveButtonVisible: true,
			exactChecked: "true",
			horizontalOverflow: false,
			pageOverflow: false,
		},
	},
	"w500-vault-logins": {
		capture: ".gui-settings-main",
		async render(root) {
			await renderList(root);
			clickRadio(root, "登录");
			await sleep(160);
		},
		measure(body) {
			return measure(body);
		},
		expect: {
			rows: ["ACME_PORTAL", "GITLAB_LOGIN"],
			loginRows: 2,
			secretRows: 0,
			twoFaTags: 1,
			horizontalOverflow: false,
		},
	},
	"w500-vault-search": {
		capture: ".gui-settings-main",
		async render(root) {
			await renderList(root);
			setNativeValue(root.querySelector<HTMLInputElement>(".gui-search-input"), "gitlab");
			await sleep(160);
		},
		measure(body) {
			return measure(body);
		},
		expect: {
			rows: ["GITLAB_LOGIN"],
			searchValue: "gitlab",
			filters: ["全部 · 4", "登录 · 2", "密钥 · 2", "卡片 · 0", "联系人 · 0"],
			horizontalOverflow: false,
		},
	},
	"w500-vault-locked": {
		capture: ".gui-settings-main",
		async render(root) {
			await renderList(root, LOCKED);
		},
		measure(body) {
			return measure(body);
		},
		expect: {
			addLoginExists: true,
			addLoginDisabled: true,
			addSecretDisabled: true,
			lockedTitle: true,
			protectionLocked: "true",
			filters: ["全部 · 4", "登录 · 2", "密钥 · 2", "卡片 · 0", "联系人 · 0"],
		},
	},
} satisfies Record<string, GuiScenario>;
