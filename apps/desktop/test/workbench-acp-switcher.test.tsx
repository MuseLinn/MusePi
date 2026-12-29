import "./happy-dom-shim";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "bun:test";
import { getLocaleSnapshot, setLocale } from "@musepi/client-core";
import { PromptProvider } from "@musepi/client-core/src/lib/prompt-dialog";
import type { BotIdentity } from "@musepi/pi-coding-agent/bots/store";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
	type LocalAgentProbeResult,
	type SessionEngineResponse,
	WorkbenchEngineSwitcher,
} from "../src/components/composer/WorkbenchEngineSwitcher";
import { WorkbenchLocalModelCapsule } from "../src/components/composer/WorkbenchLocalModelCapsule";
import type { RpcClient } from "../src/lib/rpc";
import { BotSettingsDialog } from "../src/plugins/bot-lane/settings";
import { ACP_QUICK_PRESETS, LocalAgentsPane } from "../src/plugins/ui-settings-models/local-agents";

const previousLocale = getLocaleSnapshot();
const roots = new Set<Root>();

beforeEach(() => {
	setLocale("en-US");
});

afterEach(async () => {
	for (const root of roots) await act(async () => root.unmount());
	roots.clear();
	document.body.innerHTML = "";
	window.localStorage.removeItem("musepi-gui-local-agents-cache-v1");
});

afterAll(() => {
	setLocale(previousLocale);
});

async function flush(frames = 4): Promise<void> {
	await act(async () => {
		for (let i = 0; i < frames; i++) await Bun.sleep(10);
	});
}

async function mount(node: React.ReactNode): Promise<HTMLElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	roots.add(root);
	await act(async () => {
		root.render(node);
	});
	await flush();
	return host;
}

