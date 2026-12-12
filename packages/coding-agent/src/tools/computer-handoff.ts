/**
 * `computer_handoff` — hand a step back to the person.
 *
 * Some steps only a human can finish (sign-in, a physical device, a
 * judgement call on screen). The bot parks its run here: the person gets a
 * card on this chat (and a centre note), does the step in the computer
 * pane, and hands back — the tool call then resumes the same turn instead
 * of the bot guessing past the blocker. Declining (or the ten-minute
 * timeout) resumes the bot with the plain fact that the step was not done
 * for it, so it can re-plan around that instead of faking past it.
 *
 * The park lives in the approval bridge (`requestComputerHandoff`), the
 * same promise pattern as secret/connector/mail confirmations; this tool
 * only translates the decision into guidance the model can act on.
 */
import { type } from "@musepi/musepi-type";
import type { AgentTool, AgentToolResult } from "@musepi/pi-agent-core";
import type { ComputerHandoffUIContext } from "../computer/handoff-ui";
import computerHandoffDescription from "../prompts/tools/computer-handoff.md" with { type: "text" };
import type { ToolSession } from "./contract";

const computerHandoffSchema = type({
	reason: type("string").describe(
		"what the person needs to do, in your own words — shown on the card verbatim; be specific about the step and where it is",
	),
});

export type ComputerHandoffParams = typeof computerHandoffSchema.infer;

function textResult(value: unknown): AgentToolResult {
	return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}

export class ComputerHandoffTool implements AgentTool<typeof computerHandoffSchema> {
	readonly name = "computer_handoff";
	readonly approval = "read" as const;
	readonly label = "Hand back to the user";
	readonly summary = "Hand a computer step to the person and wait for them to finish it";
	readonly description = computerHandoffDescription.trim();
	readonly parameters = computerHandoffSchema;
	readonly strict = true;
	readonly loadMode = "essential" as const;

	constructor(private readonly session: ToolSession) {}

	async execute(_id: string, params: ComputerHandoffParams): Promise<AgentToolResult> {
		const reason = params.reason.trim();
		if (!reason) throw new Error("computer_handoff needs a reason: what the person should do");
		const ui = this.session.uiContext as (ComputerHandoffUIContext & object) | undefined;
		if (!ui?.requestComputerHandoff) {
			return textResult({
				ok: false,
				error: "this host cannot hand the computer to the person; describe the step for them in your reply instead",
			});
		}
		const decision = await ui.requestComputerHandoff({
			reason,
			...(this.session.botLane && this.session.botId ? { botId: this.session.botId } : {}),
		});
		if (decision === "done") {
			return textResult({
				ok: true,
				handedBack: true,
				note: "The person finished that step and handed control back. Continue from where you handed off — re-check the screen state first if it matters.",
			});
		}
		return textResult({
			ok: true,
			handedBack: false,
			note: "The person did not take over (declined or timed out). The step is NOT done — work around it or report the blocker; do not pretend it happened.",
		});
	}
}
