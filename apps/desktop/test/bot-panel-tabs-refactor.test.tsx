import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import { ApprovalCard } from "@musepi/client-core/src/components/ApprovalCard";
import { BotActivityPane } from "@musepi/client-ui-agents/src/client/BotActivityPane";
import { BotComputerPane } from "@musepi/client-ui-agents/src/client/BotComputerPane";
import { BotLibraryPane } from "@musepi/client-ui-agents/src/client/BotLibraryPane";
import { BotPermissionPane } from "@musepi/client-ui-agents/src/client/BotPermissionPane";
import type { BotActivityListResult } from "@musepi/pi-wire";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const mounted = new Set<Root>();

async function until(probe: () => boolean, label: string, ticks = 120): Promise<void> {
	for (let index = 0; index < ticks; index++) {
		if (probe()) return;
		await act(async () => {
			await Bun.sleep(10);
		});
	}
	throw new Error(`until(${label}): condition never became true`);
}

afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	document.body.innerHTML = "";
});

async function mount(node: React.ReactNode): Promise<HTMLElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	mounted.add(root);
	await act(async () => {
		root.render(node);
	});
	return host;
}

describe("BotLibraryPane refactor", () => {
	it("shows files under All when bot has files but zero skills, supports clear search, and hides sort on Skills", async () => {
		const rpc = {
			request: async (method: string) => {
				if (method === "memory.workspace") {
					return { supported: true, files: [{ name: "notes.md", mtimeMs: Date.now() }] };
				}
				if (method === "bot.skills") {
					return { approved: [], pending: [] };
				}
				return {};
			},
		} as unknown as RpcClient;

		const host = await mount(<BotLibraryPane rpc={rpc} botId="bot-1" />);
		await until(() => host.querySelector('[data-library-file="notes.md"]') !== null, "notes.md visible under All");
		expect(host.querySelector(".bm-card [data-library-file='notes.md']") !== null).toBe(true);
		expect(host.textContent?.includes(t("agents.botLibraryNoMatch"))).toBe(false);

		const input = host.querySelector<HTMLInputElement>(".bm-library-search input")!;
		await act(async () => {
			Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set?.call(input, "missing-item");
			input.focus();
			for (const type of ["keydown", "keypress", "input", "keyup"] as const) {
				input.dispatchEvent(new window.KeyboardEvent(type, { bubbles: true, key: "m" }));
			}
		});
		await until(() => host.querySelector(".bm-library-search-clear") !== null, "clear button appears");
		expect(host.textContent?.includes(t("agents.botLibraryNoMatch"))).toBe(true);

		await act(async () => {
			host.querySelector<HTMLButtonElement>(".bm-library-search-clear")?.click();
		});
		await until(() => host.querySelector('[data-library-file="notes.md"]') !== null, "clear restores notes.md");

		expect(host.querySelector("[data-library-sort]") !== null).toBe(true);
		await act(async () => {
			host.querySelector<HTMLButtonElement>('[data-library-chip="skills"]')?.click();
		});
		expect(host.querySelector("[data-library-sort]") === null).toBe(true);
	});
});

describe("BotActivityPane refactor", () => {
	it("fetches only once on mount, shows helper cap only when relevant, and marks clickable rows", async () => {
		let listCalls = 0;
		const payload: BotActivityListResult = {
			running: [],
			items: [
				{
					id: "turn:1",
					botId: "bot-1",
					kind: "turn",
					status: "completed",
					title: "Clickable turn",
					summary: "Has target",
					timestamp: Date.now(),
					target: { type: "turn", sessionId: "s1", entryId: "e1" },
				},
				{
					id: "channel:1",
					botId: "bot-1",
					kind: "channel",
					status: "completed",
					title: "Readonly event",
					summary: "No target",
					timestamp: Date.now() - 1000,
				},
			],
		};
		const rpc = {
			request: async (method: string) => {
				if (method === "bot.activity.list") {
					listCalls += 1;
					return payload;
				}
				return {};
			},
			addEventListener: () => () => {},
		} as unknown as RpcClient;

		const host = await mount(<BotActivityPane rpc={rpc} botId="bot-1" />);
		await until(() => host.querySelector('[data-activity-id="turn:1"]') !== null, "activity rows rendered");
		await act(async () => {
			await Bun.sleep(40);
		});

		expect(listCalls).toBe(1);
		expect(host.querySelector(".bm-activity-cap") === null).toBe(true);
		expect(
			host.querySelector('[data-activity-id="turn:1"] .bm-activity-row-hit')?.hasAttribute("data-clickable"),
		).toBe(true);
		expect(
			host.querySelector('[data-activity-id="channel:1"] .bm-activity-row-hit')?.hasAttribute("data-clickable"),
		).toBe(false);

		const tabs = Array.from(host.querySelectorAll<HTMLButtonElement>(".bm-activity-filter"));
		await act(async () => {
			tabs[1]?.click();
		});
		await until(() => host.querySelector(".bm-activity-cap") !== null, "helper cap visible on helper filter");
	});
});

