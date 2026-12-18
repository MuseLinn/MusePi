/**
 * W503 HTTP injection probe: SecretCard footer/identity plus Vault add/list
 * states with HTTP delivery, real stylesheets, light+dark, wide and narrow.
 */
import type { CSSProperties } from "react";
import { t } from "@musepi/client-core";
import { SecretCard } from "@musepi/client-core/src/components/SecretCard";
import SecretsSettingsPage from "../../src/plugins/ui-secrets/page";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

const NOW = Date.now();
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
const ENTRIES = [
	{
		name: "HTTP_API",
		purpose: "调用接口",
		scope: "all",
		kind: "secret",
		delivery: "http",
		http: { scheme: "bearer", origins: ["https://api.example.com", "https://admin.example.com"] },
		createdAt: NOW - 86_400_000,
		updatedAt: NOW - 86_400_000,
	},
	{
		name: "HTTP_HEADER",
		purpose: "自定义头",
		scope: "all",
		kind: "secret",
		delivery: "http",
		http: { scheme: "header", header: "X-API-Key", origins: ["https://widgets.example.com:8443"] },
		createdAt: NOW - 86_400_000,
		updatedAt: NOW - 86_400_000,
	},
	{
		name: "GITHUB_TOKEN",
		purpose: "拉取私有仓库",
		scope: "all",
		kind: "secret",
		delivery: "env",
		createdAt: NOW - 86_400_000,
		updatedAt: NOW - 86_400_000,
	},
	{
		name: "ACME_PORTAL",
		purpose: "团队门户",
		scope: "all",
		kind: "login",
		login: { site: "example.com", hosts: [], exactHost: false, username: "me@example.com", hasTotp: true },
		delivery: "env",
		createdAt: NOW - 86_400_000,
		updatedAt: NOW - 86_400_000,
	},
];

function makeRpc(status: unknown = UNLOCKED, entries: unknown[] = ENTRIES) {
	return {
		request: async (method: string) => {
			if (method === "secret.status") return status;
			if (method === "secret.list") return { entries, count: entries.length };
			if (method === "secret.mcpGrants") return { servers: [] };
			if (method === "bot.list") return [{ id: "bot-a", name: "鲸娘" }];
			if (method === "secret.set") return { entry: entries[0] };
			return { ok: true };
		},
	} as never;
}

