import "./happy-dom-shim";
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { setLocale } from "@musepi/client-core";
import { PromptProvider } from "@musepi/client-core/src/lib/prompt-dialog";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { RpcClient } from "../src/lib/rpc";
import SecretsSettingsPage from "../src/plugins/ui-secrets/page";
import { setFieldValue } from "./input-driver";

setLocale("zh-CN");
afterAll(() => setLocale("en-US"));

class FakeRpc {
	requests: { method: string; params: unknown }[] = [];
	responses = new Map<string, unknown>();
	handlers = new Map<string, (params: unknown) => unknown>();
	failures = new Map<string, Error>();

	request<T>(method: string, params?: unknown): Promise<T> {
		this.requests.push({ method, params: params ?? {} });
		const failure = this.failures.get(method);
		if (failure) return Promise.reject(failure);
		const handler = this.handlers.get(method);
		if (handler) return Promise.resolve(handler(params ?? {}) as T);
		return Promise.resolve(this.responses.get(method) as T);
	}

	calls(method: string): unknown[] {
		return this.requests.filter(request => request.method === method).map(request => request.params);
	}
}

let root: Root | null = null;
let host: HTMLDivElement | null = null;
afterEach(async () => {
	if (root) await act(async () => root?.unmount());
	root = null;
	host?.remove();
	host = null;
	document.body.innerHTML = "";
});

async function flush(): Promise<void> {
	await act(async () => {
		await new Promise(resolve => setTimeout(resolve, 0));
	});
}

async function settle(): Promise<void> {
	await act(async () => {
		await Bun.sleep(30);
	});
}

async function waitFor(check: () => boolean, label: string): Promise<void> {
	for (let attempt = 0; attempt < 100; attempt++) {
		if (check()) {
			await settle();
			return;
		}
		await act(async () => {
			await Bun.sleep(10);
		});
	}
	throw new Error(`timed out waiting for ${label}`);
}

async function mount(fake: FakeRpc): Promise<HTMLDivElement> {
	const element = document.createElement("div");
	document.body.appendChild(element);
	root = createRoot(element);
	await act(async () => {
		root?.render(
			createElement(PromptProvider, null, createElement(SecretsSettingsPage, { rpc: fake as unknown as RpcClient })),
		);
	});
	await flush();
	host = element;
	return element;
}

function setInput(input: HTMLInputElement, value: string): void {
	setFieldValue(input, value);
}

const providerSecret = {
	name: "OP_DEPLOY_API",
	purpose: "Deploy API",
	scope: "all",
	kind: "secret",
	bots: "all",
	delivery: "env",
	createdAt: 0,
	updatedAt: 5000,
	readOnly: true,
	readable: true,
	source: { provider: "onepassword", label: "1Password", vault: "Work" },
};
const providerLogin = {
	name: "OP_PORTAL",
	purpose: "Portal",
	scope: "all",
	kind: "login",
	bots: ["bot-b"],
	delivery: "env",
	createdAt: 0,
	updatedAt: 5000,
	readOnly: true,
	readable: true,
	source: { provider: "onepassword", label: "1Password", vault: "Work" },
	login: {
		site: "example.com",
		hosts: ["portal.example.com"],
		exactHost: false,
		username: "alice",
		hasTotp: true,
		alsoOn: [],
		extraFields: [],
	},
};
const localSecret = {
	name: "GITHUB_TOKEN",
	purpose: "私有仓库",
	scope: "all",
	kind: "secret",
	bots: "all",
	delivery: "env",
	createdAt: 1,
	updatedAt: 1,
};

function providerStatuses(overrides: Record<string, unknown>[] = []): { providers: unknown[] } {
	const base = [
		{ kind: "onepassword", label: "1Password", state: "disconnected", connected: false },
		{ kind: "bitwarden", label: "Bitwarden", state: "disconnected", connected: false },
		{ kind: "bitwarden-secrets", label: "Bitwarden Secrets Manager", state: "disconnected", connected: false },
	];
	return { providers: base.map(entry => ({ ...entry, ...(overrides.find(item => item.kind === entry.kind) ?? {}) })) };
}

