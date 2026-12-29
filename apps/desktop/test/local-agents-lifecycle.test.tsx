import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { RpcClient } from "../src/lib/rpc";
import { LocalAgentsPane } from "../src/plugins/ui-settings-models/local-agents";

const mounted = new Set<Root>();

afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	document.body.innerHTML = "";
	localStorage.removeItem("musepi-gui-local-agents-cache-v1");
});

async function flush(frames = 6): Promise<void> {
	await act(async () => {
		for (let i = 0; i < frames; i++) await Bun.sleep(10);
	});
}

async function mount(rpc: RpcClient): Promise<HTMLElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	mounted.add(root);
	await act(async () => {
		root.render(<LocalAgentsPane rpc={rpc} />);
	});
	await flush();
	return host;
}

function clickTab(host: HTMLElement, match: RegExp): void {
	const btn = [...host.querySelectorAll<HTMLButtonElement>(".gui-seg-item")].find(el =>
		match.test(el.textContent ?? ""),
	);
	btn?.click();
}

describe("LocalAgentsPane lifecycle hub", () => {
	it("groups installed engines with nested profiles, Managed badge, overflow Uninstall, and Explore install grid", async () => {
		const calls: string[] = [];
		const rows = [
			{
				id: "claude",
				name: "Claude Code",
				kind: "claude",
				command: "/usr/local/bin/claude",
				version: "2.1.358",
				detected: true,
				signedIn: true,
				drivable: true,
				installOrigin: "system",
			},
			{
				id: "claude@work",
				name: "Claude Code",
				kind: "claude",
				command: "/usr/local/bin/claude",
				version: "2.1.358",
				detected: true,
				signedIn: true,
				drivable: true,
				profileId: "work",
				profileName: "Work",
				accountLabel: "work@example.com · Team",
			},
			{
				id: "gemini",
				name: "Gemini CLI",
				kind: "acp",
				command: "/managed/.bin/gemini",
				version: "0.22.1",
				detected: true,
				signedIn: true,
				drivable: true,
				installOrigin: "managed",
			},
			{
				id: "cline",
				name: "Cline",
				kind: "acp",
				detected: false,
				signedIn: null,
				drivable: true,
				installSpec: { canManagedInstall: true, command: "npm install -g cline" },
			},
			{
				id: "goose",
				name: "Goose",
				kind: "acp",
				detected: false,
				signedIn: null,
				drivable: true,
				installSpec: {
					canManagedInstall: false,
					command:
						"curl -fsSL https://github.com/aaif-goose/goose/releases/download/stable/download_cli.sh | bash",
					docsUrl: "https://example.invalid/goose",
				},
			},
		];
		const rpc = {
			request: async (method: string, params: Record<string, unknown> = {}) => {
				calls.push(method);
				if (method === "localAgents.list" || method === "localAgents.refresh") return rows;
				if (method === "localAgents.customList") return [];
				if (method === "localAgents.updatesList") return { rows: [] };
				if (method === "localAgents.install") {
					return { engineId: params.engineId, state: "installed", version: "1.0.0", updatedAt: Date.now() };
				}
				if (method === "localAgents.uninstallManaged") {
					return { ok: true, engineId: params.engineId };
				}
				return {};
			},
			addEventListener: () => () => {},
		} as unknown as RpcClient;

		const host = await mount(rpc);
		expect(host.querySelector('[data-local-agent-origin="managed"]') !== null).toBe(true);
		// Profile sub-row nests inside parent claude's sublist.
		expect(
			host.querySelector('[data-local-agent-sublist="claude"] [data-local-agent-row="claude@work"]') !== null,
		).toBe(true);

		// Add account opens modal pre-locked to Claude (no engine dropdown).
		await act(async () => {
			host.querySelector<HTMLButtonElement>('[data-local-agent-more="claude"]')?.click();
		});
		await flush();
		await act(async () => {
			document.body.querySelector<HTMLButtonElement>('[data-local-agent-add-profile-for="claude"]')?.click();
		});
		await flush();
		expect(document.body.querySelector("[data-local-agent-profile-form]") !== null).toBe(true);
		expect(document.body.querySelector("[data-local-agent-profile-form-engine]") === null).toBe(true);
		await act(async () => {
			document.body.querySelector<HTMLButtonElement>("[data-local-agent-profile-form-cancel]")?.click();
		});
		await flush();

		// Uninstall managed lives inside the `···` overflow menu.
		await act(async () => {
			host.querySelector<HTMLButtonElement>('[data-local-agent-more="gemini"]')?.click();
		});
		await flush();
		await act(async () => {
			document.body.querySelector<HTMLButtonElement>('[data-local-agent-uninstall="gemini"]')?.click();
		});
		await flush();
		expect(calls).toContain("localAgents.uninstallManaged");

		// Switch to Explore 2-column grid for Install and Copy-command cards.
		await act(async () => {
			clickTab(host, /Explore|发现|探索安装/);
		});
		await flush();
		expect(host.querySelector("[data-local-agent-explore-rows]") !== null).toBe(true);
		expect(host.querySelector('[data-local-agent-install="cline"]') !== null).toBe(true);
		expect(host.querySelector('[data-local-agent-install-copy="goose"]') !== null).toBe(true);
		expect(host.querySelector('[data-local-agent-docs="goose"]') !== null).toBe(true);
		expect(host.querySelector("[data-local-agent-probe]") === null).toBe(true);

		await act(async () => {
			host.querySelector<HTMLButtonElement>('[data-local-agent-install="cline"]')?.click();
		});
		await flush();
		expect(calls).toContain("localAgents.install");
	});

	it("shows empty card with CTA that jumps directly to Explore view when zero agents are installed", async () => {
		const rpc = {
			request: async (method: string) => {
				if (method === "localAgents.list" || method === "localAgents.refresh") {
					return [
						{
							id: "opencode",
							name: "OpenCode",
							kind: "acp",
							detected: false,
							signedIn: null,
							drivable: true,
							installSpec: { canManagedInstall: true, command: "npm install -g @opencode/cli" },
						},
					];
				}
				if (method === "localAgents.customList") return [];
				if (method === "localAgents.updatesList") return { rows: [] };
				return {};
			},
			addEventListener: () => () => {},
		} as unknown as RpcClient;

		const host = await mount(rpc);
		expect(host.querySelector("[data-local-agent-empty]") !== null).toBe(true);
		await act(async () => {
			host.querySelector<HTMLButtonElement>("[data-local-agent-go-explore]")?.click();
		});
		await flush();
		expect(host.querySelector("[data-local-agent-explore-rows]") !== null).toBe(true);
		expect(host.querySelector('[data-local-agent-row="opencode"]') !== null).toBe(true);
	});
});
