/**
 * `request_one_time_code` — collect a one-time verification code from the
 * person without the value ever reaching the model.
 *
 * The tool parks on the approval bridge (which pushes a `code-request` card);
 * the GUI answers via `code.answer` and the daemon stores the validated code
 * in its in-memory vault, bound to this session (or bot) and the exact origin.
 * The tool result only carries status/origin/expiry guidance; `browser`
 * `action:"fill_code"` types it into the matching page and consumes it.
 */
import { type } from "@musepi/musepi-type";
import type { AgentTool, AgentToolResult } from "@musepi/pi-agent-core";
import requestOneTimeCodeDescription from "../prompts/tools/request_one_time_code.md" with { type: "text" };
import type { OneTimeCodeUIContext } from "../secrets/one-time-code-ui";
import { normalizeOneTimeCodeOrigin, ONE_TIME_CODE_TTL_MS, oneTimeCodeOwnerKey } from "../secrets/one-time-code-vault";
import type { ToolSession } from "./contract";
import { ToolError } from "./tool-errors";
import { toolResult } from "./tool-result";

const requestOneTimeCodeSchema = type({
	origin: type("string").describe(
		"exact https origin of the page that needs the code (scheme + host + optional port; http only for localhost/127.0.0.1)",
	),
	purpose: type("string").describe("one line: which verification step this code is for, shown on the card"),
});

export type RequestOneTimeCodeParams = typeof requestOneTimeCodeSchema.infer;

export interface RequestOneTimeCodeDetails {
	status: "received" | "cancelled";
	origin: string;
	/** Epoch ms; present when status is received. */
	expiresAt?: number;
	meta?: import("./output-meta").OutputMeta;
}

export class RequestOneTimeCodeTool implements AgentTool<typeof requestOneTimeCodeSchema, RequestOneTimeCodeDetails> {
	readonly name = "request_one_time_code";
	readonly approval = "read" as const;
	readonly label = "Request one-time code";
	readonly summary = "Ask the person for a one-time verification code held in memory for browser fill_code";
	readonly description = requestOneTimeCodeDescription.trim();
	readonly parameters = requestOneTimeCodeSchema;
	readonly strict = true;
	readonly loadMode = "essential" as const;

	constructor(private readonly session: ToolSession) {}

	async execute(_id: string, params: RequestOneTimeCodeParams): Promise<AgentToolResult<RequestOneTimeCodeDetails>> {
		const purpose = typeof params.purpose === "string" ? params.purpose.trim() : "";
		if (!purpose) throw new ToolError("request_one_time_code needs a non-empty purpose");
		let origin: string;
		try {
			origin = normalizeOneTimeCodeOrigin(params.origin);
		} catch (error) {
			throw new ToolError(error instanceof Error ? error.message : String(error));
		}

		const minutes = Math.round(ONE_TIME_CODE_TTL_MS / 60_000);
		const ui = this.session.uiContext as
			| ({ requestOneTimeCode?: OneTimeCodeUIContext["requestOneTimeCode"] } & object)
			| undefined;
		if (!ui?.requestOneTimeCode) {
			const details: RequestOneTimeCodeDetails = { status: "cancelled", origin };
			return toolResult<RequestOneTimeCodeDetails>(details)
				.text(
					JSON.stringify(
						{
							status: "cancelled",
							origin,
							note: "This host cannot collect a one-time code interactively; ask the person to finish the verification step in the page, or continue without it.",
						},
						null,
						2,
					),
				)
				.done();
		}

		const ownerKey = oneTimeCodeOwnerKey(this.session);
		const botId = this.session.botLane && this.session.botId ? this.session.botId : undefined;
		const answer = await ui.requestOneTimeCode({
			origin,
			purpose,
			ownerKey,
			...(botId ? { botId } : {}),
		});
		if (answer.status === "received") {
			const details: RequestOneTimeCodeDetails = { status: "received", origin, expiresAt: answer.expiresAt };
			return toolResult<RequestOneTimeCodeDetails>(details)
				.text(
					JSON.stringify(
						{
							status: "received",
							origin,
							expiresAt: answer.expiresAt,
							note: `The one-time code is held on this machine for ${minutes} minutes and is not shown to you. Use the browser tool with action:"fill_code" on the page at ${origin}; do not ask the user to paste or repeat the code.`,
						},
						null,
						2,
					),
				)
				.done();
		}
		const details: RequestOneTimeCodeDetails = { status: "cancelled", origin };
		return toolResult<RequestOneTimeCodeDetails>(details)
			.text(
				JSON.stringify(
					{
						status: "cancelled",
						origin,
						note: "The one-time-code request was cancelled (or timed out). No code is held; continue without that step or ask the person how to proceed.",
					},
					null,
					2,
				),
			)
			.done();
	}
}