describe("WorkbenchEngineSwitcher", () => {
	function makeWorkbenchRpc(initialEngine = "native") {
		let currentEngine = initialEngine;
		let currentLocalAgent: SessionEngineResponse["localAgent"] = null;
		const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
		const listeners = new Set<(event: unknown) => void>();

		const rows = [
			{
				id: "opencode",
				name: "OpenCode",
				kind: "acp",
				command: "/usr/local/bin/opencode",
				version: "2.4.6",
				detected: true,
				signedIn: true,
				loginState: true,
				drivable: true,
				models: ["m-fast", "m-pro"],
			},
			{
				id: "antigravity",
				name: "Antigravity",
				kind: "acp",
				command: "/usr/local/bin/agy",
				version: "1.5.25",
				detected: true,
				signedIn: true,
				loginState: true,
				drivable: true,
			},
			{
				id: "antigravity@work",
				name: "Antigravity",
				kind: "acp",
				command: "/usr/local/bin/agy",
				version: "1.5.25",
				detected: true,
				signedIn: true,
				loginState: true,
				drivable: true,
				profileId: "work",
				profileName: "Work",
			},
			{
				id: "codex",
				name: "Codex",
				kind: "codex",
				command: "/usr/local/bin/codex",
				version: "0.9.1",
				detected: true,
				signedIn: true,
				loginState: true,
				drivable: true,
			},
			{
				id: "claude",
				name: "Claude Code",
				kind: "claude",
				command: "/usr/local/bin/claude",
				version: "2.1.340",
				detected: true,
				signedIn: false,
				loginState: false,
				drivable: true,
			},
			{
				id: "goose",
				name: "Goose",
				kind: "acp",
				detected: false,
				signedIn: null,
				loginState: null,
				drivable: true,
			},
		];

		const rpc = {
			request: async (method: string, params: Record<string, unknown> = {}) => {
				calls.push({ method, params });
				if (method === "localAgents.list" || method === "localAgents.refresh") return rows;
				if (method === "session.getEngine") {
					return {
						ok: true,
						sessionId: String(params.sessionId ?? "sess-1"),
						engine: currentEngine,
						localAgent: currentLocalAgent,
					} satisfies SessionEngineResponse;
				}
				if (method === "session.setEngine") {
					const next = String(params.engine ?? "native");
					currentEngine = next;
					if (next === "native") {
						currentLocalAgent = null;
					} else {
						const bindingId = next.replace(/^local:/, "").split("/")[0] ?? "";
						const matched = rows.find(row => row.id === bindingId);
						currentLocalAgent = {
							route: next,
							engineId: bindingId.split("@")[0] ?? bindingId,
							bindingId,
							name: matched?.profileName
								? `${matched.name} (${matched.profileName})`
								: (matched?.name ?? bindingId),
							kind: matched?.kind === "codex" || matched?.kind === "claude" ? matched.kind : "acp",
							driver: matched?.kind === "acp" ? "acp" : "native",
							...(matched?.profileId ? { profileId: matched.profileId } : {}),
							...(matched?.profileName ? { profileName: matched.profileName } : {}),
							capabilities: {
								streaming: true,
								tools: true,
								mcp: matched?.kind === "acp",
								models: true,
								modes: matched?.kind === "acp",
								effort: matched?.kind === "acp",
							},
							connected: true,
						};
					}
					return {
						ok: true,
						sessionId: String(params.sessionId ?? "sess-1"),
						engine: currentEngine,
						localAgent: currentLocalAgent,
					} satisfies SessionEngineResponse;
				}
				return {};
			},
			addEventListener: (listener: (event: unknown) => void) => {
				listeners.add(listener);
				return () => listeners.delete(listener);
			},
		} as unknown as RpcClient;

		return {
			rpc,
			calls,
			emit: (event: unknown) => {
				for (const listener of listeners) listener(event);
			},
		};
	}

	it("switches cleanly between MusePi Native, ACP runtime, named profile, and back to Native", async () => {
		const { rpc, calls } = makeWorkbenchRpc("native");
		const changes: string[] = [];
		const host = await mount(
			<WorkbenchEngineSwitcher rpc={rpc} sessionId="sess-wb-1" onEngineChange={next => changes.push(next.engine)} />,
		);

		const trigger = host.querySelector<HTMLButtonElement>("[data-workbench-engine-trigger]");
		expect(trigger !== null).toBe(true);
		expect(trigger?.getAttribute("data-runtime")).toBe("native");
		expect(trigger?.getAttribute("aria-label") ?? "").toContain("Native");

		// Open switcher popover
		await act(async () => {
			trigger?.click();
		});
		await flush();

		const popover = document.body.querySelector("[data-workbench-engine-popover]");
		expect(popover !== null).toBe(true);

		// Verify capability chips reflect real driver capabilities (MCP active for ACP, muted for Codex)
		const opencodeCaps = popover?.querySelector("[data-workbench-engine-caps='opencode']");
		expect(opencodeCaps?.textContent ?? "").toContain("Tools");
		expect(opencodeCaps?.textContent ?? "").toContain("MCP");
		expect(opencodeCaps?.textContent ?? "").toContain("Models");
		expect(opencodeCaps?.textContent ?? "").toContain("Streaming");
		const codexMcpChip = [
			...(popover?.querySelectorAll("[data-workbench-engine-caps='codex'] .gui-acp-cap-chip") ?? []),
		].find(chip => chip.textContent === "MCP");
		expect(codexMcpChip?.getAttribute("data-tone")).toBe("muted");

		// Switch Native -> OpenCode (ACP)
		const opencodeOption = popover?.querySelector<HTMLButtonElement>(
			"[data-workbench-engine-option='local:opencode']",
		);
		expect(opencodeOption !== null).toBe(true);
		await act(async () => {
			opencodeOption?.click();
		});
		await flush();

		expect(calls.some(c => c.method === "session.setEngine" && c.params.engine === "local:opencode")).toBe(true);
		expect(trigger?.getAttribute("data-runtime")).toBe("local");
		expect(trigger?.getAttribute("data-engine")).toBe("local:opencode");
		expect(trigger?.getAttribute("aria-label") ?? "").toContain("OpenCode");
		expect(host.querySelector("[data-workbench-engine-dot='ok']") !== null).toBe(true);

		// Re-open and pick named profile (antigravity@work)
		await act(async () => {
			trigger?.click();
		});
		await flush();
		const workProfileBtn = document.body.querySelector<HTMLButtonElement>(
			"[data-workbench-engine-profile='antigravity@work']",
		);
		expect(workProfileBtn !== null).toBe(true);
		await act(async () => {
			workProfileBtn?.click();
		});
		await flush();

		expect(calls.some(c => c.method === "session.setEngine" && c.params.engine === "local:antigravity@work")).toBe(
			true,
		);
		expect(trigger?.getAttribute("aria-label") ?? "").toContain("Antigravity (Work)");

		// Re-open and switch back to Native
		await act(async () => {
			trigger?.click();
		});
		await flush();
		const nativeBtn = document.body.querySelector<HTMLButtonElement>("[data-workbench-engine-option='native']");
		await act(async () => {
			nativeBtn?.click();
		});
		await flush();

		expect(trigger?.getAttribute("data-runtime")).toBe("native");
		expect(changes).toEqual(["local:opencode", "local:antigravity@work", "native"]);
	});

	it("disables unavailable runtimes with explicit guidance and opens Settings -> Local Agents", async () => {
		const { rpc } = makeWorkbenchRpc("native");
		let settingsOpened = 0;
		const host = await mount(
			<WorkbenchEngineSwitcher
				rpc={rpc}
				sessionId="sess-wb-2"
				onOpenLocalSettings={() => {
					settingsOpened += 1;
				}}
			/>,
		);

		await act(async () => {
			host.querySelector<HTMLButtonElement>("[data-workbench-engine-trigger]")?.click();
		});
		await flush();

		// Goose (not installed) is disabled with explanation
		const gooseBtn = document.body.querySelector<HTMLButtonElement>("[data-workbench-engine-option='local:goose']");
		expect(gooseBtn?.disabled).toBe(true);
		const gooseReason = document.body.querySelector("[data-workbench-engine-unavailable='goose']");
		expect(gooseReason?.textContent ?? "").toContain("not installed");

		// Claude (not signed in) is disabled with sign-in guidance
		const claudeBtn = document.body.querySelector<HTMLButtonElement>("[data-workbench-engine-option='local:claude']");
		expect(claudeBtn?.disabled).toBe(true);
		const claudeReason = document.body.querySelector("[data-workbench-engine-unavailable='claude']");
		expect(claudeReason?.textContent ?? "").toContain("Sign in required");

		// Clicking direct settings link triggers Settings -> Local Agents navigation
		const settingsLink = document.body.querySelector<HTMLButtonElement>(
			"[data-workbench-engine-open-settings='claude']",
		);
		expect(settingsLink !== null).toBe(true);
		await act(async () => {
			settingsLink?.click();
		});
		expect(settingsOpened).toBe(1);
	});

	it("updates trigger live when a session-engine stream envelope arrives", async () => {
		const { rpc, emit } = makeWorkbenchRpc("native");
		const host = await mount(<WorkbenchEngineSwitcher rpc={rpc} sessionId="sess-live" />);
		const trigger = host.querySelector<HTMLButtonElement>("[data-workbench-engine-trigger]");
		expect(trigger?.getAttribute("data-runtime")).toBe("native");

		await act(async () => {
			emit({
				kind: "session-engine",
				seq: 0,
				payload: {
					sessionId: "sess-live",
					engine: "local:opencode",
					localAgent: {
						route: "local:opencode",
						engineId: "opencode",
						bindingId: "opencode",
						name: "OpenCode",
						kind: "acp",
						driver: "acp",
						capabilities: { streaming: true, tools: true, mcp: true, models: true, modes: true, effort: true },
						connected: true,
					},
				},
			});
		});

		expect(trigger?.getAttribute("data-runtime")).toBe("local");
		expect(trigger?.getAttribute("aria-label") ?? "").toContain("OpenCode");
	});
});

