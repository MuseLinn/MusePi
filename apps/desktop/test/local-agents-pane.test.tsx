import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { RpcClient } from "../src/lib/rpc";
import { LocalAgentsPane } from "../src/plugins/ui-settings-models/local-agents";

/**
 * The Local agents settings pane: detected rows render name/version/sign-in
 * state; the custom form saves through localAgents.customUpsert and the
 * row then shows the merged detection. All RPC is faked.
 */

const mounted = new Set<Root>();

afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	document.body.innerHTML = "";
});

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
		},
		{ id: "agy", name: "Antigravity", kind: "acp", signedIn: null, drivable: true },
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
	await act(async () => {});
	return container;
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
	it("renders detected rows with version and sign-in state", async () => {
		const { rpc } = fakeRpc();
		const host = await mount(rpc);
		const rows = host.querySelectorAll("[data-local-agent-row]");
		expect([...rows].map(row => row.getAttribute("data-local-agent-row"))).toEqual(["claude", "codex", "agy"]);
		const text = host.textContent ?? "";
		expect(text).toContain("2.1.340");
		expect(text).toContain("Claude Code");
		// Kind + driver-availability are spelled per row from the list row.
		expect(text).toContain("Codex");
		expect(text).toContain("Driver available");
		expect(text).toContain("No driver yet");
		// Account subtitle (email · plan) renders when the daemon vouches.
		expect(text).toContain("2316171020@qq.com · Free");
		// A signed-in guided engine offers re-login, not just sign-in.
		expect(host.querySelector("[data-local-agent-guided-relogin='claude']") !== null).toBe(true);
		expect(host.querySelector("[data-local-agent-refresh]") !== null).toBe(true);
	});

	it("renders model enumeration as a compact count and drops the retired detection-only copy", async () => {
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
				return {};
			},
		} as unknown as RpcClient;
		const host = await mount(rpc);
		const row = host.querySelector('[data-local-agent-row="opencode"]');
		expect(row?.getAttribute("data-state")).toBe("ok");
		expect(row?.textContent ?? "").toContain("3 models");
		const text = host.textContent ?? "";
		expect(text).not.toContain("Detection only");
		expect(text).not.toContain("本期只做检测");
	});

	it("saves a custom agent and shows its detected row", async () => {
		const { rpc, calls } = fakeRpc();
		const host = await mount(rpc);
		await act(async () => {
			host.querySelector<HTMLButtonElement>("[data-local-agent-add]")?.click();
		});
		const nameInput = host.querySelector<HTMLInputElement>("[data-local-agent-form-name]")!;
		const commandInput = host.querySelector<HTMLInputElement>("[data-local-agent-form-command]")!;
		const argsInput = host.querySelector<HTMLInputElement>("[data-local-agent-form-args]")!;
		await act(async () => {
			setInput(nameInput, "Mine");
			setInput(commandInput, "mycli");
			setInput(argsInput, "--flag --other");
		});
		await act(async () => {
			host.querySelector<HTMLButtonElement>("[data-local-agent-form-save]")?.click();
		});
		expect(calls).toContain("localAgents.customUpsert");
		const mine = host.querySelector('[data-local-agent-row="custom-mine"]');
		expect(mine !== null).toBe(true);
		expect(mine?.textContent ?? "").toContain("3.2.1");
	});
});
