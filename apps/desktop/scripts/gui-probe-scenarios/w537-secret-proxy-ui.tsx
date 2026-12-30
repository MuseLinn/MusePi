/**
 * W537 — local credential proxy UI probe.
 *
 * Real Vault page (proxy form empty / filled / validation errors / many rules,
 * proxy row, usage log), plus the collision approval card (three buttons,
 * countdown, long host/path/name, timed-out state). Real stylesheets, light +
 * dark, wide + narrow.
 */
import { t } from "@musepi/client-core";
import { ProxyApprovalCard } from "@musepi/client-core/src/components/ProxyApprovalCard";
import type { CSSProperties, ReactElement } from "react";
import SecretsSettingsPage from "../../src/plugins/ui-secrets/page";
import type { GuiScenario } from "../gui-probe-helpers";
import { countAll, mount, readElement, sleep } from "../gui-probe-helpers";

const NOW = Date.UTC(2026, 11, 19, 1, 2, 3);

const PROXY_ENTRY = {
	name: "GITHUB_TOKEN",
	purpose: "拉取私有仓库与提交发布状态",
	scope: "all",
	kind: "secret",
	delivery: "proxy",
	proxy: {
		scheme: "bearer",
		rules: [
			{ host: "api.github.com", pathPrefix: "/v1", methods: ["GET", "POST"] },
			{ host: "uploads.example.com", methods: ["PUT"] },
		],
	},
	createdAt: NOW - 86_400_000,
	updatedAt: NOW - 86_400_000,
};

const USES = [
	{
		ts: NOW,
		entryName: "GITHUB_TOKEN",
		host: "api.github.com",
		method: "GET",
		outcome: "injected",
		botName: "Hagen",
		sessionId: "abcdef1234567890",
		statusCode: 200,
		value: "ghp_VALUE_LEAK",
		query: "q=QUERY_LEAK",
		headers: { Authorization: "Bearer HEADER_LEAK" },
		body: "BODY_LEAK",
	},
	{
		ts: NOW - 60_000,
		entryName: "GITHUB_TOKEN",
		host: "api.github.com",
		method: "POST",
		outcome: "allowed_once",
		botName: "Hagen",
		sessionId: "abcdef1234567890",
	},
	{
		ts: NOW - 120_000,
		entryName: "GITHUB_TOKEN",
		host: "api.github.com",
		method: "POST",
		outcome: "rule_added",
		botName: "Hagen",
		sessionId: "abcdef1234567890",
	},
	{
		ts: NOW - 180_000,
		entryName: "DEPLOY_TOKEN",
		host: "deploy.very-long-subdomain.enterprise-routing.example.com",
		method: "PATCH",
		outcome: "denied",
		botName: "Hagen·统筹·一个很长很长的 Bot 名字",
		sessionId: "1234567890abcdef",
	},
	{
		ts: NOW - 240_000,
		entryName: "GITHUB_TOKEN",
		host: "gist.github.com",
		method: "DELETE",
		outcome: "timeout",
		actorKind: "user",
		sessionId: "sess-99",
	},
	{
		ts: NOW - 300_000,
		entryName: "GITHUB_TOKEN",
		host: "uploads.example.com",
		method: "GET",
		outcome: "no_rule_forward_fake",
		actorKind: "subagent",
	},
];

function makeRpc(options: { entries?: unknown[]; uses?: unknown[] } = {}) {
	const calls: Array<{ method: string; params: unknown }> = [];
	return {
		calls,
		request: async (method: string, params?: unknown) => {
			calls.push({ method, params: params ?? {} });
			if (method === "secret.status")
				return { mode: "encrypted", count: options.entries?.length ?? 0, protectedBy: "key-file", locked: false };
			if (method === "secret.list") return { entries: options.entries ?? [], count: options.entries?.length ?? 0 };
			if (method === "secret.mcpGrants") return { servers: [] };
			if (method === "bot.list") return [{ id: "bot-a", name: "鲸娘" }];
			if (method === "secret.providers") return { providers: [] };
			if (method === "secret.proxyUses") return options.uses ? { uses: options.uses } : { ok: true };
			if (method === "secret.set" || method === "secret.update") return { ok: true };
			return { ok: true };
		},
	};
}

