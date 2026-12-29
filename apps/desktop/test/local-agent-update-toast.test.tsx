import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import {
	type CliUpdateRowView,
	getLocalAgentUpdatesController,
} from "@musepi/client-core/src/lib/local-agent-updates-store";
import { LocalAgentUpdateToast } from "@musepi/client-ui-layout/src/client/LocalAgentUpdateToast";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { RpcClient } from "../src/lib/rpc";

const mounted = new Set<Root>();

afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	document.body.innerHTML = "";
	localStorage.removeItem("musepi-cli-update-dismissed");
});

async function flush(frames = 4): Promise<void> {
	await act(async () => {
		for (let i = 0; i < frames; i++) await Bun.sleep(5);
	});
}

function makeRpc(initialRows: CliUpdateRowView[]) {
	const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
	const rows = initialRows.map(r => ({ ...r }));
	const rpc = {
		request: async (method: string, params: Record<string, unknown> = {}) => {
			calls.push({ method, params });
			if (method === "localAgents.updatesList") return { rows };
			if (method === "localAgents.updateStart") {
				const target = rows.find(r => r.key === params.key);
				if (!target) return { status: "unavailable" };
				if (target.manual) return { status: "manual" };
				target.state = "updating";
				return { status: "started", row: { ...target } };
			}
			if (method === "localAgents.updateAll") {
				const started = rows.filter(r => !r.manual && r.state === "available");
				for (const item of started) item.state = "updating";
				return { rows: started.map(r => ({ ...r })) };
			}
			if (method === "localAgents.list") return [];
			return {};
		},
		addEventListener: () => () => {},
	} as unknown as RpcClient;
	return { rpc, calls };
}

async function mountToast(rpc: RpcClient): Promise<HTMLElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	mounted.add(root);
	await act(async () => {
		root.render(<LocalAgentUpdateToast rpc={rpc} autoPoll={false} />);
	});
	await act(async () => {
		await getLocalAgentUpdatesController(rpc).load({ fresh: false });
	});
	await flush();
	return host;
}

describe("LocalAgentUpdateToast", () => {
	it("renders single-agent card on shared glass pane, starts update, and persists skip", async () => {
		const { rpc, calls } = makeRpc([
			{
				key: "claude",
				engineId: "claude",
				name: "Claude Code",
				current: "2.1.340",
				latest: "2.1.358",
				state: "available",
				command: "claude update",
				installKind: "self",
			},
		]);
		const host = await mountToast(rpc);
		expect(host.querySelector(".gui-update-toast-pane.gui-liquid-glass") !== null).toBe(true);
		const text = host.textContent ?? "";
		expect(text).toContain("Claude Code");
		expect(text).toContain("v2.1.340");
		expect(text).toContain("v2.1.358");

		await act(async () => {
			host.querySelector<HTMLButtonElement>('[data-cli-update-start="claude"]')?.click();
		});
		await flush();
		expect(calls.some(c => c.method === "localAgents.updateStart" && c.params.key === "claude")).toBe(true);

		// Skip on a separate available toast persists dismissal.
		const skipSetup = makeRpc([
			{
				key: "codex",
				engineId: "codex",
				name: "Codex",
				current: "0.140.0",
				latest: "0.150.0",
				state: "available",
				command: "codex update",
				installKind: "self",
			},
		]);
		const skipHost = await mountToast(skipSetup.rpc);
		await act(async () => {
			skipHost.querySelector<HTMLButtonElement>('[data-cli-update-skip="codex"]')?.click();
		});
		await flush();
		expect(skipHost.querySelector("[data-cli-update-toast]") === null).toBe(true);
		const saved = JSON.parse(localStorage.getItem("musepi-cli-update-dismissed") ?? "{}") as Record<string, string>;
		expect(saved.codex).toBe("0.150.0");
	});

	it("renders aggregated multi-agent card, toggles Reveal list, and runs Update all", async () => {
		const { rpc, calls } = makeRpc([
			{
				key: "claude",
				engineId: "claude",
				name: "Claude Code",
				current: "2.1.340",
				latest: "2.1.358",
				state: "available",
				command: "claude update",
				installKind: "self",
			},
			{
				key: "opencode",
				engineId: "opencode",
				name: "OpenCode",
				current: "2.4.6",
				latest: "2.5.0",
				state: "available",
				command: "opencode upgrade",
				installKind: "self",
			},
		]);
		const host = await mountToast(rpc);
		expect(host.querySelector("[data-cli-update-all]") !== null).toBe(true);
		expect(host.querySelectorAll("[data-cli-update-item]").length).toBe(2);

		await act(async () => {
			host.querySelector<HTMLButtonElement>("[data-cli-update-toggle]")?.click();
		});
		await flush();
		const collapse = host.querySelector(".gui-collapse");
		expect(collapse?.classList.contains("gui-collapse--open")).toBe(true);

		await act(async () => {
			host.querySelector<HTMLButtonElement>("[data-cli-update-all]")?.click();
		});
		await flush();
		expect(calls.some(c => c.method === "localAgents.updateAll")).toBe(true);
	});

	it("renders manual copy-command affordance instead of Update button", async () => {
		const { rpc } = makeRpc([
			{
				key: "gemini",
				engineId: "gemini",
				name: "Gemini CLI",
				current: "0.10.0",
				latest: "0.11.0",
				state: "available",
				command: "npm install -g @google/gemini-cli@latest",
				manual: true,
				installKind: "manual",
			},
		]);
		const host = await mountToast(rpc);
		expect(host.querySelector('[data-cli-update-copy="gemini"]') !== null).toBe(true);
		expect(host.querySelector('[data-cli-update-start="gemini"]') === null).toBe(true);
	});
});