describe("BotSettingsDialog ACP parity", () => {
	function makeBotSettingsRpc(probeResponse?: LocalAgentProbeResult) {
		const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
		const localRows = [
			{
				id: "opencode",
				name: "OpenCode",
				kind: "acp",
				command: "/bin/opencode",
				detected: true,
				loginState: true,
				signedIn: true,
				drivable: true,
			},
			{
				id: "antigravity",
				name: "Antigravity",
				kind: "acp",
				command: "/bin/agy",
				detected: true,
				loginState: true,
				signedIn: true,
				drivable: true,
			},
			{
				id: "antigravity@work",
				name: "Antigravity",
				kind: "acp",
				command: "/bin/agy",
				detected: true,
				loginState: true,
				signedIn: true,
				drivable: true,
				profileId: "work",
				profileName: "Work",
			},
			{
				id: "codex",
				name: "Codex",
				kind: "codex",
				command: "/bin/codex",
				detected: true,
				loginState: true,
				signedIn: true,
				drivable: true,
			},
		];
		const rpc = {
			request: async (method: string, params: Record<string, unknown> = {}) => {
				calls.push({ method, params });
				switch (method) {
					case "localAgents.list":
					case "localAgents.refresh":
						return localRows;
					case "localAgents.probe":
						return (
							probeResponse ?? {
								ok: true,
								engineId: String(params.id ?? "opencode"),
								kind: "acp",
								protocolVersion: 1,
								latencyMs: 38,
								capabilities: {
									streaming: true,
									tools: true,
									mcp: true,
									models: true,
									modes: true,
									effort: true,
									loadSession: true,
								},
							}
						);
					case "models.listAvailable":
						return [{ id: "gpt-5.2", name: "GPT-5.2", provider: "openai", providerLabel: "OpenAI" }];
					case "presets.list":
						return { modes: [{ id: "default", label: "Default" }] };
					case "settings.get":
						return { modelRoles: {} };
					case "bot.persona":
						return { identity: "", soul: "", user: "" };
					case "cron.list":
						return { tasks: [] };
					case "memory.workspace":
						return { supported: true, root: "", slug: "", workspaces: [], files: [] };
					case "bot.avatarRead":
						return { dataUrl: null };
					default:
						return {};
				}
			},
			addEventListener: () => () => {},
		} as unknown as RpcClient;
		return { rpc, calls };
	}

	it("surfaces ACP capability banner, disables native-only codeMode/computerLevel, and runs handshake probe", async () => {
		const { rpc, calls } = makeBotSettingsRpc();
		const bot: BotIdentity = {
			id: "bot-acp",
			name: "ACP Coder",
			engine: "local:opencode",
		};
		await mount(
			<PromptProvider>
				<BotSettingsDialog rpc={rpc} bot={bot} open onClose={() => {}} />
			</PromptProvider>,
		);

		const banner = document.body.querySelector("[data-bot-acp-banner='opencode']");
		expect(banner !== null).toBe(true);
		expect(banner?.querySelector("[data-bot-acp-mcp-chip='active']") !== null).toBe(true);
		expect(banner?.querySelector("[data-bot-acp-mcp-note]")?.textContent ?? "").toContain(
			"Loopback MCP bridge active",
		);
		expect(banner?.querySelector("[data-bot-acp-permission-note]")?.textContent ?? "").toContain(
			"ACP permission bridge",
		);

		// Native-only Code Mode and Desktop Control are explicitly marked & disabled (no silent no-op)
		expect(document.body.querySelector("[data-bot-acp-codemode-delegated]") !== null).toBe(true);
		expect(document.body.querySelector("[data-bot-acp-control-disabled]") !== null).toBe(true);
		const codeModeTrigger = document.body.querySelector<HTMLButtonElement>("[data-bot-picker='codeMode']");
		const controlTrigger = document.body.querySelector<HTMLButtonElement>("[data-bot-picker='computerLevel']");
		expect(codeModeTrigger?.disabled).toBe(true);
		expect(controlTrigger?.disabled).toBe(true);

		// Run live handshake probe from Bot settings banner
		const probeBtn = document.body.querySelector<HTMLButtonElement>("[data-bot-acp-probe='opencode']");
		expect(probeBtn !== null).toBe(true);
		await act(async () => {
			probeBtn?.click();
		});
		await flush();

		expect(calls.some(c => c.method === "localAgents.probe" && c.params.id === "opencode")).toBe(true);
		const probeStrip = document.body.querySelector("[data-local-agent-probe-result='opencode']");
		expect(probeStrip !== null).toBe(true);
		expect(probeStrip?.textContent ?? "").toContain("38 ms");
		expect(probeStrip?.textContent ?? "").toContain("Protocol v1");
	});

	it("accurately reflects inactive MCP bridge for native Codex driver and exposes profile selector for profiled engines", async () => {
		const { rpc } = makeBotSettingsRpc();
		const codexBot: BotIdentity = {
			id: "bot-codex",
			name: "Codex Helper",
			engine: "local:codex",
		};
		await mount(
			<PromptProvider>
				<BotSettingsDialog rpc={rpc} bot={codexBot} open onClose={() => {}} />
			</PromptProvider>,
		);

		const codexBanner = document.body.querySelector("[data-bot-acp-banner='codex']");
		expect(codexBanner !== null).toBe(true);
		expect(codexBanner?.querySelector("[data-bot-acp-mcp-chip='inactive']") !== null).toBe(true);
		expect(codexBanner?.querySelector("[data-bot-acp-mcp-note]")?.textContent ?? "").toContain(
			"MCP bridge unavailable on native Codex/Claude drivers",
		);

		// Unmount & verify sibling profile selector appears for antigravity
		for (const root of roots) await act(async () => root.unmount());
		roots.clear();
		document.body.innerHTML = "";

		const profiledBot: BotIdentity = {
			id: "bot-agy",
			name: "AGY Work",
			engine: "local:antigravity@work",
		};
		await mount(
			<PromptProvider>
				<BotSettingsDialog rpc={rpc} bot={profiledBot} open onClose={() => {}} />
			</PromptProvider>,
		);
		expect(document.body.querySelector("[data-bot-acp-profile-select]") !== null).toBe(true);
	});
});

