import type { RpcClient } from "@musepi/client-core";
import { ensureLiquidGlass } from "@musepi/client-core/src/lib/liquid-glass";
import { getLocalAgentUpdatesController } from "@musepi/client-core/src/lib/local-agent-updates-store";
import { LocalAgentUpdateToast } from "@musepi/client-ui-layout/src/client/LocalAgentUpdateToast";
import { LocalAgentsPane } from "../../src/plugins/ui-settings-models/local-agents";
import { type GuiScenario, mount } from "../gui-probe-helpers";

function makeFakeRpc(): RpcClient {
	return {
		request: async (method: string) => {
			if (method === "localAgents.updatesList") {
				return {
					rows: [
						{
							key: "kimi",
							engineId: "kimi",
							name: "Kimi Code",
							current: "2.5.3",
							latest: "2.11.1",
							state: "available",
							command: "kimi update --yes",
							installKind: "self",
						},
					],
				};
			}
			if (method === "localAgents.customList") return [];
			if (method === "localAgents.list" || method === "localAgents.refresh") {
				return [
					{
						id: "claude",
						name: "Claude Code",
						kind: "claude",
						command: "/usr/local/bin/claude",
						version: "2.1.358",
						detected: true,
						signedIn: true,
						drivable: true,
						supportsQuota: true,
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
						profileName: "工作账号",
						accountLabel: "team@example.com · Team",
					},
					{
						id: "opencode",
						name: "OpenCode",
						kind: "acp",
						command: "/usr/local/bin/opencode",
						version: "2.6.7",
						detected: true,
						signedIn: true,
						drivable: true,
						models: Array.from({ length: 279 }, (_, i) => `m-${i}`),
					},
					{
						id: "kimi",
						name: "Kimi Code",
						kind: "acp",
						command: "/usr/local/bin/kimi",
						version: "2.5.3",
						detected: true,
						signedIn: true,
						drivable: true,
					},
					{
						id: "antigravity",
						name: "Antigravity",
						kind: "acp",
						command: "/usr/local/bin/agy",
						version: "1.6.5",
						detected: true,
						signedIn: false,
						loginFlow: "browser",
						drivable: true,
						models: Array.from({ length: 8 }, (_, i) => `a-${i}`),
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
						id: "codex",
						name: "Codex",
						kind: "codex",
						detected: false,
						signedIn: null,
						drivable: true,
						installSpec: {
							canManagedInstall: true,
							command: "npm install -g @openai/codex",
							docsUrl: "https://github.com/openai/codex",
						},
					},
					{
						id: "cline",
						name: "Cline",
						kind: "acp",
						detected: false,
						signedIn: null,
						drivable: true,
						installSpec: {
							canManagedInstall: true,
							command: "npm install -g cline",
							docsUrl: "https://docs.cline.bot/usage/acp",
						},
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
							docsUrl: "https://github.com/aaif-goose/goose",
						},
					},
					{
						id: "cursor",
						name: "Cursor CLI",
						kind: "acp",
						detected: false,
						signedIn: null,
						drivable: true,
						installSpec: {
							canManagedInstall: false,
							unixCommand: "curl https://cursor.com/install -fsS | bash",
							docsUrl: "https://cursor.com/docs/cli/overview",
						},
					},
					{
						id: "grok",
						name: "Grok CLI",
						kind: "acp",
						detected: false,
						signedIn: null,
						drivable: true,
						installSpec: {
							canManagedInstall: false,
							unixCommand: "curl -fsSL https://x.ai/cli/install.sh | bash",
							docsUrl: "https://x.ai/cli",
						},
					},
					{
						id: "junie",
						name: "Junie",
						kind: "acp",
						detected: false,
						signedIn: null,
						drivable: true,
						installSpec: {
							canManagedInstall: false,
							docsUrl: "https://www.jetbrains.com/junie/",
						},
					},
				];
			}
			return {};
		},
		addEventListener: () => () => {},
	} as unknown as RpcClient;
}

