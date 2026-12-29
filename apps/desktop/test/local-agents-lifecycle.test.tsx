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

describe("LocalAgentsPane lifecycle hub", () => {
	it("groups installed (with Managed badge & Uninstall) and collapsed Explore disclosure", async () => {
		const calls: string[] = [];
		const rows = [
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
		expect(host.querySelector('[data-local-agent-uninstall="gemini"]') !== null).toBe(true);

		// Explore disclosure defaults collapsed when ≥1 agent is installed.
		const explore = host.querySelector(".local-agents-explore");
		expect(explore?.getAttribute("data-open") === null).toBe(true);

		// One-click Install button for managed-eligible agent, copy button for system-only agent.
		expect(host.querySelector('[data-local-agent-install="cline"]') !== null).toBe(true);
		expect(host.querySelector('[data-local-agent-install-copy="goose"]') !== null).toBe(true);
		expect(host.querySelector('[data-local-agent-docs="goose"]') !== null).toBe(true);

		await act(async () => {
			host.querySelector<HTMLButtonElement>('[data-local-agent-install="cline"]')?.click();
		});
		await flush();
		expect(calls).toContain("localAgents.install");

		await act(async () => {
			host.querySelector<HTMLButtonElement>('[data-local-agent-uninstall="gemini"]')?.click();
		});
		await flush();
		expect(calls).toContain("localAgents.uninstallManaged");
	});

	it("opens Explore disclosure by default and shows empty note when zero agents are installed", async () => {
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
		expect(host.querySelector(".local-agents-explore")?.getAttribute("data-open")).toBe("true");
	});
});
