import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { PromptProvider } from "@musepi/client-core/src/lib/prompt-dialog";
import type { ExternalApiStatus } from "@musepi/pi-wire";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import ExternalApiSettingsPage from "../src/plugins/ui-settings-external-api/page";

const roots = new Set<Root>();

async function flush(ticks = 6): Promise<void> {
	await act(async () => {
		for (let i = 0; i < ticks; i++) await Bun.sleep(10);
	});
}

afterEach(async () => {
	for (const root of roots) await act(async () => root.unmount());
	roots.clear();
	document.body.innerHTML = "";
});

describe("ExternalApiSettingsPage", () => {
	it("toggles gateway, displays endpoints/snippets, creates one-time token, and revokes with confirmation", async () => {
		const state: ExternalApiStatus = {
			enabled: false,
			running: false,
			host: "127.0.0.1",
			port: 17830,
			boundPort: null,
			openaiCompat: true,
			baseUrl: null,
			mcpUrl: null,
			openaiUrl: null,
			openapiUrl: null,
			lanExposed: false,
			tokens: [],
		};
		let revokedId: string | null = null;
		const rpc = {
			request: async (method: string, params: Record<string, unknown>) => {
				if (method === "externalApi.status") return { ...state };
				if (method === "bot.list")
					return [
						{ id: "chief", name: "Chief" },
						{ id: "vault", name: "Vault", private: true },
					];
				if (method === "group.list") return [{ id: "g1", name: "Team" }];
				if (method === "externalApi.updateConfig") {
					Object.assign(state, params);
					if (state.enabled) {
						state.running = true;
						state.boundPort = 17830;
						state.baseUrl = "http://127.0.0.1:17830";
						state.mcpUrl = "http://127.0.0.1:17830/mcp";
						state.openaiUrl = "http://127.0.0.1:17830/compat/openai/v1";
						state.openapiUrl = "http://127.0.0.1:17830/v1/openapi.json";
					}
					return { ...state };
				}
				if (method === "externalApi.createToken") {
					const meta = {
						id: "tok_abc123",
						name: String(params.name),
						prefix: "mp_live_abc123",
						scopes: params.scopes as ExternalApiStatus["tokens"][number]["scopes"],
						targetScope: params.targetScope as ExternalApiStatus["tokens"][number]["targetScope"],
						botIds: (params.botIds as string[]) ?? [],
						groupIds: (params.groupIds as string[]) ?? [],
						privateBotIds: (params.privateBotIds as string[]) ?? [],
						createdAt: Date.now(),
					};
					state.tokens = [meta];
					return { token: "mp_live_abc123_secretvalue", meta };
				}
				if (method === "externalApi.revokeToken") {
					revokedId = String(params.id);
					state.tokens = [];
					return { ok: true };
				}
				if (method === "externalApi.runs") return { runs: [] };
				if (method === "externalApi.audit") return { entries: [], total: 0 };
				return { ok: true };
			},
		};

		const host = document.createElement("div");
		document.body.append(host);
		const root = createRoot(host);
		roots.add(root);
		await act(async () => {
			root.render(
				<PromptProvider>
					<ExternalApiSettingsPage rpc={rpc as never} />
				</PromptProvider>,
			);
		});
		await flush();

		const enable = host.querySelector<HTMLButtonElement>("[data-external-api-enable]")!;
		await act(async () => enable.click());
		await flush();
		expect(host.querySelector("[data-external-api-status]")?.getAttribute("data-state")).toBe("running");
		expect(host.textContent).toContain("http://127.0.0.1:17830/mcp");

		// Open new token form and create a token.
		await act(async () => host.querySelector<HTMLButtonElement>("[data-external-api-new-token]")?.click());
		await flush();
		const nameInput = host.querySelector<HTMLInputElement>("[data-external-api-token-form] input.gui-extapi-input")!;
		await act(async () => {
			Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set?.call(
				nameInput,
				"Claude Code",
			);
			nameInput.focus();
			for (const type of ["keydown", "keypress", "input", "keyup"] as const) {
				nameInput.dispatchEvent(new window.KeyboardEvent(type, { bubbles: true, key: "e" }));
			}
		});
		await flush();
		const submitBtn = host.querySelector<HTMLButtonElement>("[data-external-api-submit-token]")!;
		expect(submitBtn.disabled).toBe(false);
		await act(async () => submitBtn.click());
		await flush();
		expect(host.querySelector("[data-external-api-token-reveal]")?.textContent).toContain(
			"mp_live_abc123_secretvalue",
		);
		expect(host.querySelector('[data-external-api-token="tok_abc123"]') !== null).toBe(true);

		// Revoke requires explicit confirmation.
		await act(async () => host.querySelector<HTMLButtonElement>('[data-external-api-revoke="tok_abc123"]')?.click());
		await flush();
		expect(revokedId).toBeNull();
		const dialog = document.body.querySelector('[role="dialog"], [role="alertdialog"]') ?? document.body;
		const confirmBtn = Array.from(dialog.querySelectorAll("button")).find(
			b =>
				!b.hasAttribute("data-external-api-revoke") &&
				(b.textContent?.trim() === "吊销" || b.textContent?.trim() === "Revoke"),
		);
		expect(confirmBtn !== undefined).toBe(true);
		await act(async () => confirmBtn!.click());
		for (let i = 0; i < 20 && revokedId === null; i++) {
			await flush(2);
		}
		expect(revokedId).toBe("tok_abc123");
		expect(host.querySelector('[data-external-api-token="tok_abc123"]') === null).toBe(true);
	});
});
