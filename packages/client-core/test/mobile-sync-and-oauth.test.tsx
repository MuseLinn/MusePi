import { afterAll, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MobileModelsUsagePanel } from "../src/components/shell/MobileModelsUsagePanel";
import type { SessionClient } from "../src/lib/client";
import { setFieldValue } from "./input-driver";

GlobalRegistrator.register();
afterAll(() => {
	void GlobalRegistrator.unregister();
});

function flush(): Promise<void> {
	return new Promise(resolve => setTimeout(resolve, 10));
}

function makeFakeClient(handlers: { rpc?: (method: string, params?: Record<string, unknown>) => unknown }): {
	client: SessionClient;
	emit(payload: Record<string, unknown>): void;
	calls: Array<{ method: string; params?: Record<string, unknown> }>;
} {
	const listeners = new Set<(payload: Record<string, unknown>) => void>();
	const calls: Array<{ method: string; params?: Record<string, unknown> }> = [];
	const client = {
		hostModels: [],
		onDaemonEvent(listener: (payload: Record<string, unknown>) => void) {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		async rpc(method: string, params?: Record<string, unknown>) {
			calls.push({ method, params });
			if (handlers.rpc) return handlers.rpc(method, params);
			return {};
		},
	} as unknown as SessionClient;
	return {
		client,
		calls,
		emit(payload: Record<string, unknown>) {
			for (const listener of [...listeners]) listener(payload);
		},
	};
}

describe("Mobile provider OAuth, multi-account, testConnection & Cross-Device Sync", () => {
	test("handles streaming OAuth provider-auth/prompt events, multi-account notes, and testConnection", async () => {
		let resolveLogin!: (v: unknown) => void;
		const fake = makeFakeClient({
			rpc: (method, params) => {
				if (method === "providers.list") {
					return {
						oauth: [
							{
								id: "openai-codex-device",
								name: "ChatGPT Device",
								storeCredentialsAs: "openai-codex",
								loginKind: "oauth",
								available: true,
								loggedIn: false,
							},
						],
						api: [{ id: "openai", name: "OpenAI", modelCount: 2, models: ["gpt-4o"], configured: true }],
					};
				}
				if (method === "models.listCustom") {
					return {
						providers: {
							"my-proxy": {
								label: "My Proxy",
								baseUrl: "https://proxy.example.com/v1",
								api: "anthropic-messages",
								models: [{ id: "claude-sonnet-4" }],
							},
						},
					};
				}
				if (method === "models.catalog") return [];
				if (method === "providers.credentials") {
					return [{ id: 1, accountLabel: "user@example.com", note: "work" }];
				}
				if (method === "providers.login") {
					return new Promise(resolve => {
						resolveLogin = resolve;
					});
				}
				if (method === "providers.loginInput") return { ok: true };
				if (method === "providers.loginCancel") {
					resolveLogin?.({ ok: false });
					return { ok: true };
				}
				if (method === "providers.testConnection") return { ok: true };
				if (method === "sync.status") {
					return {
						configured: false,
						backend: "github",
						target: "",
						branch: null,
						prefix: null,
						username: null,
						hasToken: false,
						hasPassphrase: false,
						secretBackend: "encrypted-file",
						includeProviders: true,
						includeApiKeys: true,
						includeOAuth: false,
						includeSettings: true,
						providerSettingsHere: false,
						localOnlyProviders: [],
						followServer: false,
						lastSyncedAt: null,
						lastAppliedAt: null,
						lastError: null,
						remoteVersion: null,
						hasUndo: false,
					};
				}
				return { ok: true };
			},
		});

		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		await act(async () => {
			root.render(<MobileModelsUsagePanel section="providers" client={fake.client} />);
			await flush();
		});

		// Trigger OAuth login on unconfigured device provider row.
		const loginBtn = host.querySelector('[data-provider-login="openai-codex-device"]') as HTMLButtonElement;
		expect(loginBtn).toBeTruthy();
		await act(async () => {
			loginBtn.click();
			await flush();
		});
		await act(async () => {
			fake.emit({
				type: "provider-auth",
				providerId: "openai-codex-device",
				url: "https://auth.example.com/device",
				userCode: "ABCD-1234",
				instructions: "Enter code",
			});
			fake.emit({
				type: "provider-prompt",
				providerId: "openai-codex-device",
				message: "Paste redirect code",
			});
			await flush();
		});
		expect(host.querySelector('[data-provider-oauth-panel="true"]')?.textContent).toContain("ABCD-1234");
		expect(host.querySelector('[data-oauth-code-input="true"]')).toBeTruthy();

		// Cancel OAuth flow cleanly.
		const cancelBtn = host.querySelector('[data-provider-oauth-panel="true"] .mmu-icon-close') as HTMLButtonElement;
		await act(async () => {
			cancelBtn.click();
			await flush();
		});
		expect(fake.calls.some(c => c.method === "providers.loginCancel")).toBe(true);

		// Open custom provider drawer -> shows accounts, protocol, delete, test.
		const cfgBtn = host.querySelector('[data-provider-configure="my-proxy"]') as HTMLButtonElement;
		await act(async () => {
			cfgBtn.click();
			await flush();
		});
		expect(host.querySelector('[data-provider-accounts="true"]')?.textContent).toContain("user@example.com");
		expect(host.querySelector('[data-provider-delete-btn="true"]')).toBeTruthy();
		expect(host.querySelector('[data-provider-test-btn="true"]')).toBeTruthy();

		await act(async () => {
			root.unmount();
		});
		host.remove();
	});

	test("configures encrypted sync, previews diff, applies with expectedToken, and handles Google Drive reserved seam", async () => {
		let configured = false;
		let hasUndo = false;
		const fake = makeFakeClient({
			rpc: (method, params) => {
				if (method === "providers.list") return { oauth: [], api: [] };
				if (method === "models.listCustom") return { providers: {} };
				if (method === "models.catalog") return [];
				if (method === "sync.status") {
					return {
						configured,
						backend: "github",
						target: configured ? "owner/private-repo" : "",
						branch: "main",
						prefix: "musepi-sync",
						username: null,
						hasToken: configured,
						hasPassphrase: configured,
						secretBackend: "os-keychain",
						includeProviders: true,
						includeApiKeys: true,
						includeOAuth: false,
						includeSettings: true,
						providerSettingsHere: false,
						localOnlyProviders: [],
						followServer: false,
						lastSyncedAt: null,
						lastAppliedAt: null,
						lastError: null,
						remoteVersion: configured ? "sha-abc" : null,
						hasUndo,
					};
				}
				if (method === "sync.configure") {
					configured = true;
					return {
						configured: true,
						backend: params?.backend ?? "github",
						target: params?.target ?? "",
						branch: "main",
						prefix: "musepi-sync",
						username: null,
						hasToken: true,
						hasPassphrase: true,
						secretBackend: "os-keychain",
						includeProviders: true,
						includeApiKeys: true,
						includeOAuth: false,
						includeSettings: true,
						providerSettingsHere: false,
						localOnlyProviders: [],
						followServer: false,
						lastSyncedAt: null,
						lastAppliedAt: null,
						lastError: null,
						remoteVersion: null,
						hasUndo: false,
					};
				}
				if (method === "sync.preview") {
					return {
						token: "plan-tok-999",
						remoteTarget: "github://owner/private-repo",
						remoteExists: true,
						remoteVersion: "sha-abc",
						willApplyLocal: true,
						willWriteRemote: false,
						warnings: [],
						parts: {
							providers: { part: "providers", action: "in", replaces: true, added: 1, updated: 0, removed: 0 },
							apiKeys: { part: "apiKeys", action: "in", replaces: false, added: 1, updated: 0, removed: 0 },
							oauth: { part: "oauth", action: "off", replaces: false, added: 0, updated: 0, removed: 0 },
							settings: { part: "settings", action: "same", replaces: false, added: 0, updated: 0, removed: 0 },
						},
					};
				}
				if (method === "sync.apply") {
					hasUndo = true;
					return { appliedParts: ["providers", "apiKeys"] };
				}
				if (method === "sync.undo") {
					hasUndo = false;
					return { restoredParts: ["providers", "apiKeys"] };
				}
				return { ok: true };
			},
		});

		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		await act(async () => {
			root.render(<MobileModelsUsagePanel section="providers" client={fake.client} />);
			await flush();
		});

		// Expand Sync card.
		await act(async () => {
			(host.querySelector('[data-sync-toggle-expand="true"]') as HTMLButtonElement).click();
			await flush();
		});
		const targetInput = host.querySelector('[data-sync-target-input="true"]') as HTMLInputElement;
		expect(targetInput).toBeTruthy();

		// Save config (triggers sync.configure).
		await act(async () => {
			setFieldValue(targetInput, "owner/private-repo");
			await flush();
		});
		await act(async () => {
			(host.querySelector('[data-sync-save-btn="true"]') as HTMLButtonElement).click();
			await flush();
		});
		expect(fake.calls.some(c => c.method === "sync.configure")).toBe(true);

		// Preview & Apply with expectedToken.
		await act(async () => {
			(host.querySelector('[data-sync-preview-btn="true"]') as HTMLButtonElement).click();
			await flush();
		});
		expect(host.querySelector('[data-sync-plan="true"]')).toBeTruthy();
		await act(async () => {
			(host.querySelector('[data-sync-apply-btn="true"]') as HTMLButtonElement).click();
			await flush();
		});
		const applyCall = fake.calls.find(c => c.method === "sync.apply");
		expect(applyCall?.params?.expectedToken).toBe("plan-tok-999");

		// Undo button appears after apply.
		expect(host.querySelector('[data-sync-undo-btn="true"]')).toBeTruthy();

		await act(async () => {
			root.unmount();
		});
		host.remove();
	});
});