describe("BotPermissionPane refactor", () => {
	it("shows retryable error state when approval.audit fails and recovers on retry", async () => {
		let shouldFail = true;
		const rpc = {
			request: async (method: string) => {
				if (method === "bot.grants") return { grants: [] };
				if (method === "approval.audit") {
					if (shouldFail) throw new Error("audit offline");
					return {
						records: [
							{
								id: "aud-1",
								tool: "bash",
								at: Date.now() - 120_000,
								outcome: "allowed-once",
								reasonCode: "user",
								reason: "Approved",
							},
						],
					};
				}
				return {};
			},
		} as unknown as RpcClient;

		const host = await mount(<BotPermissionPane rpc={rpc} botId="bot-1" value={undefined} onChange={() => {}} />);
		await until(() => host.querySelector("[data-audit-error]") !== null, "audit error shown");
		expect(host.textContent?.includes(t("agents.botManagePermissionAuditError"))).toBe(true);

		shouldFail = false;
		await act(async () => {
			host.querySelector<HTMLButtonElement>("[data-audit-error] button")?.click();
		});
		await until(() => host.querySelector('.bm-card [data-outcome="allowed-once"]') !== null, "audit recovered");
	});

	it("renders expired audit outcomes and manages global Allow/Block tool rules", async () => {
		let rules: Array<{ tool: string; policy: "allow" | "prompt" | "deny" }> = [{ tool: "bash", policy: "deny" }];
		const calls: Array<{ method: string; params: unknown }> = [];
		const rpc = {
			request: async (method: string, params?: unknown) => {
				calls.push({ method, params });
				if (method === "bot.grants") return { grants: [] };
				if (method === "approval.audit") {
					return {
						records: [
							{
								id: "aud-exp-1",
								tool: "bash",
								at: Date.now() - 60_000,
								outcome: "expired",
								reasonCode: "unattended-expired",
								reason: "Expired",
							},
						],
					};
				}
				if (method === "approval.rules.list") return { mode: "write", entries: rules };
				if (method === "approval.rules.set") {
					const p = params as { tool: string; policy: "allow" | "prompt" | "deny" };
					rules = [...rules.filter(r => r.tool !== p.tool), { tool: p.tool, policy: p.policy }].sort((a, b) =>
						a.tool.localeCompare(b.tool),
					);
					return { ok: true, mode: "write", entries: rules };
				}
				if (method === "approval.rules.remove") {
					const p = params as { tool: string };
					rules = rules.filter(r => r.tool !== p.tool);
					return { ok: true, removed: true, mode: "write", entries: rules };
				}
				if (method === "approval.rules.preview") {
					const p = params as { tool: string };
					const matched = rules.find(r => r.tool === p.tool);
					return {
						tool: p.tool,
						mode: "write",
						resolved: matched
							? { policy: matched.policy, tier: "exec", override: false, source: "user", policyKey: p.tool }
							: { policy: "prompt", tier: "exec", override: false, source: "mode" },
					};
				}
				return {};
			},
		} as unknown as RpcClient;

		const host = await mount(<BotPermissionPane rpc={rpc} botId="bot-1" value={undefined} onChange={() => {}} />);
		await until(() => host.querySelector('[data-outcome="expired"]') !== null, "expired audit row rendered");
		expect(host.querySelector('[data-outcome="expired"]')?.textContent).toContain(
			t("agents.botManagePermissionOutcomeExpired"),
		);
		await until(() => host.querySelector('[data-global-rule="bash"]') !== null, "initial global rule rendered");

		const input = host.querySelector<HTMLInputElement>("[data-rule-tool-input]");
		expect(input !== null).toBe(true);
		await act(async () => {
			Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set?.call(input, "write");
			input!.focus();
			for (const type of ["keydown", "keypress", "input", "keyup"] as const) {
				input!.dispatchEvent(new window.KeyboardEvent(type, { bubbles: true, key: "e" }));
			}
		});
		await until(
			() => host.querySelector('[data-rule-preview][data-preview-policy="prompt"]') !== null,
			"rule preview shown before adding",
		);
		await act(async () => {
			host
				.querySelector<HTMLFormElement>(".bm-rules-add")
				?.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
		});
		await until(() => host.querySelector('[data-global-rule="write"]') !== null, "added write rule");

		await act(async () => {
			host.querySelector<HTMLButtonElement>('[data-rule-remove="bash"]')?.click();
		});
		await until(() => host.querySelector('[data-global-rule="bash"]') === null, "removed bash rule");
		expect(calls.some(c => c.method === "approval.rules.set")).toBe(true);
		expect(calls.some(c => c.method === "approval.rules.remove")).toBe(true);
	});
});