describe("LocalAgentsPane quick presets & handshake diagnostics", () => {
	function makeLocalAgentsRpc(probeHandler?: (params: Record<string, unknown>) => LocalAgentProbeResult) {
		const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
		let custom: Array<{ id: string; name: string; command: string; args: string[]; kind: string }> = [];
		const rows = [
			{
				id: "opencode",
				name: "OpenCode",
				kind: "acp",
				command: "/usr/local/bin/opencode",
				version: "2.4.6",
				signedIn: true,
				drivable: true,
			},
			{
				id: "missing-cli",
				name: "Missing CLI",
				kind: "acp",
				signedIn: null,
				drivable: true,
			},
		];
		const rpc = {
			request: async (method: string, params: Record<string, unknown> = {}) => {
				calls.push({ method, params });
				if (method === "localAgents.list" || method === "localAgents.refresh") return rows;
				if (method === "localAgents.customList") return custom;
				if (method === "localAgents.customUpsert") {
					const entry = params.entry as { name: string; command: string; args: string[]; kind: string };
					const saved = { id: `custom-${entry.command}`, ...entry };
					custom = [saved];
					return { entry: saved, list: custom };
				}
				if (method === "localAgents.probe") {
					if (probeHandler) return probeHandler(params);
					return {
						ok: true,
						engineId: String(params.id ?? "opencode"),
						kind: "acp",
						protocolVersion: 1,
						agentInfo: { name: "OpenCode", version: "2.4.6" },
						capabilities: {
							streaming: true,
							tools: true,
							mcp: true,
							models: true,
							modes: true,
							effort: true,
							loadSession: false,
						},
						latencyMs: 42,
					} satisfies LocalAgentProbeResult;
				}
				return {};
			},
			addEventListener: () => () => {},
		} as unknown as RpcClient;
		return { rpc, calls };
	}

	it("pre-fills custom registration form in one click from Quick Presets and saves cleanly", async () => {
		window.localStorage.removeItem("musepi-gui-local-agents-cache-v1");
		const { rpc, calls } = makeLocalAgentsRpc();
		const host = await mount(<LocalAgentsPane rpc={rpc} initialView="custom" />);

		expect(ACP_QUICK_PRESETS.length).toBeGreaterThanOrEqual(4);
		const goosePreset = host.querySelector<HTMLButtonElement>("[data-local-agent-preset='goose']");
		expect(goosePreset !== null).toBe(true);

		await act(async () => {
			goosePreset?.click();
		});
		await flush();

		const nameInput = document.body.querySelector<HTMLInputElement>("[data-local-agent-form-name]");
		const commandInput = document.body.querySelector<HTMLInputElement>("[data-local-agent-form-command]");
		const argsInput = document.body.querySelector<HTMLInputElement>("[data-local-agent-form-args]");
		expect(nameInput?.value).toBe("Goose");
		expect(commandInput?.value).toBe("goose");
		expect(argsInput?.value).toBe("acp");

		await act(async () => {
			document.body.querySelector<HTMLButtonElement>("[data-local-agent-form-save]")?.click();
		});
		await flush();

		const upsert = calls.find(c => c.method === "localAgents.customUpsert");
		expect(upsert !== undefined).toBe(true);
		expect((upsert?.params.entry as { command?: string; args?: string[]; kind?: string })?.command).toBe("goose");
		expect((upsert?.params.entry as { args?: string[] })?.args).toEqual(["acp"]);
		expect((upsert?.params.entry as { kind?: string })?.kind).toBe("acp");
	});

	it("runs localAgents.probe handshake diagnostics from overflow menu and omits dead probe buttons on uninstalled cards", async () => {
		window.localStorage.removeItem("musepi-gui-local-agents-cache-v1");
		const { rpc, calls } = makeLocalAgentsRpc();
		const host = await mount(<LocalAgentsPane rpc={rpc} />);

		// Missing binary lives in Explore without a dead Test connection button.
		const exploreTab = [...host.querySelectorAll<HTMLButtonElement>(".gui-seg-item")].find(el =>
			/Explore|发现|探索安装/.test(el.textContent ?? ""),
		);
		await act(async () => {
			exploreTab?.click();
		});
		await flush();
		expect(host.querySelector("[data-local-agent-row='missing-cli']") !== null).toBe(true);
		expect(host.querySelector("[data-local-agent-probe='missing-cli']") === null).toBe(true);

		const installedTab = [...host.querySelectorAll<HTMLButtonElement>(".gui-seg-item")].find(el =>
			/Installed|已安装/.test(el.textContent ?? ""),
		);
		await act(async () => {
			installedTab?.click();
		});
		await flush();

		// Detected engine runs probe from its `···` overflow menu.
		await act(async () => {
			host.querySelector<HTMLButtonElement>("[data-local-agent-more='opencode']")?.click();
		});
		await flush();
		const probeBtn = document.body.querySelector<HTMLButtonElement>("[data-local-agent-probe='opencode']");
		expect(probeBtn !== null).toBe(true);
		expect(probeBtn?.disabled).toBe(false);
		await act(async () => {
			probeBtn?.click();
		});
		await flush();

		expect(calls.some(c => c.method === "localAgents.probe" && c.params.id === "opencode")).toBe(true);
		const result = host.querySelector("[data-local-agent-probe-result='opencode']");
		expect(result !== null).toBe(true);
		expect(result?.getAttribute("data-ok")).toBe("true");
		expect(result?.textContent ?? "").toContain("42 ms");
		expect(result?.textContent ?? "").toContain("Protocol v1");
		expect(result?.textContent ?? "").toContain("MCP");
		expect(result?.textContent ?? "").toContain("Tools");
		expect(result?.textContent ?? "").toContain("Streaming");

		// Failure path renders structured error message
		for (const root of roots) await act(async () => root.unmount());
		roots.clear();
		document.body.innerHTML = "";
		window.localStorage.removeItem("musepi-gui-local-agents-cache-v1");

		const failing = makeLocalAgentsRpc(() => ({
			ok: false,
			engineId: "opencode",
			kind: "acp",
			latencyMs: 5012,
			error: "handshake timed out after 5000ms",
		}));
		const failHost = await mount(<LocalAgentsPane rpc={failing.rpc} />);
		await act(async () => {
			failHost.querySelector<HTMLButtonElement>("[data-local-agent-more='opencode']")?.click();
		});
		await flush();
		await act(async () => {
			document.body.querySelector<HTMLButtonElement>("[data-local-agent-probe='opencode']")?.click();
		});
		await flush();

		const failResult = failHost.querySelector("[data-local-agent-probe-result='opencode']");
		expect(failResult?.getAttribute("data-ok")).toBe("false");
		expect(failResult?.textContent ?? "").toContain("5012 ms");
		expect(failResult?.textContent ?? "").toContain("handshake timed out after 5000ms");
	});
});

