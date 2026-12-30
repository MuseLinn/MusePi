import type { SessionClient } from "@musepi/client-core/src/lib/client";
/**
 * Mobile MCP App card chrome: loading, error retry, and 44px actions.
 */
import { MobileMcpAppCard } from "@musepi/client-core/src/mcp-apps/MobileMcpAppCard";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount } from "../gui-probe-helpers";

function fakeClient(mode: "ok" | "fail"): SessionClient {
	return {
		rpc: async (method: string) => {
			if (method === "mcp.apps.readResource") {
				if (mode === "fail") throw new Error("offline");
				return {
					contents: [
						{
							mimeType: "text/html;profile=mcp-app",
							text: "<!doctype html><html><body style='margin:16px;font:15px/1.4 sans-serif;color:#f4efe4;background:#1b1914'><strong>Sales chart</strong><p>Interactive MCP App surface</p></body></html>",
						},
					],
				};
			}
			return {};
		},
		sendPrompt: async () => {},
	} as unknown as SessionClient;
}

const meta = {
	serverName: "demo",
	toolName: "chart",
	resourceUri: "ui://demo/chart",
};

export default {
	"mobile-mcp-app-ready": {
		preset: "phone",
		capture: "viewport",
		rootClasses: ["sh-has-tabbar"],
		async render(root: HTMLElement) {
			await mount(<MobileMcpAppCard client={fakeClient("ok")} meta={meta} sessionId="sess-1" cwd="/work" />, root);
			await new Promise(resolve => setTimeout(resolve, 800));
		},
		async measure(body: ParentNode) {
			const card = body.querySelector<HTMLElement>(".sh-mcp-app-card");
			const refresh = body.querySelector<HTMLElement>(".gui-mcp-app-btn");
			const frame = body.querySelector("iframe");
			return {
				elements: {
					card: card ? { width: card.getBoundingClientRect().width } : null,
					refresh: refresh ? { height: refresh.getBoundingClientRect().height } : null,
				},
				hasFrame: frame !== null,
				srcDocHasApp: (frame?.getAttribute("srcdoc") ?? "").includes("Sales chart"),
				iframeHeight: frame?.getBoundingClientRect().height ?? 0,
				refreshHeight: refresh?.getBoundingClientRect().height ?? 0,
			};
		},
		expect: {
			hasFrame: true,
			srcDocHasApp: true,
			iframeHeight: { min: 48 },
			refresh: { height: { min: 44 } },
		},
	},
	"mobile-mcp-app-error": {
		preset: "phone",
		capture: "viewport",
		rootClasses: ["sh-has-tabbar"],
		async render(root: HTMLElement) {
			await mount(<MobileMcpAppCard client={fakeClient("fail")} meta={meta} sessionId="sess-1" cwd="/work" />, root);
			await new Promise(resolve => setTimeout(resolve, 200));
		},
		async measure(body: ParentNode) {
			const retry = body.querySelector<HTMLElement>(".sh-mcp-app-card-error .gui-mcp-app-btn");
			return {
				elements: {
					retry: retry ? { height: retry.getBoundingClientRect().height } : null,
				},
				retryHeight: retry?.getBoundingClientRect().height ?? 0,
				hasError: body.querySelector(".sh-mcp-app-card-error") !== null,
			};
		},
		expect: {
			hasError: true,
			retry: { height: { min: 44 } },
		},
	},
} satisfies Record<string, GuiScenario>;
