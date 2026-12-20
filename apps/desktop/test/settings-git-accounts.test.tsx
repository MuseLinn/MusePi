import "./happy-dom-shim";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { t } from "@musepi/client-core";
import { PromptProvider } from "@musepi/client-core/src/lib/prompt-dialog";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import GitSection from "../src/plugins/settings-git/page";

const roots = new Set<Root>();
beforeEach(() => {
	localStorage.clear();
});
afterEach(async () => {
	for (const root of roots) await act(async () => root.unmount());
	roots.clear();
	document.body.innerHTML = "";
});

async function flush(frames = 6): Promise<void> {
	await act(async () => {
		for (let i = 0; i < frames; i++) await Bun.sleep(10);
	});
}

async function until(probe: () => boolean, label: string, ticks = 120): Promise<void> {
	for (let i = 0; i < ticks; i++) {
		if (probe()) return;
		await act(async () => {
			await Bun.sleep(10);
		});
	}
	throw new Error(`until(${label}): condition never became true`);
}

function setNativeValue(input: HTMLInputElement, value: string): void {
	const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
	setter?.call(input, value);
	input.focus();
	for (const type of ["keydown", "keypress", "input", "keyup"] as const) {
		input.dispatchEvent(new window.KeyboardEvent(type, { bubbles: true, key: value.slice(-1) }));
	}
}

interface Account {
	id: string;
	host: string;
	kind: string;
	apiBase: string | null;
	login?: string;
	userId?: number;
	email?: string;
	updatedAt: string;
	active: boolean;
	tokenTail: string;
	scopes?: string[];
}

interface RepoBinding {
	key: string;
	kind: "remote" | "path";
	host: string;
	accountId: string;
	accountLogin?: string;
	accountActive: boolean;
	createdAt: string;
}

function makeRpc(initial: Account[], initialBindings: RepoBinding[] = [], accountWarning?: string) {
	let accounts = initial.map(a => ({ ...a }));
	let bindings = initialBindings.map(b => ({ ...b }));
	let activeId = initial.find(a => a.active)?.id ?? null;
	const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
	const list = () => accounts.map(a => ({ ...a, active: a.id === activeId }));
	const bindingList = () =>
		bindings.map(b => {
			const account = accounts.find(a => a.id === b.accountId);
			return {
				...b,
				accountLogin: account?.login ?? b.accountLogin,
				accountActive: account?.id !== undefined && account.id === activeId,
			};
		});
	const canonicalKey = (repo: string): string => {
		const withoutScheme = repo
			.trim()
			.replace(/^(?:https?:\/\/|ssh:\/\/|git:\/\/|git@)/i, "")
			.replace(/^[^@/]+@/, "")
			.replace(/^([^/:]+):\d*/, "$1:");
		const [host, ...rest] = withoutScheme.split("/");
		return `remote:${(host ?? "github.com").replace(/:$/, "").toLowerCase()}/${rest
			.join("/")
			.replace(/\.git$/i, "")
			.toLowerCase()}`;
	};
	const rpc = {
		request: async (method: string, params: Record<string, unknown> = {}) => {
			calls.push({ method, params });
			const active = accounts.find(a => a.id === activeId);
			if (method === "github.authStatus") {
				return active
					? {
							installed: true,
							authenticated: true,
							login: active.login,
							avatarUrl: `https://github.com/${active.login}.png`,
							source: "oauth",
							updatedAt: active.updatedAt,
							...(active.scopes ? { scopes: active.scopes } : {}),
						}
					: { installed: true, authenticated: false };
			}
			if (method === "github.authStart") {
				return {
					deviceCode: "dc",
					userCode: "UC-1234",
					verificationUri: "https://github.com/login/device",
					expiresIn: 900,
					interval: 5,
				};
			}
			if (method === "github.accountList") {
				return { accounts: list(), ...(accountWarning ? { warning: accountWarning } : {}) };
			}
			if (method === "github.accountSetActive") {
				if (!accounts.some(a => a.id === params.id)) return { error: "unknown account" };
				activeId = String(params.id);
				return { ok: true, id: activeId, accounts: list() };
			}
			if (method === "github.accountRemove") {
				accounts = accounts.filter(a => a.id !== params.id);
				bindings = bindings.filter(b => b.accountId !== params.id);
				if (activeId === params.id) activeId = accounts[0]?.id ?? null;
				return { ok: true };
			}
			if (method === "github.authLogout") {
				accounts = [];
				bindings = [];
				activeId = null;
				return { ok: true, removed: initial.length, hosts: ["github.com"] };
			}
			if (method === "github.repoBindingList") return { bindings: bindingList() };
			if (method === "github.repoBindingSet") {
				const account = accounts.find(a => a.id === params.accountId);
				if (!account) return { error: "unknown account" };
				const repo = String(params.repo ?? "");
				const hostMatch = /^(?:https?:\/\/|ssh:\/\/|git:\/\/|git@)?(?:[^@/]+@)?([^/:]+)/i.exec(repo);
				const repoHost = (hostMatch?.[1] ?? "github.com").toLowerCase();
				if (account.host !== repoHost) {
					return { error: `account host ${account.host} does not match repository host ${repoHost}` };
				}
				const key = canonicalKey(repo);
				if (!bindings.some(b => b.key === key)) {
					bindings.push({
						key,
						kind: "remote",
						host: account.host,
						accountId: account.id,
						createdAt: "2026-01-03T00:00:00.000Z",
						accountActive: account.id === activeId,
					});
				}
				return { ok: true, binding: bindingList().find(b => b.key === key), bindings: bindingList() };
			}
			if (method === "github.repoBindingClear") {
				const before = bindings.length;
				bindings = bindings.filter(b => b.key !== params.key);
				return { ok: true, cleared: bindings.length !== before, key: params.key, bindings: bindingList() };
			}
			if (method === "git.identity") return { name: "Alice", email: "alice@example.com", source: "local" };
			return { ok: true };
		},
	};
	return { rpc: rpc as never, calls };
}