export default {
	"unified-quota-and-cli-updates": {
		async render(root) {
			const installedRpc = makeFakeRpc();
			const exploreRpc = makeFakeRpc();
			await mount(
				<div style={{ display: "flex", flexDirection: "column", gap: 18, padding: 12 }}>
					<LocalAgentsPane rpc={installedRpc} initialView="installed" />
					<LocalAgentsPane rpc={exploreRpc} initialView="explore" />
				</div>,
				root,
			);
		},
		async measure(body) {
			return {
				brandSvgs: body.querySelectorAll(".local-agent-logo-tile svg").length,
				oldLetterChips: body.querySelectorAll("[data-local-agent-badge]").length,
				nestedSubrows: body.querySelectorAll(".local-agent-subrow").length,
				exploreCards: body.querySelectorAll(".local-agent-explore-card").length,
				commandStrips: body.querySelectorAll("[data-local-agent-cmd-strip] code").length,
				docsLinks: body.querySelectorAll("[data-local-agent-docs]").length,
				deadProbeButtonsInExplore: body.querySelectorAll("[data-local-agent-explore-rows] [data-local-agent-probe]")
					.length,
				segmentedTruncated: [...body.querySelectorAll<HTMLElement>(".gui-seg-item")].filter(
					el => el.scrollWidth > el.clientWidth + 1,
				).length,
			};
		},
		expect: {
			oldLetterChips: 0,
			nestedSubrows: 1,
			exploreCards: 6,
			commandStrips: 5,
			docsLinks: 6,
			deadProbeButtonsInExplore: 0,
			segmentedTruncated: 0,
		},
	},
	"local-agent-add-account-modal": {
		async render(root) {
			const rpc = makeFakeRpc();
			await mount(
				<div style={{ padding: 12 }}>
					<LocalAgentsPane rpc={rpc} initialView="installed" />
				</div>,
				root,
			);
			await new Promise(resolve => setTimeout(resolve, 60));
			root.querySelector<HTMLButtonElement>('[data-local-agent-more="antigravity"]')?.click();
			await new Promise(resolve => setTimeout(resolve, 60));
			document.body.querySelector<HTMLButtonElement>('[data-local-agent-add-profile-for="antigravity"]')?.click();
			await new Promise(resolve => setTimeout(resolve, 120));
		},
		async measure(body) {
			const dialog = body.querySelector<HTMLElement>(".gui-dialog--local-agent");
			const rect = dialog?.getBoundingClientRect();
			return {
				dialogOpen: dialog ? 1 : 0,
				dialogHeight: Math.round(rect?.height ?? 0),
				descVisible: body.querySelectorAll(".local-agent-dialog-desc").length,
				disclosureOpen: body.querySelectorAll('.local-agent-advanced-disclosure[data-open="true"]').length,
			};
		},
		expect: {
			dialogOpen: 1,
			dialogHeight: { max: 360 },
			descVisible: 1,
			disclosureOpen: 0,
		},
	},
	"local-agent-update-toast-progress": {
		async render(root) {
			ensureLiquidGlass();
			const updatingRpc = {
				request: async (method: string) => {
					if (method === "localAgents.updatesList") {
						return {
							rows: [
								{
									key: "opencode",
									engineId: "opencode",
									name: "OpenCode",
									current: "2.6.7",
									latest: "2.7.0",
									state: "updating",
									phase: "running",
									startedAt: Date.now() - 14_000,
									lastLine: "Extracting @opencode/cli@2.7.0...",
									outputTail: [
										"Resolving latest release: v2.7.0",
										"Downloading opencode-windows-x64.tar.gz",
										"Verifying sha256 checksum",
										"Extracting @opencode/cli@2.7.0...",
									],
									command: "opencode upgrade",
									installKind: "self",
								},
							],
						};
					}
					return {};
				},
				addEventListener: () => () => {},
			} as unknown as RpcClient;
			const failedRpc = {
				request: async (method: string) => {
					if (method === "localAgents.updatesList") {
						return {
							rows: [
								{
									key: "codex",
									engineId: "codex",
									name: "Codex",
									current: "0.140.0",
									latest: "0.150.0",
									state: "failed",
									reason:
										"Updater prompted for interactive confirmation; run the update command in a terminal instead.",
									outputTail: ["Found existing installation", "Install anyways?"],
									command: "codex update",
									installKind: "self",
								},
							],
						};
					}
					return {};
				},
				addEventListener: () => () => {},
			} as unknown as RpcClient;
			await mount(
				<div style={{ display: "flex", flexDirection: "column", gap: 18, padding: 20 }}>
					<style>
						{".probe-toast-stack .gui-update-toast { position: relative; right: auto; bottom: auto; }"}
					</style>
					<div className="probe-toast-stack" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
						<LocalAgentUpdateToast rpc={updatingRpc} autoPoll={false} />
						<LocalAgentUpdateToast rpc={failedRpc} autoPoll={false} />
					</div>
				</div>,
				root,
			);
			await getLocalAgentUpdatesController(updatingRpc).load({ fresh: false });
			await getLocalAgentUpdatesController(failedRpc).load({ fresh: false });
			await new Promise(resolve => setTimeout(resolve, 60));
			root.querySelector<HTMLButtonElement>("[data-cli-update-log-toggle]")?.click();
			await new Promise(resolve => setTimeout(resolve, 260));
		},
		async measure(body) {
			return {
				toastCards: body.querySelectorAll("[data-cli-update-toast]").length,
				closeButtons: body.querySelectorAll(".gui-update-toast-close.gui-pbtn").length,
				liveLogCount: body.querySelectorAll("[data-cli-update-live-log]").length,
				expandedLogBoxes: body.querySelectorAll(".gui-collapse--open [data-cli-update-log-box]").length,
				phaseCount: body.querySelectorAll("[data-cli-update-phase]").length,
				elapsedCount: body.querySelectorAll("[data-cli-update-elapsed]").length,
			};
		},
		expect: {
			toastCards: 2,
			closeButtons: 2,
			liveLogCount: 1,
			expandedLogBoxes: 1,
			phaseCount: 1,
			elapsedCount: 1,
		},
	},
} satisfies Record<string, GuiScenario>;