function shell(rpc: unknown): ReactElement {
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
}

function setNativeValue(input: HTMLInputElement | null, value: string): void {
	if (!input) return;
	const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
	setter?.call(input, value);
	input.dispatchEvent(new Event("input", { bubbles: true }));
}

function clickExact(scope: ParentNode, label: string): void {
	const button = [...scope.querySelectorAll<HTMLButtonElement>("button")].find(
		candidate => candidate.textContent?.trim() === label,
	);
	button?.click();
}

function clickIncludes(scope: ParentNode, label: string): void {
	const button = [...scope.querySelectorAll<HTMLButtonElement>("button")].find(candidate =>
		(candidate.textContent ?? "").includes(label),
	);
	button?.click();
}

async function renderVault(
	root: HTMLElement,
	options: { entries?: unknown[]; uses?: unknown[] } = {},
): Promise<{
	rpc: ReturnType<typeof makeRpc>;
}> {
	localStorage.clear();
	const rpc = makeRpc(options);
	await mount(shell(rpc), root);
	await sleep(240);
	return { rpc };
}

async function openProxyForm(root: HTMLElement, rpcOptions: Parameters<typeof renderVault>[1] = {}) {
	const { rpc } = await renderVault(root, { entries: [], ...rpcOptions });
	root.querySelector<HTMLButtonElement>(".gui-secret-listhead-actions .gui-btn-primary")?.click();
	await sleep(150);
	const form = root.querySelector<HTMLFormElement>("form[data-secret-form]");
	if (!form) return { rpc, form: null, editor: null };
	clickExact(form, "本地代理");
	await sleep(170);
	const editor = form.querySelector<HTMLElement>("[data-secret-proxy-editor]");
	return { rpc, form, editor };
}

function formOverflow(form: HTMLFormElement | null, editor: HTMLElement | null): number {
	let max = 0;
	for (const node of [form, editor]) {
		if (!node) continue;
		max = Math.max(max, node.scrollWidth - node.clientWidth);
	}
	for (const rule of editor?.querySelectorAll<HTMLElement>("[data-secret-proxy-rule]") ?? []) {
		max = Math.max(max, rule.scrollWidth - rule.clientWidth);
	}
	return max;
}

async function renderApproval(
	root: HTMLElement,
	overrides: Record<string, unknown> = {},
	options: { expiresAt?: number; onAnswer?: (decision: string) => void; onTimeout?: () => void } = {},
): Promise<{ answers: string[]; timeouts: number[] }> {
	const answers: string[] = [];
	const timeouts: number[] = [];
	const request = {
		requestId: "req-w537-approval",
		botName: "Hagen",
		entryName: "GITHUB_TOKEN",
		entryPurpose: "拉取私有仓库与提交发布状态",
		method: "POST",
		host: "api.github.com",
		path: "/v1/items",
		proposedRule: { host: "api.github.com", pathPrefix: "/v1", methods: ["POST"] },
		existingRules: [{ host: "api.github.com", pathPrefix: "/v1", methods: ["GET"] }],
		timeoutMs: 120_000,
		...(options.expiresAt !== undefined ? { expiresAt: options.expiresAt } : {}),
		...overrides,
	};
	await mount(
		<div style={{ padding: 20, background: "var(--color-background)" }}>
			<ProxyApprovalCard
				request={request as never}
				onAnswer={decision => {
					answers.push(decision);
					options.onAnswer?.(decision);
				}}
				onTimeout={() => {
					timeouts.push(1);
					options.onTimeout?.();
				}}
			/>
		</div>,
		root,
	);
	await sleep(220);
	return { answers, timeouts };
}

