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
	document.documentElement.classList.remove("gui-motion-off");
});

async function flush(frames = 4, delayMs = 5): Promise<void> {
	await act(async () => {
		for (let i = 0; i < frames; i++) await Bun.sleep(delayMs);
	});
}

function makeRpc(initialRows: CliUpdateRowView[]) {
	const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
	const rows = initialRows.map(r => ({ ...r }));
	const rpc = {
		request: async (method: string, params: Record<string, unknown> = {}) => {
			calls.push({ method, params });
			if (method === "localAgents.updatesList") return { rows: rows.map(r => ({ ...r })) };
			if (method === "localAgents.updateStart") {
				const target = rows.find(r => r.key === params.key);
				if (!target) return { status: "unavailable" };
				if (target.manual) return { status: "manual" };
				target.state = "updating";
				target.phase = "running";
				target.startedAt = Date.now();
				return { status: "started", row: { ...target } };
			}
			if (method === "localAgents.updateAll") {
				const started = rows.filter(r => !r.manual && r.state === "available");
				for (const item of started) {
					item.state = "updating";
					item.phase = "running";
					item.startedAt = Date.now();
				}
				return { rows: started.map(r => ({ ...r })) };
			}
			if (method === "localAgents.list") return [];
			return {};
		},
		addEventListener: () => () => {},
	} as unknown as RpcClient;
	return { rpc, calls, rows };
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
	it("uses FloatingNoticeCard glass split + icon Button close and animates exit before unmounting", async () => {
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
		expect(host.querySelector(".gui-update-toast-close.gui-pbtn") !== null).toBe(true);

		await act(async () => {
			host.querySelector<HTMLButtonElement>('[data-cli-update-start="claude"]')?.click();
		});
		await flush();
		expect(calls.some(c => c.method === "localAgents.updateStart" && c.params.key === "claude")).toBe(true);

		// Skip on an available toast triggers closing class + inert immediately, then unmounts after exit.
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
		const exiting = skipHost.querySelector<HTMLElement>("[data-cli-update-toast]");
		expect(exiting !== null).toBe(true);
		expect(exiting?.classList.contains("gui-update-toast--closing")).toBe(true);
		expect(exiting?.hasAttribute("inert")).toBe(true);

		await flush(4, 65);
		expect(skipHost.querySelector("[data-cli-update-toast]") === null).toBe(true);
		const saved = JSON.parse(localStorage.getItem("musepi-cli-update-dismissed") ?? "{}") as Record<string, string>;
		expect(saved.codex).toBe("0.150.0");
	});

	it("allows closing active updates into background, revives on updated/failed, and closes terminal cards cleanly", async () => {
		const { rpc, rows } = makeRpc([
			{
				key: "opencode",
				engineId: "opencode",
				name: "OpenCode",
				current: "2.6.7",
				latest: "2.7.0",
				state: "updating",
				phase: "running",
				startedAt: Date.now() - 8_000,
				lastLine: "Downloading @opencode/cli@2.7.0",
				outputTail: ["Resolving @opencode/cli", "Downloading @opencode/cli@2.7.0"],
				command: "opencode upgrade",
				installKind: "self",
			},
		]);
		const host = await mountToast(rpc);
		expect(host.querySelector("[data-cli-update-phase]") !== null).toBe(true);
		expect(host.querySelector("[data-cli-update-elapsed]")?.textContent).toMatch(/^\d+s$/);
		expect(host.querySelector("[data-cli-update-live-log] code")?.textContent).toBe(
			"Downloading @opencode/cli@2.7.0",
		);

		// Expand live output log.
		await act(async () => {
			host.querySelector<HTMLButtonElement>("[data-cli-update-log-toggle]")?.click();
		});
		await flush();
		expect(host.querySelector("[data-cli-update-log-box]")?.textContent).toContain("Resolving @opencode/cli");

		// Close while updating hides to background without persisting skip.
		await act(async () => {
			host.querySelector<HTMLButtonElement>(".gui-update-toast-close")?.click();
		});
		await flush(4, 65);
		expect(host.querySelector("[data-cli-update-toast]") === null).toBe(true);
		expect(localStorage.getItem("musepi-cli-update-dismissed")).toBeNull();

		// Transitioning to failed revives the toast.
		rows[0]!.state = "failed";
		rows[0]!.phase = undefined;
		rows[0]!.reason = "network reset";
		await act(async () => {
			await getLocalAgentUpdatesController(rpc).load({ fresh: false });
		});
		await flush();
		expect(host.querySelector("[data-cli-update-toast]") !== null).toBe(true);
		expect(host.textContent).toContain("network reset");

		// Clicking close on a failed card actually dismisses it from view.
		await act(async () => {
			host.querySelector<HTMLButtonElement>(".gui-update-toast-close")?.click();
		});
		await flush(4, 65);
		expect(host.querySelector("[data-cli-update-toast]") === null).toBe(true);

		// Transitioning to updated revives, and clicking close hides it cleanly too.
		rows[0]!.state = "updated";
		rows[0]!.version = "2.7.0";
		rows[0]!.reason = undefined;
		await act(async () => {
			await getLocalAgentUpdatesController(rpc).load({ fresh: false });
		});
		await flush();
		expect(host.querySelector("[data-cli-update-toast]") !== null).toBe(true);
		await act(async () => {
			host.querySelector<HTMLButtonElement>(".gui-update-toast-close")?.click();
		});
		await flush(4, 65);
		expect(host.querySelector("[data-cli-update-toast]") === null).toBe(true);
	});

	it("renders aggregated multi-agent card, shows queue progress title while updating, and toggles Reveal list", async () => {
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
		expect(host.querySelector(".gui-update-toast-title")?.textContent).toMatch(/1\/2|1 of 2/);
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

	it("renders calm re-check CTA when vendor updater reports update already in progress", async () => {
		const { rpc, calls } = makeRpc([
			{
				key: "antigravity",
				engineId: "antigravity",
				name: "Antigravity",
				current: "1.6.5",
				latest: "1.6.6",
				state: "failed",
				reason: "another update is already in progress; wait a moment and check again",
				outputTail: ["Checking for updates... (current version 1.6.5)", "Error: update already in progress"],
				command: "agy update",
				installKind: "self",
			},
		]);
		const host = await mountToast(rpc);
		expect(host.querySelector(".gui-update-toast-error") === null).toBe(true);
		const recheck = host.querySelector<HTMLButtonElement>('[data-cli-update-recheck="antigravity"]')!;
		expect(recheck !== null).toBe(true);
		await act(async () => {
			recheck.click();
		});
		await flush();
		expect(calls.some(c => c.method === "localAgents.updatesList" && c.params.fresh === true)).toBe(true);
	});
});
