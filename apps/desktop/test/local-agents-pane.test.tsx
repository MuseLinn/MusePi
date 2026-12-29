import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { RpcClient } from "../src/lib/rpc";
import { LocalAgentsPane } from "../src/plugins/ui-settings-models/local-agents";

/**
 * Redesigned Local agents hub tests:
 * - Segmented switcher (`installed` / `explore` / `custom`).
 * - Brand icons from `@lobehub/icons`, clean metadata (no driver jargon),
 *   and secondary actions tucked into the `···` overflow menu.
 * - Custom Agent add/edit opens in a portaled `DialogFrame` modal.
 */

const mounted = new Set<Root>();

afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	document.body.innerHTML = "";
	localStorage.removeItem("musepi-gui-local-agents-cache-v1");
});

async function flush(frames = 4): Promise<void> {
	await act(async () => {
		for (let i = 0; i < frames; i++) await Bun.sleep(5);
	});
}

function fakeRpc() {
	const detected = [
		{
			id: "claude",
			name: "Claude Code",
			kind: "claude",
			command: "/bin/claude",
			version: "2.1.340",
			signedIn: true,
			loginFlow: "browser",
			drivable: false,
		},
		{
			id: "codex",
			name: "Codex",
			kind: "codex",
			signedIn: false,
			accountLabel: "2316171020@qq.com · Free",
			drivable: true,
			installSpec: { canManagedInstall: true, command: "npm install -g @openai/codex" },
		},
		{
			id: "agy",
			name: "Antigravity",
			kind: "acp",
			signedIn: null,
			drivable: true,
			installSpec: {
				canManagedInstall: false,
				command: "curl -fsSL https://antigravity.google/cli/install.sh | bash",
			},
		},
	];
	let custom: unknown[] = [];
	const calls: string[] = [];
	const rpc = {
		request: async (method: string, params: Record<string, unknown> = {}) => {
			calls.push(method);
			if (method === "localAgents.list" || method === "localAgents.refresh") {
				return custom.length > 0
					? [
							...detected,
							{
								id: (custom[0] as { id: string }).id,
								name: (custom[0] as { name: string }).name,
								kind: "acp",
								command: "/bin/mine",
								version: "3.2.1",
								signedIn: null,
								custom: true,
							},
						]
					: detected;
			}
			if (method === "localAgents.customList") return custom;
			if (method === "localAgents.updatesList") return { rows: [] };
			if (method === "localAgents.customUpsert") {
				const entry = params.entry as Record<string, unknown>;
				const saved = { id: "custom-mine", ...entry };
				custom = [saved];
				return { entry: saved, list: custom };
			}
			if (method === "localAgents.customRemove") {
				custom = custom.filter(e => (e as { id: string }).id !== params.id);
				return { list: custom };
			}
			return {};
		},
		addEventListener: () => () => {},
	} as unknown as RpcClient;
	return { rpc, calls };
}

async function mount(rpc: RpcClient): Promise<HTMLElement> {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	mounted.add(root);
	await act(async () => {
		root.render(<LocalAgentsPane rpc={rpc} />);
	});
	await flush();
	return container;
}

function clickTab(host: HTMLElement, match: RegExp): void {
	const btn = [...host.querySelectorAll<HTMLButtonElement>(".gui-seg-item")].find(el =>
		match.test(el.textContent ?? ""),
	);
	btn?.click();
}

function setInput(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
	const setter = Object.getOwnPropertyDescriptor(
		input.constructor === HTMLTextAreaElement
			? window.HTMLTextAreaElement.prototype
			: window.HTMLInputElement.prototype,
		"value",
	)?.set;
	setter?.call(input, value);
	input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("LocalAgentsPane", () => {
	it("renders installed rows with brand icon, clean metadata, and overflow menu actions", async () => {
		const { rpc } = fakeRpc();
		const host = await mount(rpc);

		const installedRows = host.querySelectorAll("[data-local-agent-row]");
		expect([...installedRows].map(row => row.getAttribute("data-local-agent-row"))).toEqual(["claude"]);
		const text = host.textContent ?? "";
		expect(text).toContain("v2.1.340");
		expect(text).toContain("Claude Code");
		expect(text).not.toContain("Driver available");
		// Brand icon renders an inline SVG (not the old two-letter BadgeChip).
		expect(host.querySelector(".local-agent-logo-tile svg") !== null).toBe(true);
		expect(host.querySelector("[data-local-agent-badge]") === null).toBe(true);
		// Overflow menu exposes re-login for signed-in guided engines.
		await act(async () => {
			host.querySelector<HTMLButtonElement>("[data-local-agent-more='claude']")?.click();
		});
		await flush();
		expect(document.body.querySelector("[data-local-agent-guided-relogin='claude']") !== null).toBe(true);
		expect(host.querySelector("[data-local-agent-refresh]") !== null).toBe(true);

		// Explore view carries the undetected agents without dead probe buttons.
		await act(async () => {
			clickTab(host, /Explore|发现|探索安装/);
		});
		await flush();
		const exploreRows = host.querySelectorAll("[data-local-agent-row]");
		expect([...exploreRows].map(row => row.getAttribute("data-local-agent-row"))).toEqual(["codex", "agy"]);
		expect(host.querySelector("[data-local-agent-probe]") === null).toBe(true);
	});

	it("renders model enumeration as a compact count and omits driver jargon", async () => {
		const rpc = {
			request: async (method: string) => {
				if (method === "localAgents.list")
					return [
						{
							id: "opencode",
							name: "OpenCode",
							kind: "acp",
							command: "/bin/opencode",
							version: "2.4.6",
							signedIn: true,
							drivable: true,
							models: ["m-1", "m-2", "m-3"],
						},
					];
				if (method === "localAgents.customList") return [];
				if (method === "localAgents.updatesList") return { rows: [] };
				return {};
			},
			addEventListener: () => () => {},
		} as unknown as RpcClient;
		const host = await mount(rpc);
		const row = host.querySelector('[data-local-agent-row="opencode"]');
		expect(row?.getAttribute("data-state")).toBe("ok");
		expect(row?.textContent ?? "").toContain("v2.4.6");
		expect(row?.textContent ?? "").toContain("3 models");
		const text = host.textContent ?? "";
		expect(text).not.toContain("Detection only");
		expect(text).not.toContain("Agent Client Protocol");
		expect(text).not.toContain("Driver available");
	});

	it("adds a custom agent via modal DialogFrame and renders it in the Custom view", async () => {
		const { rpc, calls } = fakeRpc();
		const host = await mount(rpc);
		await act(async () => {
			clickTab(host, /Custom|自定义/);
		});
		await flush();
		await act(async () => {
			host.querySelector<HTMLButtonElement>("[data-local-agent-add]")?.click();
		});
		await flush();
		const nameInput = document.body.querySelector<HTMLInputElement>("[data-local-agent-form-name]")!;
		const commandInput = document.body.querySelector<HTMLInputElement>("[data-local-agent-form-command]")!;
		const argsInput = document.body.querySelector<HTMLInputElement>("[data-local-agent-form-args]")!;
		await act(async () => {
			setInput(nameInput, "Mine");
			setInput(commandInput, "mycli");
			setInput(argsInput, "--flag --other");
		});
		await act(async () => {
			document.body.querySelector<HTMLButtonElement>("[data-local-agent-form-save]")?.click();
		});
		await flush();
		expect(calls).toContain("localAgents.customUpsert");
		const mine = host.querySelector('[data-local-agent-row="custom-mine"]');
		expect(mine !== null).toBe(true);
		expect(mine?.textContent ?? "").toContain("v3.2.1");
	});
});
