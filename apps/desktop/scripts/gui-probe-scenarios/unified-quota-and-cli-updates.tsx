import type { RpcClient } from "@musepi/client-core";
import { getLocalAgentUpdatesController } from "@musepi/client-core/src/lib/local-agent-updates-store";
import type { UsageReportsData } from "@musepi/client-core/src/lib/usage-quota-store";
import { QuotaRosterCard, QuotaSummaryGrid } from "@musepi/client-ui-composer/src/composer/QuotaDisplay";
import { LocalAgentUpdateToast } from "@musepi/client-ui-layout/src/client/LocalAgentUpdateToast";
import { LocalAgentsPane } from "../../src/plugins/ui-settings-models/local-agents";
import { type GuiScenario, mount } from "../gui-probe-helpers";

const NOW = Date.now();

const SAMPLE_QUOTA_DATA: UsageReportsData = {
	fetchedAt: NOW - 45_000,
	activeAccount: { provider: "anthropic", email: "alex@example.com" },
	unreportedAccounts: [],
	disabledCredentials: [],
	reloginDeadlines: [],
	reports: [
		{
			provider: "anthropic",
			fetchedAt: NOW - 45_000,
			limits: [
				{
					id: "5h",
					label: "5-hour",
					window: { id: "5h", label: "5-hour", resetsAt: NOW + 2 * 3_600_000 },
					amount: { unit: "percent", usedFraction: 0.72 },
					status: "ok",
				},
				{
					id: "7d",
					label: "Weekly",
					window: { id: "7d", label: "Weekly", resetsAt: NOW + 3 * 86_400_000 },
					amount: { unit: "percent", usedFraction: 0.44 },
					status: "ok",
				},
			],
			metadata: { source: "builtin", email: "alex@example.com", planType: "Max" },
		},
		{
			provider: "codex",
			fetchedAt: NOW - 30_000,
			limits: [
				{
					id: "5h",
					label: "5-hour",
					window: { id: "5h", label: "5-hour", resetsAt: NOW + 4 * 3_600_000 },
					amount: { unit: "percent", usedFraction: 0.91 },
					status: "ok",
				},
				{
					id: "7d",
					label: "Weekly",
					window: { id: "7d", label: "Weekly", resetsAt: NOW + 5 * 86_400_000 },
					amount: { unit: "percent", usedFraction: 0.58 },
					status: "ok",
				},
			],
			metadata: { source: "local-cli", engineName: "Codex", route: "codex", planType: "Pro" },
		},
		{
			provider: "opencode-go",
			fetchedAt: NOW - 60_000,
			limits: [
				{
					id: "5h",
					label: "5-hour",
					window: { id: "5h", label: "5-hour", resetsAt: NOW + 3_600_000 },
					amount: { unit: "percent", usedFraction: 0.28 },
					status: "ok",
				},
			],
			metadata: { source: "local-cli", engineName: "OpenCode", route: "opencode", planType: "Go" },
		},
	],
};

function makeFakeRpc(updates: unknown[]): RpcClient {
	return {
		request: async (method: string) => {
			if (method === "usage.reports") return SAMPLE_QUOTA_DATA;
			if (method === "localAgents.updatesList") return { rows: updates };
			if (method === "localAgents.customList") return [];
			if (method === "localAgents.list" || method === "localAgents.refresh") {
				return [
					{
						id: "claude",
						name: "Claude Code",
						kind: "claude",
						command: "/usr/local/bin/claude",
						version: "2.1.340",
						detected: true,
						signedIn: true,
						drivable: true,
						supportsQuota: true,
						installOrigin: "system",
						badge: { glyph: "CC", ink: "accent" },
					},
					{
						id: "gemini",
						name: "Gemini CLI",
						kind: "acp",
						command: "/home/u/.musepi/local-agents/packages/node_modules/.bin/gemini",
						version: "0.22.1",
						detected: true,
						signedIn: true,
						drivable: true,
						installOrigin: "managed",
						badge: { glyph: "GM", ink: "warning" },
					},
					{
						id: "cline",
						name: "Cline",
						kind: "acp",
						detected: false,
						signedIn: null,
						drivable: true,
						badge: { glyph: "CL", ink: "accent" },
						installSpec: { canManagedInstall: true, command: "npm install -g cline" },
					},
					{
						id: "goose",
						name: "Goose",
						kind: "acp",
						detected: false,
						signedIn: null,
						drivable: true,
						badge: { glyph: "GS", ink: "accent" },
						installSpec: {
							canManagedInstall: false,
							command: "curl -fsSL https://github.com/aaif-goose/goose/releases/download/stable/download_cli.sh | bash",
						},
					},
				];
			}
			return {};
		},
		addEventListener: () => () => {},
	} as unknown as RpcClient;
}

const SINGLE_UPDATE = [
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
];

const MULTI_UPDATES = [
	...SINGLE_UPDATE,
	{
		key: "gemini",
		engineId: "gemini",
		name: "Gemini CLI",
		current: "0.22.1",
		latest: "0.24.0",
		state: "available",
		command: 'npm install --prefix "/managed" @google/gemini-cli@latest',
		installKind: "managed",
	},
];

export default {
	"unified-quota-and-cli-updates": {
		async render(root) {
			const singleRpc = makeFakeRpc(SINGLE_UPDATE);
			const multiRpc = makeFakeRpc(MULTI_UPDATES);
			await getLocalAgentUpdatesController(singleRpc).load({ fresh: false });
			await getLocalAgentUpdatesController(multiRpc).load({ fresh: false });
			await mount(
				<div style={{ display: "flex", flexDirection: "column", gap: 18, padding: 12 }}>
					<QuotaSummaryGrid data={SAMPLE_QUOTA_DATA} onRefresh={() => {}} />
					<div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14, alignItems: "start" }}>
						<QuotaRosterCard data={SAMPLE_QUOTA_DATA} loading={false} onRefresh={() => {}} onClose={() => {}} />
						<div
							className="gui-toast-corner"
							style={{ position: "static", right: "auto", bottom: "auto", alignItems: "stretch" }}
						>
							<LocalAgentUpdateToast rpc={singleRpc} autoPoll={false} />
							<LocalAgentUpdateToast rpc={multiRpc} autoPoll={false} />
						</div>
					</div>
					<LocalAgentsPane rpc={singleRpc} />
				</div>,
				root,
			);
		},
		async measure(body) {
			return {
				quotaCards: body.querySelectorAll(".gui-usage-quota-card").length,
				rosterRows: body.querySelectorAll(".gui-quota-roster-row").length,
				toasts: body.querySelectorAll("[data-cli-update-toast]").length,
				managedBadges: body.querySelectorAll('[data-local-agent-origin="managed"]').length,
			};
		},
		expect: {
			quotaCards: 3,
			rosterRows: 3,
			toasts: 2,
			managedBadges: 1,
		},
	},
} satisfies Record<string, GuiScenario>;
