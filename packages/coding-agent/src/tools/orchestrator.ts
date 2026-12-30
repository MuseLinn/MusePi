/**
 * Orchestrator control tools — structured handoff primitives between the
 * read-only Planner phase and the writable Executor phase.
 *
 * Mounted dynamically by SessionTools only while a session is armed in
 * `mode: "orchestrator"`, so non-orchestrator sessions pay zero schema tokens.
 */
import { type } from "@musepi/musepi-type";
import type { AgentTool, AgentToolResult } from "@musepi/pi-agent-core";
import { Text } from "@musepi/pi-tui";
import { prompt } from "@musepi/pi-utils";
import type { RenderResultOptions } from "../extensibility/custom-tools/types";
import orchestratorHandoffDescription from "../prompts/tools/orchestrator-handoff.md" with { type: "text" };
import orchestratorReplanDescription from "../prompts/tools/orchestrator-replan.md" with { type: "text" };
import { replaceTabs, TRUNCATE_LENGTHS, truncateToWidth } from "../render/render-utils";
import type { Theme } from "../render/theme/theme";
import { renderStatusLine } from "../tui";
import type { ToolSession } from "./contract";
import { ORCHESTRATOR_HANDOFF_TOOL_NAME, ORCHESTRATOR_REPLAN_TOOL_NAME } from "./run-code-callable";
import { ToolError } from "./tool-errors";

export { ORCHESTRATOR_HANDOFF_TOOL_NAME, ORCHESTRATOR_REPLAN_TOOL_NAME };
export const ORCHESTRATOR_TOOL_NAMES = [ORCHESTRATOR_HANDOFF_TOOL_NAME, ORCHESTRATOR_REPLAN_TOOL_NAME] as const;

const handoffSchema = type({
	plan: type("string > 0").describe(
		"concrete implementation plan with ordered steps, files, and verification commands",
	),
	"replan_if?": type("string").describe("explicit conditions requiring the Executor to call orchestrator_replan"),
});

const replanSchema = type({
	reason: type("string > 0").describe("why control is returning to the Planner"),
	"completed?": type("string").describe("concise summary of steps already completed"),
});

export type OrchestratorToolDetails =
	| {
			action: "handoff";
			plan: string;
			replanIf?: string;
			targetModel?: string;
	  }
	| {
			action: "replan";
			reason: string;
			completed?: string;
			plannerModel?: string;
	  };

function formatModelLabel(info: { provider?: string; id: string } | null | undefined): string | undefined {
	if (!info?.id) return undefined;
	return info.provider ? `${info.provider}/${info.id}` : info.id;
}

function summarizeOneLine(text: string, maxChars: number = TRUNCATE_LENGTHS.LINE): string {
	const clean = replaceTabs(text).replace(/\s+/g, " ").trim();
	return truncateToWidth(clean, maxChars);
}

/**
 * Transitions Orchestrator mode from read-only Planner/Review into writable
 * Executor mode with an explicit, structured plan payload.
 */
export class OrchestratorHandoffTool implements AgentTool<typeof handoffSchema, OrchestratorToolDetails> {
	readonly name = ORCHESTRATOR_HANDOFF_TOOL_NAME;
	readonly approval = "read" as const;
	readonly loadMode = "essential" as const;
	readonly strict = true;
	readonly intent = "omit" as const;
	readonly label = "Handoff";
	readonly summary = "Transfer control from Planner to Executor with a plan";
	readonly description = prompt.render(orchestratorHandoffDescription);
	readonly parameters = handoffSchema;

	constructor(private readonly session: ToolSession) {}

	async execute(
		_toolCallId: string,
		params: typeof handoffSchema.infer,
	): Promise<AgentToolResult<OrchestratorToolDetails>> {
		const state = this.session.getOrchestratorState?.();
		if (!state?.enabled || state.mode !== "orchestrator") {
			throw new ToolError("Orchestrator mode is not active.");
		}
		if (state.phase === "executor") {
			throw new ToolError("Already in the Executor phase. Use orchestrator_replan to return to the Planner.");
		}
		const plan = params.plan.trim();
		if (!plan) {
			throw new ToolError("plan must be non-empty.");
		}
		const replanIf = params.replan_if?.trim() || undefined;
		const targetModel = formatModelLabel(state.target);
		const targetSuffix = targetModel ? ` (${targetModel})` : "";
		return {
			content: [
				{
					type: "text",
					text: `Plan recorded. Handing off execution${targetSuffix} with mutating tools unlocked.`,
				},
			],
			details: {
				action: "handoff",
				plan,
				...(replanIf ? { replanIf } : {}),
				...(targetModel ? { targetModel } : {}),
			},
		};
	}
}