describe("ApprovalCard countdown and onceOnly safety ceiling", () => {
	it("shows unattended origin badge and urgent countdown pill when expiresAt is within 5m", async () => {
		const host = await mount(
			<ApprovalCard
				requestId="req-1"
				tool="bash"
				prompt="Allow tool: bash\nCommand: ls"
				runOrigin="routine"
				expiresAt={Date.now() + 90_000}
				onDecide={() => {}}
				onAllowForSession={() => {}}
				onAlwaysAllow={() => {}}
				alwaysAllow={{ dirs: ["/tmp"], scope: "bot" }}
			/>,
		);
		const origin = host.querySelector('[data-approval-origin="routine"]');
		expect(origin?.textContent).toBe(t("settings.approvalOriginRoutine"));
		const countdown = host.querySelector("[data-approval-countdown]");
		expect(countdown !== null).toBe(true);
		expect(countdown?.getAttribute("data-urgent")).toBe("true");
		expect(host.textContent).toContain(t("settings.approveForSession"));
		expect(host.textContent).toContain(t("settings.approveAlways"));
	});

	it("hides session and always-allow actions and shows one-time notice when onceOnly is true", async () => {
		const host = await mount(
			<ApprovalCard
				requestId="req-2"
				tool="bash"
				prompt="Allow tool: bash\nCommand: rm -rf /tmp/x"
				onceOnly={true}
				onDecide={() => {}}
				onAllowForSession={() => {}}
				onAlwaysAllow={() => {}}
				alwaysAllow={{ dirs: ["/tmp"], scope: "bot" }}
			/>,
		);
		expect(host.querySelector("[data-approval-once-only]")?.textContent).toBe(t("settings.approvalOnceOnlyNotice"));
		expect(host.textContent).not.toContain(t("settings.approveForSession"));
		expect(host.textContent).not.toContain(t("settings.approveAlways"));
		expect(host.textContent).toContain(t("settings.approve"));
		expect(host.textContent).toContain(t("settings.deny"));
	});
});

describe("BotComputerPane refactor", () => {
	it("renders Switch control inside card and nests status row in preview section", async () => {
		const toggled: boolean[] = [];
		const rpc = {
			request: async (method: string) => {
				if (method === "computer.capabilities") return { capture: true, ax: true, input: true };
				if (method === "session.modes") return { computerEnabled: false };
				return {};
			},
		} as unknown as RpcClient;

		const host = await mount(
			<BotComputerPane rpc={rpc} sessionId="s1" enabled={false} onToggle={next => toggled.push(next)} />,
		);
		await until(
			() => host.querySelector('.bm-card [role="switch"][data-bot-computer-toggle]') !== null,
			"computer switch inside card",
		);
		expect(host.querySelector('[data-computer-section="preview"] [data-computer-status]') !== null).toBe(true);

		await act(async () => {
			host.querySelector<HTMLButtonElement>("[data-bot-computer-toggle]")?.click();
		});
		expect(toggled).toEqual([true]);
	});
});