function approvalMeasure(body: ParentNode) {
	const card = body.querySelector<HTMLElement>(".gui-proxy-card");
	const url = body.querySelector<HTMLElement>(".gui-proxy-url");
	const buttons = [...body.querySelectorAll<HTMLButtonElement>("[data-proxy-approval-action]")];
	const author = body.querySelector<HTMLElement>("[data-proxy-request]");
	let overflowPx = 0;
	for (const node of [card, url, author, body.querySelector<HTMLElement>("[data-proxy-proposed-rule]")]) {
		if (!node) continue;
		overflowPx = Math.max(overflowPx, node.scrollWidth - node.clientWidth);
	}
	const countdown = body.querySelector<HTMLElement>("[data-proxy-countdown]")?.dataset.proxyCountdown ?? "";
	return {
		elements: {
			card: readElement(card),
			request: readElement(author),
			actionsBox: readElement(body.querySelector(".gui-proxy-actions")),
		},
		cardPresent: card !== null,
		role: card?.getAttribute("role") ?? null,
		title: body.querySelector(".gui-secret-title")?.textContent?.trim() ?? null,
		entry: body.querySelector(".gui-proxy-entry")?.textContent?.trim() ?? null,
		purpose: body.querySelector(".gui-proxy-purpose")?.textContent?.trim() ?? null,
		method: body.querySelector(".gui-proxy-method")?.textContent?.trim() ?? null,
		url: url?.textContent?.trim() ?? null,
		proposedHost: body.querySelector("[data-proxy-proposed-host]")?.textContent?.trim() ?? null,
		proposedPath: body.querySelector("[data-proxy-proposed-path]")?.textContent?.trim() ?? null,
		proposedMethods: body.querySelector("[data-proxy-proposed-methods]")?.textContent?.trim() ?? null,
		existing: body.querySelector("[data-proxy-existing-rules]")?.textContent?.trim() ?? null,
		actions: buttons.map(button => button.dataset.proxyApprovalAction ?? ""),
		actionsText: buttons.map(button => button.textContent?.trim() ?? ""),
		actionsDisabled: buttons.length > 0 && buttons.every(button => button.disabled),
		primaryButtons: countAll(body, ".gui-proxy-card .gui-btn-primary"),
		countdown,
		countdownRunning: /^\d+:\d+$/.test(countdown),
		countdownText: body.querySelector("[data-proxy-countdown]")?.textContent?.trim() ?? null,
		expired: body.querySelector("[data-proxy-approval-card]")?.getAttribute("data-proxy-approval-expired") ?? null,
		timeoutText: body.querySelector("[data-proxy-timeout]")?.textContent?.trim() ?? null,
		overflowPx,
	};
}

const LONG_BOT = "Hagen·统筹·一个很长很长的 Bot 名字用来检查标题折行";
const LONG_HOST = "api.very-long-subdomain.enterprise-routing.example.com";
const LONG_PATH = `/v1/organizations/${"segment-".repeat(12)}items`;
const LONG_ENTRY = "VERY_LONG_CREDENTIAL_NAME_FOR_PRIVATE_REPO_READ_AND_WRITE_ACCESS";