/**
 * Returns control from writable Executor mode back to the read-only Planner
 * model when blocked, contradicted, or hitting a `replan_if` condition.
 */
export class OrchestratorReplanTool implements AgentTool<typeof replanSchema, OrchestratorToolDetails> {
	readonly name = ORCHESTRATOR_REPLAN_TOOL_NAME;
	readonly approval = "read" as const;
	readonly loadMode = "essential" as const;
	readonly strict = true;
	readonly intent = "omit" as const;
	readonly label = "Re-plan";
	readonly summary = "Return control from Executor to Planner for re-planning";
	readonly description = prompt.render(orchestratorReplanDescription);
	readonly parameters = replanSchema;

	constructor(private readonly session: ToolSession) {}

	async execute(
		_toolCallId: string,
		params: typeof replanSchema.infer,
	): Promise<AgentToolResult<OrchestratorToolDetails>> {
		const state = this.session.getOrchestratorState?.();
		if (!state?.enabled || state.mode !== "orchestrator") {
			throw new ToolError("Orchestrator mode is not active.");
		}
		if (state.phase !== "executor") {
			throw new ToolError("Already in a read-only Planner phase. Use orchestrator_handoff to dispatch execution.");
		}
		const reason = params.reason.trim();
		if (!reason) {
			throw new ToolError("reason must be non-empty.");
		}
		const completed = params.completed?.trim() || undefined;
		const plannerModel = formatModelLabel(state.planner);
		const plannerSuffix = plannerModel ? ` (${plannerModel})` : "";
		return {
			content: [
				{
					type: "text",
					text: `Returning control to Planner${plannerSuffix} for re-plan: ${reason}`,
				},
			],
			details: {
				action: "replan",
				reason,
				...(completed ? { completed } : {}),
				...(plannerModel ? { plannerModel } : {}),
			},
		};
	}
}

/** Instantiate the Orchestrator control tools for a session. */
export function createOrchestratorTools(session: ToolSession): AgentTool[] {
	return [new OrchestratorHandoffTool(session) as AgentTool, new OrchestratorReplanTool(session) as AgentTool];
}

export const orchestratorToolRenderer = {
	mergeCallAndResult: true,
	renderCall(args: unknown, _options: RenderResultOptions, theme: Theme): Text {
		const record = (args ?? {}) as Record<string, unknown>;
		const isReplan = typeof record.reason === "string" && typeof record.plan !== "string";
		const title = isReplan ? "Orchestrator re-plan" : "Orchestrator handoff";
		const detail = isReplan
			? summarizeOneLine(typeof record.reason === "string" ? record.reason : "")
			: summarizeOneLine(typeof record.plan === "string" ? record.plan : "");
		return new Text(renderStatusLine({ icon: "pending", title, description: detail || undefined }, theme), 0, 0);
	},
	renderResult(
		result: { content: Array<{ type: string; text?: string }>; details?: unknown; isError?: boolean },
		_options: RenderResultOptions,
		theme: Theme,
	): Text {
		const details = result.details as OrchestratorToolDetails | undefined;
		if (result.isError) {
			const msg = summarizeOneLine(result.content.find(c => c.type === "text")?.text ?? "failed");
			return new Text(renderStatusLine({ icon: "error", title: "Orchestrator", description: msg }, theme), 0, 0);
		}
		if (details?.action === "replan") {
			const target = details.plannerModel ? ` → ${summarizeOneLine(details.plannerModel, 40)}` : "";
			return new Text(
				renderStatusLine(
					{
						icon: "warning",
						title: `Re-plan${target}`,
						description: summarizeOneLine(details.reason),
					},
					theme,
				),
				0,
				0,
			);
		}
		const target = details?.targetModel ? ` → ${summarizeOneLine(details.targetModel, 40)}` : "";
		return new Text(
			renderStatusLine(
				{
					icon: "success",
					title: `Handoff${target}`,
					description: details?.plan ? summarizeOneLine(details.plan) : undefined,
				},
				theme,
			),
			0,
			0,
		);
	},
};