const shell = (rpc: unknown) => {
	const contentMax = typeof window !== "undefined" && window.innerWidth < 1000 ? "560px" : "840px";
	return (
		<div className="gui-settings-main" style={{ width: "100%", height: "100%", background: "var(--color-background)" }}>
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

function metaOf(body: ParentNode, name: string): string {
	return (
		body
			.querySelector<HTMLElement>(`[data-secret-name="${name}"] .gui-secret-row-meta-line`)
			?.textContent?.trim() ?? ""
	);
}

function vaultMeasure(body: ParentNode) {
	const content = body.querySelector<HTMLElement>(".gui-settings-content");
	const form = body.querySelector<HTMLFormElement>("form[data-secret-form]");
	const formText = form?.textContent ?? "";
	const fields = [...(form?.querySelectorAll<HTMLInputElement>("[data-secret-field]") ?? [])].map(
		input => input.dataset.secretField ?? "",
	);
	const save = form?.querySelector<HTMLButtonElement>('button[type="submit"]');
	return {
		rows: [...body.querySelectorAll<HTMLElement>("[data-secret-name]")].map(
			node => node.dataset.secretName ?? "",
		),
		httpRows: body.querySelectorAll('[data-secret-http="true"]').length,
		httpApiMeta: metaOf(body, "HTTP_API"),
		httpHeaderMeta: metaOf(body, "HTTP_HEADER"),
		httpApiOrigins: body.querySelector<HTMLElement>('[data-secret-name="HTTP_API"]')?.dataset.secretHttpOrigins ?? "",
		filters: [...body.querySelectorAll<HTMLElement>(".gui-secret-filter [role='radio']")].map(
			node => node.textContent?.trim() ?? "",
		),
		formExists: form !== null,
		formFields: fields,
		formText,
		headerValue: form?.querySelector<HTMLInputElement>('[data-secret-field="http-header"]')?.value ?? null,
		originsValue: form?.querySelector<HTMLInputElement>('[data-secret-field="http-origins"]')?.value ?? null,
		addSecretDisabled: body.querySelector<HTMLButtonElement>(".gui-secret-listhead-actions .gui-btn-primary")?.disabled ?? false,
		replaceDisabled:
			body.querySelector<HTMLButtonElement>('[data-secret-name="HTTP_API"] [data-secret-action="replace"]')
				?.disabled ?? false,
		saveDisabled: save?.disabled ?? false,
		horizontalOverflow: content ? content.scrollWidth > content.clientWidth + 1 : false,
		pageOverflow: typeof window !== "undefined" && document.documentElement.scrollWidth > window.innerWidth + 1,
	};
}

function setNativeValue(input: HTMLInputElement | null, value: string): void {
	if (!input) return;
	const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
	setter?.call(input, value);
	input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function renderVault(root: HTMLElement, status: unknown = UNLOCKED): Promise<void> {
	localStorage.clear();
	await mount(shell(makeRpc(status)), root);
	await sleep(220);
}

async function renderHttpForm(root: HTMLElement): Promise<void> {
	await renderVault(root);
	root.querySelector<HTMLButtonElement>(".gui-secret-listhead-actions .gui-btn-primary")?.click();
	await sleep(160);
	const form = root.querySelector<HTMLFormElement>("form[data-secret-form]");
	if (!form) return;
	const clickOption = (label: string): void => {
		const button = [...form.querySelectorAll<HTMLButtonElement>("button")].find(
			candidate => candidate.textContent?.trim() === label,
		);
		button?.click();
	};
	clickOption("HTTP 注入");
	await sleep(120);
	clickOption("Header");
	await sleep(120);
	setNativeValue(form.querySelector<HTMLInputElement>('[data-secret-field="name"]'), "HTTP_API");
	setNativeValue(form.querySelector<HTMLInputElement>('[data-secret-field="value"]'), "sk-http-value-1234");
	setNativeValue(form.querySelector<HTMLInputElement>('[data-secret-field="http-header"]'), "X-API-Key");
	setNativeValue(
		form.querySelector<HTMLInputElement>('[data-secret-field="http-origins"]'),
		"https://api.example.com, https://admin.example.com",
	);
	await sleep(160);
}

export default {
	"w503-secret-card-http": {
		capture: ".gui-secret-card",
		async render(root) {
			await mount(
				<div style={{ padding: 24, background: "var(--color-background)" }}>
					<SecretCard
						request={{
							requestId: "w503-card",
							name: "HTTP_API",
							purpose: "调用接口",
							kind: "fill",
							delivery: "http",
							http: {
								scheme: "bearer",
								origins: ["https://api.example.com", "https://admin.example.com"],
							},
						}}
						onAnswer={async () => {}}
					/>
				</div>,
				root,
			);
			await sleep(120);
		},
		measure(body) {
			const note = body.querySelector(".gui-secret-private-note")?.textContent?.trim() ?? "";
			const card = body.querySelector<HTMLElement>(".gui-secret-card");
			return {
				title: body.querySelector(".gui-secret-title")?.textContent?.trim() ?? null,
				identity: body.querySelector(".gui-secret-identity")?.textContent?.trim() ?? null,
				note,
				inputs: body.querySelectorAll(".gui-secret-card input").length,
				primaryButtons: body.querySelectorAll(".gui-btn-primary").length,
				overflowPx: card ? card.scrollWidth - card.clientWidth : 0,
			};
		},
		expect: {
			title: "需要一个密钥",
			identity: "https://api.example.com、https://admin.example.com",
			note: "值只由这台电脑在请求 https://api.example.com、https://admin.example.com 时放进请求头（Bearer），Agent 看不到它。",
			inputs: 1,
			primaryButtons: 1,
			overflowPx: 0,
		},
	},
	"w503-vault-http-list": {
		capture: ".gui-settings-main",
		async render(root) {
			await renderVault(root);
		},
		measure(body) {
			return vaultMeasure(body);
		},
		expect: {
			rows: ["HTTP_API", "HTTP_HEADER", "GITHUB_TOKEN", "ACME_PORTAL"],
			httpRows: 2,
			filters: ["全部 · 4", "登录 · 1", "密钥 · 3", "卡片 · 0", "联系人 · 0"],
			httpApiMeta: "HTTP 注入（Bearer） · https://api.example.com、https://admin.example.com · 调用接口",
			httpHeaderMeta: "HTTP 注入（Header） · https://widgets.example.com:8443 · 自定义头",
			httpApiOrigins: "https://api.example.com,https://admin.example.com",
			horizontalOverflow: false,
			pageOverflow: false,
		},
	},
	"w503-vault-http-form": {
		capture: ".gui-settings-main",
		async render(root) {
			await renderHttpForm(root);
		},
		measure(body) {
			return vaultMeasure(body);
		},
		expect: {
			formExists: true,
			formFields: ["name", "value", "purpose", "http-header", "http-origins"],
			headerValue: "X-API-Key",
			originsValue: "https://api.example.com, https://admin.example.com",
			horizontalOverflow: false,
			pageOverflow: false,
		},
	},
	"w503-vault-http-locked": {
		capture: ".gui-settings-main",
		async render(root) {
			await renderVault(root, LOCKED);
		},
		measure(body) {
			return vaultMeasure(body);
		},
		expect: {
			rows: ["HTTP_API", "HTTP_HEADER", "GITHUB_TOKEN", "ACME_PORTAL"],
			httpRows: 2,
			addSecretDisabled: true,
			replaceDisabled: true,
		},
	},
} satisfies Record<string, GuiScenario>;