describe("WorkbenchEngineSwitcher cold load and inner scroll contract", () => {
	it("shows detecting state before first response, uses picker scroll classes, and shows empty only after load", async () => {
		window.localStorage.removeItem("musepi-gui-local-agents-cache-v1");
		let resolveList: ((rows: unknown[]) => void) | null = null;
		const rpc = {
			request: async (method: string) => {
				if (method === "localAgents.list") {
					return new Promise<unknown[]>(resolve => {
						resolveList = resolve;
					});
				}
				return {};
			},
			addEventListener: () => () => {},
		} as unknown as RpcClient;

		const host = await mount(<WorkbenchEngineSwitcher rpc={rpc} sessionId="sess-cold" />);
		await act(async () => {
			host.querySelector<HTMLButtonElement>("[data-workbench-engine-trigger]")?.click();
		});
		await flush(2);

		const popover = document.body.querySelector("[data-workbench-engine-popover]");
		expect(popover?.classList.contains("gui-picker-body")).toBe(true);
		expect(popover?.querySelector(".gui-picker-list.gui-acp-popover-list") !== null).toBe(true);
		expect(popover?.querySelector("[data-workbench-engine-loading]")?.textContent ?? "").toContain("Detecting");
		expect(popover?.querySelector("[data-workbench-engine-empty]") === null).toBe(true);

		await act(async () => {
			resolveList?.([]);
		});
		await flush(3);

		expect(popover?.querySelector("[data-workbench-engine-loading]") === null).toBe(true);
		expect(popover?.querySelector("[data-workbench-engine-empty]")?.textContent ?? "").toContain(
			"No local or ACP runtimes detected yet",
		);
	});

	it("hydrates persisted rows immediately before live rpc settles and reconciles on response", async () => {
		window.localStorage.setItem(
			"musepi-gui-local-agents-cache-v1",
			JSON.stringify({
				at: Date.now(),
				rows: [
					{
						id: "claude",
						name: "Claude Code",
						kind: "claude",
						detected: true,
						signedIn: true,
						loginState: true,
						drivable: true,
					},
				],
			}),
		);
		let resolveList: ((rows: unknown[]) => void) | null = null;
		const rpc = {
			request: async (method: string) => {
				if (method === "localAgents.list") {
					return new Promise<unknown[]>(resolve => {
						resolveList = resolve;
					});
				}
				return {};
			},
			addEventListener: () => () => {},
		} as unknown as RpcClient;

		const host = await mount(<WorkbenchEngineSwitcher rpc={rpc} sessionId="sess-cached" />);
		await act(async () => {
			host.querySelector<HTMLButtonElement>("[data-workbench-engine-trigger]")?.click();
		});
		await flush(2);

		const popover = document.body.querySelector("[data-workbench-engine-popover]");
		expect(popover?.querySelector("[data-workbench-engine-card='claude']") !== null).toBe(true);
		expect(popover?.querySelector("[data-workbench-engine-loading]") === null).toBe(true);

		await act(async () => {
			resolveList?.([
				{
					id: "codex",
					name: "Codex",
					kind: "codex",
					detected: true,
					signedIn: true,
					loginState: true,
					drivable: true,
				},
			]);
		});
		await flush(3);

		expect(popover?.querySelector("[data-workbench-engine-card='codex']") !== null).toBe(true);
		expect(popover?.querySelector("[data-workbench-engine-card='claude']") === null).toBe(true);
	});

	it("prefetches localAgents.list on pointer enter before clicking", async () => {
		let listCalls = 0;
		const rpc = {
			request: async (method: string) => {
				if (method === "localAgents.list") {
					listCalls += 1;
					return [];
				}
				return {};
			},
			addEventListener: () => () => {},
		} as unknown as RpcClient;

		const host = await mount(<WorkbenchEngineSwitcher rpc={rpc} sessionId="sess-hover" />);
		expect(listCalls).toBe(0);
		await act(async () => {
			host
				.querySelector<HTMLButtonElement>("[data-workbench-engine-trigger]")
				?.dispatchEvent(new Event("pointerover", { bubbles: true }));
		});
		await flush(2);
		expect(listCalls).toBe(1);
	});
});