const ACCOUNTS: Account[] = [
	{
		id: "github.com/bot",
		host: "github.com",
		kind: "github",
		apiBase: null,
		login: "bot",
		userId: 42,
		updatedAt: "2026-01-02T00:00:00.000Z",
		active: true,
		tokenTail: "…1111",
	},
	{
		id: "github.com/human",
		host: "github.com",
		kind: "github",
		apiBase: null,
		login: "human",
		updatedAt: "2026-01-01T00:00:00.000Z",
		active: false,
		tokenTail: "…2222",
	},
];

async function mountSection(rpc: never): Promise<HTMLElement> {
	const container = document.createElement("div");
	document.body.append(container);
	const root = createRoot(container);
	roots.add(root);
	await act(async () =>
		root.render(
			<PromptProvider>
				<GitSection rpc={rpc} />
			</PromptProvider>,
		),
	);
	await flush(8);
	return container;
}

describe("Settings → Git GitHub accounts (W528)", () => {
	it("shows the daemon's secure-storage warning beside the account list", async () => {
		const warning =
			"GitHub token secure storage (Windows DPAPI) is unavailable: keychain locked. No plaintext token was saved.";
		const { rpc } = makeRpc(ACCOUNTS, [], warning);
		const container = await mountSection(rpc);
		await until(() => container.querySelector("[data-git-storage-warning]") !== null, "storage warning");
		expect(container.querySelector("[data-git-storage-warning]")?.textContent).toBe(warning);
		expect(container.querySelector('[data-git-account="github.com/bot"]') !== null).toBe(true);
	});

	it("switches active account, refreshes auth and exposes the active marker", async () => {
		const { rpc, calls } = makeRpc(ACCOUNTS);
		const container = await mountSection(rpc);
		await until(() => container.querySelector('[data-git-account="github.com/bot"]') !== null, "account rows");
		expect(
			container.querySelector('[data-git-account="github.com/bot"]')?.getAttribute("data-git-account-active"),
		).toBe("true");
		const setActive = container.querySelector<HTMLButtonElement>('[data-git-account-set-active="github.com/human"]')!;
		expect(setActive).toBeTruthy();
		expect(container.querySelector('[data-git-account-set-active="github.com/bot"]') === null).toBe(true);
		await act(async () => setActive.click());
		await flush(12);
		expect(calls).toContainEqual({
			method: "github.accountSetActive",
			params: { id: "github.com/human" },
		});
		expect(
			container.querySelector('[data-git-account="github.com/human"]')?.getAttribute("data-git-account-active"),
		).toBe("true");
		expect(
			container.querySelector('[data-git-account="github.com/bot"]')?.getAttribute("data-git-account-active"),
		).toBe("false");
		expect(container.querySelector('[data-git-account-set-active="github.com/human"]') === null).toBe(true);
		expect(container.querySelector('[data-git-account-set-active="github.com/bot"]') !== null).toBe(true);
		// authStatus was re-read after the switch so the header/avatar follow the new active login.
		expect(calls.filter(c => c.method === "github.authStatus").length).toBeGreaterThanOrEqual(2);
	});

	it("generates a noreply commit identity from a connected account", async () => {
		const { rpc } = makeRpc(ACCOUNTS);
		const container = await mountSection(rpc);
		await until(
			() => container.querySelector('[data-git-account-use-identity="github.com/bot"]') !== null,
			"identity action",
		);
		await act(async () =>
			container.querySelector<HTMLButtonElement>('[data-git-account-use-identity="github.com/bot"]')?.click(),
		);
		await flush(8);
		const stored = JSON.parse(localStorage.getItem("musepi-gui-git-identities") ?? "[]") as Array<{
			id: string;
			name: string;
			email: string;
		}>;
		expect(stored).toHaveLength(1);
		expect(stored[0]).toMatchObject({ name: "bot", email: "42+bot@users.noreply.github.com" });
		expect(localStorage.getItem("musepi-gui-git-default-identity")).toBe(stored[0]!.id);
		expect(container.textContent).toContain("42+bot@users.noreply.github.com");
	});

	it("validates manually entered identity emails and shows an inline error", async () => {
		const { rpc } = makeRpc(ACCOUNTS);
		const container = await mountSection(rpc);
		const newButton = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
			button => button.textContent?.trim() === t("general.newIdentity"),
		)!;
		await act(async () => newButton.click());
		await flush(4);
		let input = document.querySelector<HTMLInputElement>(".gui-dialog--prompt input")!;
		expect(input).toBeTruthy();
		await act(async () => setNativeValue(input, "Manual Name"));
		await act(async () => {
			document.querySelector<HTMLButtonElement>(".gui-dialog--prompt .gui-btn-primary")?.click();
			// The dialog settles after its 180ms exit transition; wait for the
			// email prompt inside act before typing into it.
			await Bun.sleep(250);
		});
		await flush(4);
		input = document.querySelector<HTMLInputElement>(".gui-dialog--prompt input")!;
		expect(input).toBeTruthy();
		await act(async () => setNativeValue(input, "not-an-email"));
		await act(async () => {
			document.querySelector<HTMLButtonElement>(".gui-dialog--prompt .gui-btn-primary")?.click();
			await Bun.sleep(250);
		});
		await flush(6);
		expect(container.querySelector("[data-git-identity-error]")?.textContent).toContain(
			t("general.invalidIdentityEmail"),
		);
		expect(localStorage.getItem("musepi-gui-git-identities")).toBeNull();
	});

	it("removes an active account with a confirmation and refreshes to the promoted account", async () => {
		const { rpc, calls } = makeRpc(ACCOUNTS);
		const container = await mountSection(rpc);
		await until(
			() => container.querySelector('[data-git-account-remove="github.com/bot"]') !== null,
			"remove action",
		);
		await act(async () =>
			container.querySelector<HTMLButtonElement>('[data-git-account-remove="github.com/bot"]')?.click(),
		);
		await flush(6);
		expect(document.body.textContent).toContain(t("general.confirmRemoveGitAccount"));
		await act(async () => {
			document.querySelector<HTMLButtonElement>(".gui-dialog--confirm .gui-btn-primary")?.click();
			await Bun.sleep(400);
		});
		await flush(10);
		expect(calls).toContainEqual({
			method: "github.accountRemove",
			params: { id: "github.com/bot" },
		});
		await until(() => container.querySelector('[data-git-account="github.com/bot"]') === null, "removed account row");
		expect(
			container.querySelector('[data-git-account="github.com/human"]')?.getAttribute("data-git-account-active"),
		).toBe("true");
	});

	it("disconnect-all clears every account and refreshes both auth and the account list", async () => {
		const { rpc, calls } = makeRpc(ACCOUNTS);
		const container = await mountSection(rpc);
		await until(() => container.querySelector('[data-git-account="github.com/bot"]') !== null, "account rows");
		const disconnect = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
			button => button.textContent?.trim() === t("general.disconnectAllGithub"),
		)!;
		expect(disconnect).toBeTruthy();
		await act(async () => disconnect.click());
		await flush(6);
		await act(async () => {
			document.querySelector<HTMLButtonElement>(".gui-dialog--confirm .gui-btn-primary")?.click();
			await Bun.sleep(400);
		});
		await flush(10);
		expect(calls.some(call => call.method === "github.authLogout")).toBe(true);
		await until(() => container.querySelectorAll("[data-git-account]").length === 0, "all accounts cleared");
		expect(container.textContent).toContain(t("general.noGitAccounts"));
		const authCalls = calls.filter(call => call.method === "github.authStatus").length;
		expect(authCalls).toBeGreaterThanOrEqual(2);
	});

	it("shows token scopes and re-authorizes with explicit gist/workflow extra scopes", async () => {
		const scoped = ACCOUNTS.map(account => ({
			...account,
			scopes: account.active ? ["repo", "read:org"] : undefined,
		}));
		const { rpc, calls } = makeRpc(scoped);
		const container = await mountSection(rpc);
		await until(() => container.querySelector("[data-git-auth-scopes]") !== null, "scope readout");
		expect(container.querySelector("[data-git-auth-scopes]")?.textContent).toContain("repo, read:org");
		expect(container.querySelector("[data-git-auth-scope-hint]")).toBeTruthy();
		const reauth = container.querySelector<HTMLButtonElement>("[data-git-auth-reauthorize]")!;
		expect(reauth).toBeTruthy();
		await act(async () => reauth.click());
		await flush(8);
		expect(calls).toContainEqual({
			method: "github.authStart",
			params: { extraScopes: ["gist", "workflow"] },
		});
	});

	it("hides the extra-permissions action when gist and workflow are already granted", async () => {
		const scoped = ACCOUNTS.map(account => ({
			...account,
			scopes: account.active ? ["repo", "read:org", "gist", "workflow"] : undefined,
		}));
		const { rpc } = makeRpc(scoped);
		const container = await mountSection(rpc);
		await until(() => container.querySelector("[data-git-auth-scopes]") !== null, "scope readout");
		expect(container.querySelector("[data-git-auth-scopes]")?.textContent).toContain("gist, workflow");
		expect(container.querySelector("[data-git-auth-reauthorize]") === null).toBe(true);
		expect(container.querySelector("[data-git-auth-scope-hint]") === null).toBe(true);
	});
});