export default {
	"w537-proxy-form-empty": {
		capture: ".gui-secret-form",
		async render(root) {
			await openProxyForm(root);
		},
		measure(body) {
			const form = body.querySelector<HTMLFormElement>("form[data-secret-form]");
			const editor = body.querySelector<HTMLElement>("[data-secret-proxy-editor]");
			const note = body.querySelector("[data-secret-proxy-note]")?.textContent ?? "";
			return {
				elements: {
					form: readElement(form),
					editor: readElement(editor),
					note: readElement(body.querySelector("[data-secret-proxy-note]")),
					actions: readElement(body.querySelector(".gui-secret-form-actions")),
				},
				editorPresent: editor !== null,
				deliveryOptions: [...(body.querySelectorAll(".gui-secret-form .gui-seg-item") ?? [])].map(
					node => node.textContent?.trim() ?? "",
				),
				rules: countAll(body, "[data-secret-proxy-rule]"),
				methodChecked: [...body.querySelectorAll<HTMLElement>("[data-secret-proxy-method]")]
					.filter(node => node.getAttribute("aria-checked") === "true")
					.map(node => node.dataset.secretProxyMethod ?? ""),
				noteHasProxy: note.includes("HTTPS_PROXY"),
				noteHasLimits: note.includes("mTLS") && note.includes("不改系统信任库"),
				noteHasFallback: note.includes("回落到 env"),
				overflowPx: formOverflow(form, editor),
				debugOverflow: (() => {
					const parts = [form, editor, body.querySelector("[data-secret-proxy-rule]")].map(node =>
						node ? node.scrollWidth - node.clientWidth : -1,
					);
					const offenders = [...(form?.querySelectorAll<HTMLElement>("*") ?? [])]
						.filter(node => node.scrollWidth > node.clientWidth + 1)
						.map(node => `${node.tagName}.${node.className}:${node.scrollWidth - node.clientWidth}`);
					const button = body.querySelector<HTMLElement>(".gui-secret-proxy-rule-remove");
					const row = body.querySelector<HTMLElement>(".gui-secret-proxy-rule-row");
					const info =
						button && row
							? {
									button: {
										css: getComputedStyle(button).cssText,
										width: getComputedStyle(button).width,
										minWidth: getComputedStyle(button).minWidth,
										padding: getComputedStyle(button).padding,
										boxSizing: getComputedStyle(button).boxSizing,
										client: button.clientWidth,
										scroll: button.scrollWidth,
										rect: button.getBoundingClientRect().width,
									},
									row: {
										dispatch: getComputedStyle(row).display,
										cols: getComputedStyle(row).gridTemplateColumns,
										client: row.clientWidth,
										scroll: row.scrollWidth,
										rect: row.getBoundingClientRect().width,
									},
								}
							: null;
					return { parts, offenders, info };
				})(),
			};
		},
		expect: {
			editorPresent: true,
			rules: 1,
			methodChecked: ["GET"],
			noteHasProxy: true,
			noteHasLimits: true,
			noteHasFallback: true,
			overflowPx: 0,
		},
	},
	"w537-proxy-form-filled": {
		capture: ".gui-secret-form",
		async render(root) {
			const { form, editor } = await openProxyForm(root);
			if (!form || !editor) return;
			setNativeValue(form.querySelector<HTMLInputElement>('[data-secret-field="name"]'), "GITHUB_TOKEN");
			setNativeValue(form.querySelector<HTMLInputElement>('[data-secret-field="value"]'), "ghp_probe_value_1234");
			setNativeValue(
				editor.querySelector<HTMLInputElement>('[data-secret-field="add-proxy-rule-0-host"]'),
				"api.github.com",
			);
			setNativeValue(editor.querySelector<HTMLInputElement>('[data-secret-field="add-proxy-rule-0-path"]'), "/v1");
			await sleep(100);
			clickExact(editor, "Header");
			await sleep(150);
			const header = root.querySelector<HTMLInputElement>('[data-secret-field="add-proxy-header"]');
			setNativeValue(header, "X-API-Key");
			await sleep(100);
			const updatedEditor = root.querySelector<HTMLElement>("[data-secret-proxy-editor]");
			updatedEditor?.querySelector<HTMLButtonElement>('[data-secret-proxy-method="POST"]')?.click();
			await sleep(120);
			root.querySelector<HTMLButtonElement>("[data-secret-proxy-add-rule]")?.click();
			await sleep(150);
			setNativeValue(
				root.querySelector<HTMLInputElement>('[data-secret-proxy-rule="1"] [data-secret-field$="-host"]'),
				"uploads.example.com",
			);
			await sleep(160);
		},
		measure(body) {
			const form = body.querySelector<HTMLFormElement>("form[data-secret-form]");
			const editor = body.querySelector<HTMLElement>("[data-secret-proxy-editor]");
			return {
				elements: {
					form: readElement(form),
					target: readElement(body.querySelector("[data-secret-proxy-rule='0']")),
					secondRule: readElement(body.querySelector("[data-secret-proxy-rule='1']")),
				},
				headerValue: body.querySelector<HTMLInputElement>('[data-secret-field="add-proxy-header"]')?.value ?? null,
				headerVisible: body.querySelector('[data-secret-field="add-proxy-header"]') !== null,
				rules: countAll(body, "[data-secret-proxy-rule]"),
				rule0Host:
					body.querySelector<HTMLInputElement>('[data-secret-field="add-proxy-rule-0-host"]')?.value ?? null,
				rule0Path:
					body.querySelector<HTMLInputElement>('[data-secret-field="add-proxy-rule-0-path"]')?.value ?? null,
				rule1Host:
					body.querySelector<HTMLInputElement>('[data-secret-field="add-proxy-rule-1-host"]')?.value ?? null,
				selectedMethods: [...(body.querySelectorAll<HTMLElement>("[data-secret-proxy-method]") ?? [])]
					.filter(node => node.getAttribute("aria-checked") === "true")
					.map(node => `${node.dataset.secretProxyMethodRule}:${node.dataset.secretProxyMethod}`),
				overflowPx: formOverflow(form, editor),
			};
		},
		expect: {
			headerVisible: true,
			headerValue: "X-API-Key",
			rules: 2,
			rule0Host: "api.github.com",
			rule0Path: "/v1",
			rule1Host: "uploads.example.com",
			selectedMethods: ["0:GET", "0:POST", "1:GET"],
			overflowPx: 0,
		},
	},
	"w537-proxy-form-errors": {
		capture: ".gui-secret-form",
		async render(root) {
			const { form, editor } = await openProxyForm(root);
			if (!form || !editor) return;
			setNativeValue(form.querySelector<HTMLInputElement>('[data-secret-field="name"]'), "API_TOKEN");
			setNativeValue(form.querySelector<HTMLInputElement>('[data-secret-field="value"]'), "api_probe_value_1234");
			setNativeValue(
				editor.querySelector<HTMLInputElement>('[data-secret-field="add-proxy-rule-0-host"]'),
				"https://api.github.com",
			);
			setNativeValue(editor.querySelector<HTMLInputElement>('[data-secret-field="add-proxy-rule-0-path"]'), "v1");
			await sleep(100);
			editor.querySelector<HTMLButtonElement>('[data-secret-proxy-method="GET"]')?.click();
			await sleep(100);
			clickExact(editor, "Header");
			await sleep(150);
			form.requestSubmit();
			await sleep(200);
		},
		measure(body) {
			const form = body.querySelector<HTMLFormElement>("form[data-secret-form]");
			const editor = body.querySelector<HTMLElement>("[data-secret-proxy-editor]");
			const ruleError = body.querySelector("[data-secret-proxy-rule-error='0']")?.textContent ?? "";
			return {
				elements: {
					ruleErrorEl: readElement(body.querySelector("[data-secret-proxy-rule-error='0']")),
					headerErrorEl: readElement(body.querySelector("[data-secret-proxy-error='header']")),
					formErrorEl: readElement(body.querySelector(".gui-secret-form-error")),
				},
				ruleErrorHasHost: ruleError.includes("精确的公共域名"),
				ruleErrorHasPath: ruleError.includes("路径前缀要以 / 开头"),
				ruleErrorHasMethods: ruleError.includes("至少选择一种方法"),
				headerError: body.querySelector("[data-secret-proxy-error='header']")?.textContent?.trim() ?? null,
				formErrorPresent: body.querySelector(".gui-secret-form-error") !== null,
				formStillOpen: form !== null,
				overflowPx: formOverflow(form, editor),
			};
		},
		expect: {
			ruleErrorHasHost: true,
			ruleErrorHasPath: true,
			ruleErrorHasMethods: true,
			headerError: "请填写 Header 名。",
			formErrorPresent: true,
			formStillOpen: true,
			overflowPx: 0,
		},
	},
	"w537-proxy-form-many": {
		capture: ".gui-secret-form",
		async render(root) {
			const { form, editor } = await openProxyForm(root);
			if (!form || !editor) return;
			setNativeValue(form.querySelector<HTMLInputElement>('[data-secret-field="name"]'), "MULTI_API");
			setNativeValue(form.querySelector<HTMLInputElement>('[data-secret-field="value"]'), "multi_probe_value_1234");
			for (let index = 1; index < 5; index++) {
				root.querySelector<HTMLButtonElement>("[data-secret-proxy-add-rule]")?.click();
				await sleep(110);
			}
			for (let index = 0; index < 5; index++) {
				setNativeValue(
					root.querySelector<HTMLInputElement>(`[data-secret-field="add-proxy-rule-${index}-host"]`),
					`api${index + 1}.example.com`,
				);
				setNativeValue(
					root.querySelector<HTMLInputElement>(`[data-secret-field="add-proxy-rule-${index}-path"]`),
					`/v${index + 1}`,
				);
				await sleep(35);
			}
			await sleep(160);
		},
		measure(body) {
			const form = body.querySelector<HTMLFormElement>("form[data-secret-form]");
			const editor = body.querySelector<HTMLElement>("[data-secret-proxy-editor]");
			return {
				elements: {
					form: readElement(form),
					lastRule: readElement(body.querySelector("[data-secret-proxy-rule='4']")),
				},
				rules: countAll(body, "[data-secret-proxy-rule]"),
				countText:
					body.querySelector(".gui-secret-proxy-rules-meta .gui-settings-field-hint")?.textContent?.trim() ?? null,
				addDisabled: body.querySelector<HTMLButtonElement>("[data-secret-proxy-add-rule]")?.disabled ?? null,
				lastHost:
					body.querySelector<HTMLInputElement>('[data-secret-field="add-proxy-rule-4-host"]')?.value ?? null,
				lastPath:
					body.querySelector<HTMLInputElement>('[data-secret-field="add-proxy-rule-4-path"]')?.value ?? null,
				overflowPx: formOverflow(form, editor),
			};
		},
		expect: {
			rules: 5,
			countText: "5 / 20 条",
			addDisabled: false,
			lastHost: "api5.example.com",
			lastPath: "/v5",
			overflowPx: 0,
		},
	},
	"w537-vault-proxy-row": {
		capture: ".gui-secret-list",
		async render(root) {
			await renderVault(root, {
				entries: [
					PROXY_ENTRY,
					{
						name: "OPENAI_API_KEY",
						purpose: "调用模型",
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
						login: {
							site: "example.com",
							hosts: [],
							exactHost: false,
							username: "me@example.com",
							hasTotp: false,
						},
						delivery: "env",
						createdAt: NOW - 86_400_000,
						updatedAt: NOW - 86_400_000,
					},
				],
			});
		},
		measure(body) {
			const list = body.querySelector<HTMLElement>(".gui-secret-list");
			const row = body.querySelector<HTMLElement>('[data-secret-name="GITHUB_TOKEN"]');
			const rules = row ? row.querySelector<HTMLElement>("[data-secret-proxy-rules-line]") : null;
			return {
				elements: {
					list: readElement(list),
					row: readElement(row),
					meta: readElement(row?.querySelector(".gui-secret-row-meta-line") ?? null),
					rules: readElement(rules),
				},
				rows: countAll(body, ".gui-secret-row"),
				delivery: row?.dataset.secretDelivery ?? null,
				proxyFlag: row?.dataset.secretProxy ?? null,
				rulesData: row?.dataset.secretProxyRules ?? null,
				meta: row?.querySelector(".gui-secret-row-meta-line")?.textContent?.trim() ?? null,
				rulesLine: rules?.textContent?.trim() ?? null,
				rulesClipped: rules ? rules.scrollWidth > rules.clientWidth + 1 : true,
				overflowPx: list ? Math.max(0, list.scrollWidth - list.clientWidth) : 0,
			};
		},
		expect: {
			rows: 3,
			delivery: "proxy",
			proxyFlag: "true",
			rulesData: "api.github.com /v1/* · GET,POST +1",
			rulesLine: "规则：api.github.com /v1/* · GET,POST +1",
			rulesClipped: false,
			overflowPx: 0,
		},
	},
	"w537-proxy-uses": {
		capture: ".gui-secret-proxy-uses",
		async render(root) {
			await renderVault(root, { entries: [], uses: USES });
		},
		measure(body) {
			const panel = body.querySelector<HTMLElement>("[data-secret-proxy-uses]");
			const text = panel?.textContent ?? "";
			const rows = [...body.querySelectorAll<HTMLElement>(".gui-secret-proxy-use")];
			return {
				elements: {
					panel: readElement(panel),
					head: readElement(body.querySelector(".gui-secret-proxy-uses-head")),
					firstRow: readElement(rows[0] ?? null),
					longRow: readElement(rows[3] ?? null),
					lastRow: readElement(rows[4] ?? null),
				},
				panelPresent: panel !== null,
				rows: rows.length,
				outcomes: rows.map(row => row.dataset.proxyUseOutcome ?? ""),
				hasLongHost: text.includes("deploy.very-long-subdomain.enterprise-routing.example.com"),
				hasLongBot: text.includes("Hagen·统筹·一个很长很长的 Bot 名字"),
				hasInjected: text.includes("已注入"),
				hasDenied: text.includes("已拒绝"),
				hasTimeout: text.includes("超时拒绝"),
				leak: ["ghp_VALUE_LEAK", "QUERY_LEAK", "HEADER_LEAK", "BODY_LEAK"].some(marker => text.includes(marker)),
				overflowPx: panel ? Math.max(0, panel.scrollWidth - panel.clientWidth) : 0,
			};
		},
		expect: {
			panelPresent: true,
			rows: 6,
			outcomes: ["injected", "allowed_once", "rule_added", "denied", "timeout", "no_rule_forward_fake"],
			hasLongHost: true,
			hasLongBot: true,
			hasInjected: true,
			hasDenied: true,
			hasTimeout: true,
			leak: false,
			overflowPx: 0,
		},
	},
	"w537-proxy-approval": {
		capture: ".gui-proxy-card",
		async render(root) {
			await renderApproval(root);
		},
		measure(body) {
			return approvalMeasure(body);
		},
		expect: {
			cardPresent: true,
			role: "alert",
			title: "允许 Hagen 使用 GITHUB_TOKEN 访问 api.github.com 吗？",
			entry: "GITHUB_TOKEN",
			purpose: "拉取私有仓库与提交发布状态",
			method: "POST",
			url: "https://api.github.com/v1/items",
			proposedHost: "api.github.com",
			proposedPath: "/v1",
			proposedMethods: "POST",
			actions: ["once", "add", "deny"],
			actionsText: ["仅本次", "加入白名单", "拒绝"],
			primaryButtons: 1,
			countdownRunning: true,
			expired: null,
			timeoutText: null,
			overflowPx: 0,
		},
	},
	"w537-proxy-approval-long": {
		capture: ".gui-proxy-card",
		async render(root) {
			await renderApproval(root, {
				botName: LONG_BOT,
				entryName: LONG_ENTRY,
				entryPurpose: "一个很长很长的用途说明，用来检查卡片里正文换行之后是否仍然完整且不横向溢出。",
				method: "PATCH",
				host: LONG_HOST,
				path: LONG_PATH,
				proposedRule: { host: LONG_HOST, pathPrefix: "/v1/organizations", methods: ["PATCH"] },
				existingRules: [
					{ host: LONG_HOST, pathPrefix: "/v1/organizations", methods: ["GET"] },
					{ host: LONG_HOST, pathPrefix: "/v1/repositories", methods: ["POST"] },
					{ host: LONG_HOST, pathPrefix: "/v1/issues", methods: ["PATCH"] },
					{ host: LONG_HOST, pathPrefix: "/v1/pulls", methods: ["GET"] },
				],
			});
		},
		measure(body) {
			return approvalMeasure(body);
		},
		expect: {
			cardPresent: true,
			role: "alert",
			entry: LONG_ENTRY,
			method: "PATCH",
			url: `https://${LONG_HOST}${LONG_PATH}`,
			proposedHost: LONG_HOST,
			proposedPath: "/v1/organizations",
			proposedMethods: "PATCH",
			actions: ["once", "add", "deny"],
			primaryButtons: 1,
			countdownRunning: true,
			expired: null,
			overflowPx: 0,
		},
	},
	"w537-proxy-approval-expired": {
		capture: ".gui-proxy-card",
		async render(root) {
			await renderApproval(root, { expiresAt: Date.now() - 1000 });
		},
		measure(body) {
			return approvalMeasure(body);
		},
		expect: {
			cardPresent: true,
			role: "alert",
			actions: [],
			actionsText: [],
			primaryButtons: 0,
			countdownRunning: false,
			countdownText: "已超时",
			expired: "true",
			timeoutText: "已超时 · 不会注入真实凭证",
			overflowPx: 0,
		},
	},
} satisfies Record<string, GuiScenario>;