describe("WorkbenchLocalModelCapsule", () => {
	it("lists enumerated external runtime models in empty Workbench state and emits local:<id>/<model>", async () => {
		const emitted: string[] = [];
		const rpc = {
			request: async (method: string) => {
				if (method === "localAgents.list") {
					return [
						{
							id: "opencode",
							name: "OpenCode",
							kind: "acp",
							detected: true,
							loginState: true,
							drivable: true,
							modelsCapable: true,
							models: [
								{ id: "anthropic/claude-sonnet-4", label: "Claude Sonnet 4" },
								{ id: "openai/gpt-5", label: "GPT-5" },
							],
						},
					];
				}
				return {};
			},
			addEventListener: () => () => {},
		} as unknown as RpcClient;

		const host = await mount(
			<WorkbenchLocalModelCapsule
				rpc={rpc}
				sessionId={null}
				engine="local:opencode"
				onEngineChange={next => emitted.push(next)}
			/>,
		);
		await flush(3);
		await act(async () => {
			host.querySelector<HTMLButtonElement>("[data-workbench-local-model-trigger]")?.click();
		});
		await flush(2);

		const popover = document.body.querySelector("[data-workbench-local-model-popover]");
		expect(popover !== null).toBe(true);
		const sonnetBtn = popover?.querySelector<HTMLButtonElement>(
			"[data-workbench-local-model-option='local:opencode/anthropic/claude-sonnet-4']",
		);
		expect(sonnetBtn !== null).toBe(true);
		await act(async () => {
			sonnetBtn?.click();
		});
		expect(emitted).toEqual(["local:opencode/anthropic/claude-sonnet-4"]);
	});

	it("calls session.setEngine before start and live session.setModel once messages exist", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		let currentEngine = "local:opencode";
		const rpc = {
			request: async (method: string, params?: unknown) => {
				calls.push({ method, params });
				if (method === "session.getEngine") {
					return {
						ok: true,
						sessionId: "sess-acp-1",
						engine: currentEngine,
						localAgent: {
							route: currentEngine,
							engineId: "opencode",
							bindingId: "opencode",
							name: "OpenCode",
							kind: "acp",
							driver: "acp",
							capabilities: { streaming: true, tools: true, mcp: true, models: true, modes: true, effort: true },
							availableModels: [
								{ id: "openai/gpt-5", label: "GPT-5" },
								{ id: "anthropic/claude-sonnet-4", label: "Claude Sonnet 4" },
							],
							connected: true,
						},
					} satisfies SessionEngineResponse;
				}
				if (method === "localAgents.list") {
					return [
						{
							id: "opencode",
							name: "OpenCode",
							kind: "acp",
							detected: true,
							loginState: true,
							drivable: true,
							models: [
								{ id: "openai/gpt-5", label: "GPT-5" },
								{ id: "anthropic/claude-sonnet-4", label: "Claude Sonnet 4" },
							],
						},
					];
				}
				if (method === "session.setEngine") {
					const route = (params as { engine?: string })?.engine ?? "local:opencode";
					currentEngine = route;
					return {
						ok: true,
						sessionId: "sess-acp-1",
						engine: route,
						localAgent: {
							route,
							engineId: "opencode",
							bindingId: "opencode",
							name: "OpenCode",
							kind: "acp",
							driver: "acp",
							modelId: "openai/gpt-5",
							capabilities: { streaming: true, tools: true, mcp: true, models: true, modes: true, effort: true },
							connected: true,
						},
					} satisfies SessionEngineResponse;
				}
				if (method === "session.setModel") {
					const id = (params as { model?: { id?: string } })?.model?.id;
					if (id) currentEngine = `local:opencode/${id}`;
					return { ok: true, applied: true };
				}
				return {};
			},
			addEventListener: () => () => {},
		} as unknown as RpcClient;

		const host = await mount(<WorkbenchLocalModelCapsule rpc={rpc} sessionId="sess-acp-1" hasMessages={false} />);
		await flush(3);
		await act(async () => {
			host.querySelector<HTMLButtonElement>("[data-workbench-local-model-trigger]")?.click();
		});
		await flush(2);
		await act(async () => {
			document.body
				.querySelector<HTMLButtonElement>("[data-workbench-local-model-option='local:opencode/openai/gpt-5']")
				?.click();
		});
		await flush(2);
		expect(
			calls.some(
				c =>
					c.method === "session.setEngine" &&
					(c.params as { engine?: string })?.engine === "local:opencode/openai/gpt-5",
			),
		).toBe(true);

		const startedCalls = calls.length;
		// Wait for the first popover's closing exit transition to unmount its portal before opening the second.
		for (const root of roots) await act(async () => root.unmount());
		roots.clear();
		const startedHost = await mount(<WorkbenchLocalModelCapsule rpc={rpc} sessionId="sess-acp-1" hasMessages />);
		await flush(3);
		expect(startedHost.querySelector("[data-workbench-local-model-capsule]")?.getAttribute("data-locked")).toBe(
			"false",
		);
		await act(async () => {
			startedHost.querySelector<HTMLButtonElement>("[data-workbench-local-model-trigger]")?.click();
		});
		await flush(2);
		expect(
			document.body.querySelector<HTMLButtonElement>("[data-workbench-local-model-option='local:opencode']")
				?.disabled,
		).toBe(true);
		await act(async () => {
			document.body
				.querySelector<HTMLButtonElement>(
					"[data-workbench-local-model-option='local:opencode/anthropic/claude-sonnet-4']",
				)
				?.click();
		});
		await flush(2);
		expect(
			calls
				.slice(startedCalls)
				.some(
					c =>
						c.method === "session.setModel" &&
						(c.params as { model?: { id?: string; provider?: string } })?.model?.id ===
							"anthropic/claude-sonnet-4" &&
						(c.params as { model?: { provider?: string } })?.model?.provider === "local",
				),
		).toBe(true);
		expect(calls.slice(startedCalls).some(c => c.method === "session.setEngine")).toBe(false);
	});

	it("renders nothing for native sessions and shows honest fallback when no models are returned", async () => {
		const rpc = {
			request: async (method: string) => {
				if (method === "localAgents.list") {
					return [
						{
							id: "goose",
							name: "Goose",
							kind: "acp",
							detected: true,
							loginState: true,
							drivable: true,
							models: [],
						},
					];
				}
				return {};
			},
			addEventListener: () => () => {},
		} as unknown as RpcClient;

		const nativeHost = await mount(<WorkbenchLocalModelCapsule rpc={rpc} sessionId={null} engine="native" />);
		expect(nativeHost.querySelector("[data-workbench-local-model-capsule]") === null).toBe(true);

		const emptyHost = await mount(<WorkbenchLocalModelCapsule rpc={rpc} sessionId={null} engine="local:goose" />);
		await flush(3);
		await act(async () => {
			emptyHost.querySelector<HTMLButtonElement>("[data-workbench-local-model-trigger]")?.click();
		});
		await flush(2);
		const text = document.body.querySelector("[data-workbench-local-model-popover]")?.textContent ?? "";
		expect(text).toContain("Engine default (CLI default)");
		expect(text).toContain("No model list found");
	});

	it("renders thinking ladder slider and detected defaultModel in WorkbenchLocalModelCapsule", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		const rpc = {
			request: async (method: string, params?: unknown) => {
				calls.push({ method, params });
				if (method === "localAgents.list") {
					return [
						{
							id: "opencode",
							name: "OpenCode",
							kind: "acp",
							detected: true,
							loginState: true,
							drivable: true,
							models: [{ id: "anthropic/claude-sonnet-4", label: "Claude Sonnet 4" }],
							defaultModel: { id: "anthropic/claude-sonnet-4", label: "Claude Sonnet 4" },
						},
					];
				}
				if (method === "session.getEngine") {
					return {
						ok: true,
						sessionId: "sess-think-1",
						engine: "local:opencode",
						localAgent: {
							route: "local:opencode",
							engineId: "opencode",
							bindingId: "opencode",
							name: "OpenCode",
							kind: "acp",
							driver: "acp",
							capabilities: { streaming: true, tools: true, mcp: true, models: true, modes: true, effort: true },
							connected: true,
						},
					} satisfies SessionEngineResponse;
				}
				if (method === "models.detail") {
					return { efforts: ["low", "medium", "high"], ceiling: "high" };
				}
				if (method === "session.thinkingInfo") {
					return { level: "medium" };
				}
				if (method === "session.setThinkingLevel") {
					return { ok: true };
				}
				return {};
			},
			addEventListener: () => () => {},
		} as unknown as RpcClient;

		const host = await mount(<WorkbenchLocalModelCapsule rpc={rpc} sessionId="sess-think-1" />);
		await flush(4);
		const triggerText = host.querySelector("[data-workbench-local-model-trigger]")?.textContent ?? "";
		expect(triggerText).toContain("Claude Sonnet 4");

		await act(async () => {
			host.querySelector<HTMLButtonElement>("[data-workbench-local-model-trigger]")?.click();
		});
		await flush(3);

		const popover = document.body.querySelector("[data-workbench-local-model-popover]");
		expect(popover?.querySelector("[data-workbench-local-thinking]") !== null).toBe(true);
		const defaultOptionText =
			popover?.querySelector("[data-workbench-local-model-option='local:opencode']")?.textContent ?? "";
		expect(defaultOptionText).toContain("Claude Sonnet 4");
	});

	it("keeps the thinking slider visible for folded variant models and falls back to models.detail defaultModel", async () => {
		const rpc = {
			request: async (method: string) => {
				if (method === "localAgents.list") {
					return [
						{
							id: "agy",
							name: "Antigravity",
							kind: "acp",
							detected: true,
							loginState: true,
							drivable: true,
							models: [
								{ id: "gemini-helium-low", label: "Gemini Helium (low)" },
								{ id: "gemini-helium-high", label: "Gemini Helium (high)" },
								{ id: "gemini-helium-xhigh", label: "Gemini Helium (xhigh)" },
							],
						},
					];
				}
				if (method === "models.detail") {
					return {
						efforts: [],
						defaultModel: { id: "gemini-helium-high", label: "Gemini Helium (high)" },
					};
				}
				return {};
			},
			addEventListener: () => () => {},
		} as unknown as RpcClient;

		const defaultHost = await mount(<WorkbenchLocalModelCapsule rpc={rpc} sessionId={null} engine="local:agy" />);
		await flush(4);
		expect(defaultHost.querySelector("[data-workbench-local-model-trigger]")?.textContent ?? "").toContain(
			"Gemini Helium (high)",
		);

		for (const root of roots) await act(async () => root.unmount());
		roots.clear();

		const foldedHost = await mount(
			<WorkbenchLocalModelCapsule rpc={rpc} sessionId={null} engine="local:agy/gemini-helium-xhigh" />,
		);
		await flush(4);
		await act(async () => {
			foldedHost.querySelector<HTMLButtonElement>("[data-workbench-local-model-trigger]")?.click();
		});
		await flush(3);
		const popover = document.body.querySelector("[data-workbench-local-model-popover]");
		expect(popover?.querySelector("[data-workbench-local-thinking]") !== null).toBe(true);
	});
});