describe("Settings → Git repository identity bindings (W543)", () => {
	const BINDINGS: RepoBinding[] = [
		{
			key: "remote:github.com/acme/repo",
			kind: "remote",
			host: "github.com",
			accountId: "github.com/human",
			accountLogin: "human",
			accountActive: false,
			createdAt: "2026-01-03T00:00:00.000Z",
		},
	];

	it("lists bindings with bound account, active override and fallback, and clears by key", async () => {
		const { rpc, calls } = makeRpc(ACCOUNTS, BINDINGS);
		const container = await mountSection(rpc);
		await until(
			() => container.querySelector('[data-git-repo-binding="remote:github.com/acme/repo"]') !== null,
			"binding row",
		);
		const row = container.querySelector('[data-git-repo-binding="remote:github.com/acme/repo"]')!;
		expect(row.textContent).toContain("github.com/acme/repo");
		expect(row.textContent).toContain("@human");
		expect(row.textContent).toContain(t("general.gitRepoBindingActiveOverride", { login: "bot" }));
		expect(row.textContent).toContain("human@users.noreply.github.com");
		expect(container.textContent).toContain(t("general.gitRepoBindingFallback", { accounts: "github.com → @bot" }));
		const clear = container.querySelector<HTMLButtonElement>(
			'[data-git-repo-binding-clear="remote:github.com/acme/repo"]',
		)!;
		expect(clear).toBeTruthy();
		await act(async () => clear.click());
		await flush(12);
		expect(calls).toContainEqual({
			method: "github.repoBindingClear",
			params: { key: "remote:github.com/acme/repo" },
		});
		await until(
			() => container.querySelector('[data-git-repo-binding="remote:github.com/acme/repo"]') === null,
			"binding cleared",
		);
		expect(container.textContent).toContain(t("general.noGitRepoBindings"));
	});

	it("binds a repository URL to the selected account and shows the new binding", async () => {
		const { rpc, calls } = makeRpc(ACCOUNTS);
		const container = await mountSection(rpc);
		await until(() => container.querySelector("[data-git-repo-binding-repo]") !== null, "binding form");
		const input = container.querySelector<HTMLInputElement>("[data-git-repo-binding-repo]")!;
		const accountControl = container.querySelector<HTMLElement>("[data-git-repo-binding-account]")!;
		expect(accountControl.textContent).toContain("human · github.com");
		await act(async () => setNativeValue(input, "https://github.com/acme/new.git"));
		// GuiSelect renders a sliding Segmented when 2 accounts exist, or a dropdown trigger otherwise.
		const radios = [...accountControl.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
		const humanRadio = radios.find(r => r.textContent?.includes("human"));
		if (humanRadio) {
			await act(async () => humanRadio.click());
		} else {
			const trigger = accountControl.querySelector<HTMLButtonElement>("button.gui-select-trigger")!;
			await act(async () => trigger.click());
			await flush(4);
			const opt = [...document.body.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(o =>
				o.textContent?.includes("human"),
			)!;
			await act(async () => opt.click());
		}
		const button = container.querySelector<HTMLButtonElement>("[data-git-repo-binding-set]")!;
		expect(button.disabled).toBe(false);
		await act(async () => button.click());
		await flush(12);
		expect(calls).toContainEqual({
			method: "github.repoBindingSet",
			params: { repo: "https://github.com/acme/new.git", accountId: "github.com/human" },
		});
		await until(
			() => container.querySelector('[data-git-repo-binding="remote:github.com/acme/new"]') !== null,
			"new binding row",
		);
		const row = container.querySelector('[data-git-repo-binding="remote:github.com/acme/new"]')!;
		expect(row.textContent).toContain("@human");
		expect(row.textContent).toContain(t("general.gitRepoBindingActiveOverride", { login: "bot" }));
		expect(input.value).toBe("");
	});

	it("shows the host-mismatch error returned by repoBindingSet", async () => {
		const { rpc } = makeRpc(ACCOUNTS);
		const container = await mountSection(rpc);
		await until(() => container.querySelector("[data-git-repo-binding-repo]") !== null, "binding form");
		const input = container.querySelector<HTMLInputElement>("[data-git-repo-binding-repo]")!;
		await act(async () => setNativeValue(input, "https://ghe.example.com/org/repo.git"));
		await act(async () => container.querySelector<HTMLButtonElement>("[data-git-repo-binding-set]")!.click());
		await flush(12);
		expect(container.querySelector('[role="alert"]')?.textContent).toContain("does not match repository host");
		expect(container.querySelector('[data-git-repo-binding="remote:ghe.example.com/org/repo"]') === null).toBe(true);
	});
});
