/**
 * `browser_handoff` — hand the current browser step to the person.
 *
 * Parks on the approval bridge (`browser-handoff` card); the person takes over
 * the bot's tab (the card calls the real takeover API), finishes the step and
 * hands back ("done"), or skips/times out ("decline"). The tool only turns the
 * decision into guidance the model can act on — never a fake success.
 */
import { type } from "@musepi/musepi-type";
import type { AgentTool, AgentToolResult } from "@musepi/pi-agent-core";
import browserHandoffDescription from "../prompts/tools/browser_handoff.md" with { type: "text" };
import { normalizeOneTimeCodeOrigin } from "../secrets/one-time-code-vault";
import type { BrowserHandoffUIContext } from "./browser/handoff-ui";
import { listTabs } from "./browser/tab-supervisor";
import type { ToolSession } from "./contract";
import { ToolError } from "./tool-errors";

const browserHandoffSchema = type({
	reason: type("string").describe(
		"what the person needs to do in the browser, shown verbatim on the card; be specific about the step and page",
	),
	url: type("string")
		.describe("optional page URL whose origin the card should show when no active tab origin is available")
		.optional(),
});

export type BrowserHandoffParams = typeof browserHandoffSchema.infer;

function textResult(value: unknown): AgentToolResult {
	return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}

function httpOrigin(url: string | undefined): string | undefined {
	if (!url) return undefined;
	try {
		const parsed = new URL(url);
		if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return undefined;
		return parsed.origin;
	} catch {
		return undefined;
	}
}

/** Best-effort origin of a live tab owned/driven by this session or agent. */
function activeOwnedTabOrigin(session: ToolSession): string | undefined {
	const sessionId = session.getSessionId?.() ?? undefined;
	const agentId = session.getAgentId?.() ?? undefined;
	for (const tab of listTabs()) {
		if (tab.state !== "alive") continue;
		const owned =
			(sessionId !== undefined && (tab.ownerSessionId === sessionId || tab.parentSessionId === sessionId)) ||
			(agentId !== undefined && (tab.ownerAgentId === agentId || tab.activeAgentId === agentId));
		if (!owned) continue;
		const origin = httpOrigin(tab.info.url);
		if (origin) return origin;
	}
	return undefined;
}

export class BrowserHandoffTool implements AgentTool<typeof browserHandoffSchema> {
	readonly name = "browser_handoff";
	readonly approval = "read" as const;
	readonly label = "Hand off the browser";
	readonly summary = "Hand the current browser step to the person and wait for them to take over the tab";
	readonly description = browserHandoffDescription.trim();
	readonly parameters = browserHandoffSchema;
	readonly strict = true;
	readonly loadMode = "essential" as const;

	constructor(private readonly session: ToolSession) {}

	async execute(_id: string, params: BrowserHandoffParams): Promise<AgentToolResult> {
		const reason = typeof params.reason === "string" ? params.reason.trim() : "";
		if (!reason) throw new ToolError("browser_handoff needs a reason: what the person should do");
		let requestedOrigin: string | undefined;
		if (typeof params.url === "string" && params.url.trim()) {
			try {
				requestedOrigin = normalizeOneTimeCodeOrigin(params.url);
			} catch (error) {
				throw new ToolError(
					`browser_handoff url is invalid: ${error instanceof Error ? error.message : String(error)}`,
				);
			}
		}
		const origin = activeOwnedTabOrigin(this.session) ?? requestedOrigin;
		const ui = this.session.uiContext as
			| ({ requestBrowserHandoff?: BrowserHandoffUIContext["requestBrowserHandoff"] } & object)
			| undefined;
		if (!ui?.requestBrowserHandoff) {
			return textResult({
				ok: false,
				error: "this host cannot hand the browser to the person; ask them in your reply instead",
			});
		}
		const botId = this.session.botLane && this.session.botId ? this.session.botId : undefined;
		const decision = await ui.requestBrowserHandoff({
			reason,
			...(origin ? { origin } : {}),
			...(botId ? { botId } : {}),
		});
		if (decision === "done") {
			return textResult({
				ok: true,
				handedBack: true,
				...(origin ? { origin } : {}),
				note: "The person finished that browser step and handed the tab back. Continue from where you handed off — re-check the page state first.",
			});
		}
		return textResult({
			ok: true,
			handedBack: false,
			...(origin ? { origin } : {}),
			note: "The person did not take over the browser (declined or timed out). The step is NOT done — work around it or report the blocker; do not pretend it happened.",
		});
	}
}
