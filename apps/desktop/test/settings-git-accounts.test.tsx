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
}

function makeRpc(initial: Account[]) {
	let accounts = initial.map(a => ({ ...a }));
	let activeId = initial.find(a => a.active)?.id ?? null;
	const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
	const list = () => accounts.map(a => ({ ...a, active: a.id === activeId }));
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
						}
					: { installed: true, authenticated: false };
			}
			if (method === "github.accountList") return { accounts: list() };
			if (method === "github.accountSetActive") {
				if (!accounts.some(a => a.id === params.id)) return { error: "unknown account" };
				activeId = String(params.id);
				return { ok: true, id: activeId, accounts: list() };
			}
			if (method === "github.accountRemove") {
				accounts = accounts.filter(a => a.id !== params.id);
				if (activeId === params.id) activeId = accounts[0]?.id ?? null;
				return { ok: true };
			}
			if (method === "github.authLogout") {
				accounts = [];
				activeId = null;
				return { ok: true, removed: initial.length, hosts: ["github.com"] };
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
});
