/**
 * Local agents management pane (W320): detected rows carry version,
 * sign-in state, account subtitle when the CLI vouches for one, guided
 * re-login for signed-in flow engines, logout where guided, and the
 * manual copy button only where a signIn string exists. Stub RPC rows
 * mirror the dsbot screenshot shapes (codex email·plan subtitle,
 * copilot shim unknown).
 */
import type { CSSProperties, ReactNode } from "react";
import { LocalAgentsPane } from "../../src/plugins/ui-settings-models/local-agents";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

function Frame({ children }: { children: ReactNode }): ReactNode {
	return (
		<div
			style={
				{
					width: 920,
					padding: "28px 36px",
					background: "var(--color-background)",
					color: "var(--color-text)",
				} as CSSProperties
			}
		>
			{children}
		</div>
	);
}

const rows = [
	{
		id: "claude",
		name: "Claude Code",
		kind: "claude",
		command: "/bin/claude",
		version: "2.1.340",
		signedIn: true,
		loginFlow: "browser",
		logoutGuided: true,
		drivable: true,
	},
	{
		id: "codex",
		name: "Codex",
		kind: "codex",
		command: "/bin/codex",
		version: "0.174.0-alpha.17",
		signedIn: true,
		loginFlow: "device",
		logoutGuided: true,
		accountLabel: "2316171020@qq.com · Free",
		drivable: true,
	},
	{
		id: "copilot",
		name: "Muse",
		kind: "acp",
		command: "/bin/copilot",
		signedIn: null,
		signIn: "copilot",
		drivable: true,
	},
	{
		id: "opencode",
		name: "OpenCode",
		kind: "acp",
		command: "/bin/opencode",
		version: "1.19.5",
		signedIn: true,
		drivable: true,
	},
];

const rpc = {
	request: async (method: string) => {
		if (method === "localAgents.list" || method === "localAgents.refresh") return rows;
		if (method === "localAgents.customList") return [];
		return {};
	},
	addEventListener: () => () => {},
} as never;

export default {
	"local agents pane": {
		capture: "viewport" as const,
		async render(root: HTMLElement) {
			await mount(
				<Frame>
					<LocalAgentsPane rpc={rpc} />
				</Frame>,
				root,
			);
			await sleep(500);
			return undefined;
		},
		measure: () => {
			const text = document.body.textContent ?? "";
			return {
				rowCount: document.querySelectorAll("[data-local-agent-row]").length,
				hasSubtitle: text.includes("2316171020@qq.com · Free") ? 1 : 0,
				reloginButtons: document.querySelectorAll("[data-local-agent-guided-relogin]").length,
				logoutButtons: document.querySelectorAll("[data-local-agent-guided-logout]").length,
				copyButtons: document.querySelectorAll("[data-local-agent-signin-copy]").length,
				hasUnknown: text.includes("Sign-in unknown") || text.includes("登录状态未知") ? 1 : 0,
			};
		},
		expect: {
			rowCount: 4,
			hasSubtitle: 1,
			reloginButtons: 2,
			logoutButtons: 2,
			copyButtons: 1,
			hasUnknown: 1,
		},
	},
} satisfies Record<string, GuiScenario>;