function setCommon(
	fake: FakeRpc,
	options: { locked?: boolean; providers?: Record<string, unknown>[]; entries?: unknown[] } = {},
) {
	fake.responses.set("secret.status", {
		mode: "encrypted",
		count: options.entries?.length ?? 0,
		protectedBy: "key-file",
		locked: options.locked === true,
		connectors: { protectedBy: "key-file", locked: false },
	});
	fake.responses.set("secret.list", { entries: options.entries ?? [], count: options.entries?.length ?? 0 });
	fake.responses.set("secret.mcpGrants", { servers: [] });
	fake.responses.set("bot.list", [
		{ id: "bot-a", name: "鲸娘" },
		{ id: "bot-b", name: "画师" },
	]);
	fake.responses.set("secret.providers", providerStatuses(options.providers));
}

describe("Vault external credential providers", () => {
	test("renders the three provider cards, read-only source rows with filters/search, and available states", async () => {
		const fake = new FakeRpc();
		setCommon(fake, {
			entries: [localSecret, providerSecret, providerLogin],
			providers: [
				{
					kind: "onepassword",
					state: "ready",
					connected: true,
					itemCount: 2,
					lastSyncAt: 5000,
					accountHint: "acct",
				},
				{
					kind: "bitwarden-secrets",
					state: "locked",
					connected: true,
					error: "Bitwarden Secrets Manager requires attention.",
				},
			],
		});
		const scope = await mount(fake);
		const cards = [...scope.querySelectorAll<HTMLElement>("[data-secret-provider]")];
		expect(cards.map(card => card.dataset.secretProvider)).toEqual(["onepassword", "bitwarden", "bitwarden-secrets"]);
		expect(cards[0]?.dataset.secretProviderState).toBe("ready");
		expect(cards[0]?.textContent).toContain("已连接 · 2 项");
		expect(cards[0]?.textContent).toContain("acct");
		expect(cards[1]?.dataset.secretProviderState).toBe("disconnected");
		expect(cards[1]?.textContent).toContain("未连接");
		expect(cards[2]?.dataset.secretProviderState).toBe("locked");
		expect(cards[2]?.textContent).toContain("已锁定");
		expect(cards[2]?.textContent).toContain("Bitwarden Secrets Manager requires attention.");
		expect(fake.calls("secret.providers")).toHaveLength(1);
		// Connected card offers refresh + disconnect; disconnected offers connect.
		expect(Boolean(cards[0]?.querySelector('[data-secret-provider-action="refresh"]'))).toBe(true);
		expect(Boolean(cards[0]?.querySelector('[data-secret-provider-action="disconnect"]'))).toBe(true);
		expect(Boolean(cards[1]?.querySelector('[data-secret-provider-action="connect"]'))).toBe(true);

		// Provider rows show source + read-only tags and no replace/delete/MCP actions.
		const secretRow = scope.querySelector<HTMLElement>('[data-secret-name="OP_DEPLOY_API"]')!;
		expect(secretRow.dataset.secretSource).toBe("onepassword");
		expect(secretRow.dataset.secretReadonly).toBe("true");
		expect(secretRow.querySelector("[data-secret-source-tag]")?.textContent).toContain("1Password");
		expect(secretRow.querySelector("[data-secret-readonly-tag]")?.textContent).toContain("只读");
		expect(secretRow.textContent).toContain("Deploy API");
		expect(secretRow.querySelector('[data-secret-action="replace"]') === null).toBe(true);
		expect(secretRow.querySelector('[data-secret-action="delete"]') === null).toBe(true);
		expect(secretRow.querySelector('[data-secret-action="mcp"]') === null).toBe(true);
		expect(Boolean(secretRow.querySelector('[data-secret-action="edit"]'))).toBe(true);
		const loginRow = scope.querySelector<HTMLElement>('[data-secret-name="OP_PORTAL"]')!;
		expect(Boolean(loginRow.querySelector("[data-secret-2fa]"))).toBe(true);
		expect(loginRow.dataset.secretBots).toBe("bot-b");

		// Filters count provider entries together with local ones; search matches source/vault/title.
		expect(scope.textContent).toContain("全部 · 3");
		expect(scope.textContent).toContain("登录 · 1");
		const search =
			scope.querySelector<HTMLInputElement>("input[aria-label='搜索']") ??
			scope.querySelector<HTMLInputElement>("input");
		if (search) {
			setInput(search, "work");
			await settle();
			expect(Boolean(scope.querySelector('[data-secret-name="OP_DEPLOY_API"]'))).toBe(true);
			expect(scope.querySelector('[data-secret-name="GITHUB_TOKEN"]') === null).toBe(true);
		}
	});

	test("connects a provider with a masked form, clears secrets on failure, and keeps retry possible", async () => {
		const fake = new FakeRpc();
		setCommon(fake);
		const scope = await mount(fake);
		await act(async () =>
			scope
				.querySelector<HTMLButtonElement>(
					'[data-secret-provider="onepassword"] [data-secret-provider-action="connect"]',
				)
				?.click(),
		);
		const form = scope.querySelector<HTMLFormElement>('form[data-secret-provider-form="onepassword"]')!;
		expect(form === null).toBe(false);
		const token = form.querySelector<HTMLInputElement>('[data-secret-provider-field="token"]')!;
		expect(token.type).toBe("password");
		setInput(token, "ops_super_secret_token");
		fake.failures.set("secret.provider.connect", new Error("1Password did not accept the service account token."));
		await act(async () => form.requestSubmit());
		await waitFor(() => scope.querySelector('[role="alert"]') !== null, "connect error alert");
		expect(scope.querySelector('[role="alert"]')?.textContent).toContain("无法连接 1Password");
		expect(fake.calls("secret.provider.connect")).toEqual([{ kind: "onepassword", token: "ops_super_secret_token" }]);
		// Failed attempt clears typed secrets and keeps the form open for a retry.
		expect(token.value).toBe("");
		expect(scope.querySelector('form[data-secret-provider-form="onepassword"]') === null).toBe(false);
		expect(scope.innerHTML).not.toContain("ops_super_secret_token");

		fake.failures.delete("secret.provider.connect");
		fake.responses.set("secret.provider.connect", {
			provider: {
				kind: "onepassword",
				label: "1Password",
				state: "ready",
				connected: true,
				itemCount: 2,
				accountHint: "acct",
			},
		});
		fake.responses.set(
			"secret.providers",
			providerStatuses([{ kind: "onepassword", state: "ready", connected: true, itemCount: 2 }]),
		);
		setInput(token, "ops_second_token");
		await act(async () => form.requestSubmit());
		await waitFor(() => scope.querySelector("[data-secret-provider-form]") === null, "connect form closed");
		expect(fake.calls("secret.provider.connect")).toEqual([
			{ kind: "onepassword", token: "ops_super_secret_token" },
			{ kind: "onepassword", token: "ops_second_token" },
		]);
		expect(scope.innerHTML).not.toContain("ops_second_token");
		await settle();
		expect(scope.querySelector('[data-secret-provider="onepassword"]')?.textContent).toContain("已连接 · 2 项");
	});

	test("shows the right masked fields for Bitwarden and Bitwarden Secrets Manager", async () => {
		const fake = new FakeRpc();
		setCommon(fake);
		const scope = await mount(fake);
		await act(async () =>
			scope
				.querySelector<HTMLButtonElement>(
					'[data-secret-provider="bitwarden"] [data-secret-provider-action="connect"]',
				)
				?.click(),
		);
		const bw = scope.querySelector<HTMLFormElement>('form[data-secret-provider-form="bitwarden"]')!;
		expect(bw.querySelector<HTMLInputElement>('[data-secret-provider-field="server"]')?.type).toBe("text");
		expect(bw.querySelector<HTMLInputElement>('[data-secret-provider-field="clientSecret"]')?.type).toBe("password");
		expect(bw.querySelector<HTMLInputElement>('[data-secret-provider-field="masterPassword"]')?.type).toBe(
			"password",
		);
		// Required field validation keeps the RPC unmade and shows a role=alert.
		await act(async () => bw.requestSubmit());
		await waitFor(() => scope.querySelector('[role="alert"]') !== null, "required alert");
		expect(fake.calls("secret.provider.connect")).toEqual([]);
		// Switch to BWS: cancel then connect.
		await act(async () => bw.querySelector<HTMLButtonElement>(".gui-secret-form-actions button")?.click());
		await act(async () =>
			scope
				.querySelector<HTMLButtonElement>(
					'[data-secret-provider="bitwarden-secrets"] [data-secret-provider-action="connect"]',
				)
				?.click(),
		);
		const bws = scope.querySelector<HTMLFormElement>('form[data-secret-provider-form="bitwarden-secrets"]')!;
		expect(bws.querySelector<HTMLInputElement>('[data-secret-provider-field="server"]') === null).toBe(false);
		expect(bws.querySelector<HTMLInputElement>('[data-secret-provider-field="accessToken"]')?.type).toBe("password");
	});

	test("disables provider actions and gates when the vault or provider is locked; disconnects with confirmation", async () => {
		const fake = new FakeRpc();
		setCommon(fake, {
			locked: true,
			entries: [providerSecret],
			providers: [{ kind: "onepassword", state: "ready", connected: true, itemCount: 1 }],
		});
		const scope = await mount(fake);
		expect(scope.querySelector<HTMLButtonElement>('[data-secret-provider-action="refresh"]')?.disabled).toBe(true);
		expect(scope.querySelector<HTMLButtonElement>('[data-secret-provider-action="disconnect"]')?.disabled).toBe(true);
		expect(
			scope.querySelector<HTMLButtonElement>(
				'[data-secret-provider="bitwarden"] [data-secret-provider-action="connect"]',
			)?.disabled,
		).toBe(true);
		// Locked vault also disables the provider row edit action.
		expect(
			scope.querySelector<HTMLButtonElement>('[data-secret-name="OP_DEPLOY_API"] [data-secret-action="edit"]')
				?.disabled,
		).toBe(true);

		const unlocked = new FakeRpc();
		setCommon(unlocked, {
			entries: [providerSecret],
			providers: [{ kind: "onepassword", state: "ready", connected: true, itemCount: 1 }],
		});
		unlocked.responses.set("secret.provider.disconnect", {
			provider: { kind: "onepassword", label: "1Password", state: "disconnected", connected: false },
		});
		if (root) await act(async () => root?.unmount());
		root = null;
		host?.remove();
		host = null;
		document.body.innerHTML = "";
		const scope2 = await mount(unlocked);
		unlocked.handlers.set("secret.providers", () => providerStatuses());
		unlocked.handlers.set("secret.list", () => ({ entries: [], count: 0 }));
		await act(async () =>
			scope2.querySelector<HTMLButtonElement>('[data-secret-provider-action="disconnect"]')?.click(),
		);
		await waitFor(() => document.querySelector(".gui-dialog--confirm") !== null, "disconnect confirm");
		const confirmButton = document.querySelector<HTMLButtonElement>(".gui-dialog--confirm .gui-btn-primary");
		await act(async () => confirmButton?.click());
		await waitFor(() => unlocked.calls("secret.provider.disconnect").length === 1, "disconnect rpc");
		await waitFor(() => scope2.querySelector('[data-secret-name="OP_DEPLOY_API"]') === null, "provider rows gone");
		expect(unlocked.calls("secret.provider.disconnect")).toEqual([{ kind: "onepassword" }]);
	});

	test("edits a provider row's bot grant through secret.provider.setBots with bots-only UI", async () => {
		const fake = new FakeRpc();
		setCommon(fake, {
			entries: [providerLogin],
			providers: [{ kind: "onepassword", state: "ready", connected: true, itemCount: 2 }],
		});
		const updated = { ...providerLogin, bots: ["bot-a"] };
		fake.responses.set("secret.provider.setBots", { entry: updated });
		const scope = await mount(fake);
		const row = scope.querySelector<HTMLElement>('[data-secret-name="OP_PORTAL"]')!;
		await act(async () => row.querySelector<HTMLButtonElement>('[data-secret-action="edit"]')?.click());
		const panel = scope.querySelector<HTMLFormElement>('form[data-secret-edit-form="OP_PORTAL"]')!;
		expect(panel.dataset.secretEditProvider).toBe("true");
		// Provider logins are read-only: no login metadata fields in the edit panel.
		expect(panel.querySelector('[data-secret-field="edit-site"]') === null).toBe(true);
		expect(panel.querySelector("[data-secret-bots-block]") === null).toBe(false);
		const botA = panel.querySelector<HTMLButtonElement>('[data-secret-bot="bot-a"]')!;
		const botB = panel.querySelector<HTMLButtonElement>('[data-secret-bot="bot-b"]')!;
		expect(botA.getAttribute("aria-checked")).toBe("false");
		expect(botB.getAttribute("aria-checked")).toBe("true");
		await act(async () => botB.click());
		await act(async () => botA.click());
		await act(async () => panel.requestSubmit());
		await waitFor(() => fake.calls("secret.provider.setBots").length === 1, "setBots rpc");
		expect(fake.calls("secret.provider.setBots")).toEqual([{ name: "OP_PORTAL", bots: ["bot-a"] }]);
		await waitFor(() => scope.querySelector("[data-secret-edit-form]") === null, "edit panel closed");
		const updatedRow = scope.querySelector<HTMLElement>('[data-secret-name="OP_PORTAL"]')!;
		expect(updatedRow.dataset.secretBots).toBe("bot-a");
		expect(fake.calls("secret.update")).toEqual([]);
	});
});
