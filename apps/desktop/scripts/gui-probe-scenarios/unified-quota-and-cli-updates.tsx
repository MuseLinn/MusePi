import type { RpcClient } from "@musepi/client-core";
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
						installSpec: { canManagedInstall: true, command: "npm install -g @openai/codex", docsUrl: "https://chatgpt.com/codex" },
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
							command: "curl -fsSL https://github.com/aaif-goose/goose/releases/download/stable/download_cli.sh | bash",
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
							command: "curl https://cursor.com/install -fsS | bash",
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
			exploreCards: 4,
			deadProbeButtonsInExplore: 0,
			segmentedTruncated: 0,
		},
	},
} satisfies Record<string, GuiScenario>;
