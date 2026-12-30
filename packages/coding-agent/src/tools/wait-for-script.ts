/**
 * `wait_for_script` — inspect, wait on, or kill background `run_code` scripts
 * started with `background: true` or `// @script: {"startInBackground": true}`.
 */

import { type } from "@musepi/musepi-type";
import type { AgentTool, AgentToolResult } from "@musepi/pi-agent-core";
import type { EvalStatusEvent } from "../eval/types";
import waitForScriptDescription from "../prompts/tools/wait_for_script.md" with { type: "text" };
import type { ToolSession } from "./contract";
import type { RunCodeSubCallRecord } from "./run-code";
import { getRunCodeJobRegistry, type RunCodeJobSnapshot, type RunCodeJobStatus } from "./run-code-jobs";
import { ToolAbortError, ToolError } from "./tool-errors";

export const WAIT_FOR_SCRIPT_DEFAULT_TIMEOUT_S = 30;

const waitForScriptSchema = type({
	action: type('"wait" | "status" | "kill"').describe(
		'Operation to perform: "wait" for completion, "status" snapshot without waiting, or "kill" the running script.',
	),
	scriptId: type("string").describe("Background script ID (full ID or unambiguous prefix returned by run_code)."),
	"timeout?": type("number").describe(
		`Wait window in seconds when action is "wait"; 0 disables timeout. Defaults to ${WAIT_FOR_SCRIPT_DEFAULT_TIMEOUT_S}s.`,
	),
});

export type WaitForScriptToolParams = typeof waitForScriptSchema.infer;

export type WaitForScriptToolDetails = {
	scriptId: string;
	status: RunCodeJobStatus;
	durationMs: number;
	outputLogPath?: string;
	exitCode?: number;
	error?: string;
	title?: string;
	truncated?: boolean;
	totalCodePoints?: number;
	statusEvents?: EvalStatusEvent[];
	totalStatusEvents?: number;
	subCalls?: RunCodeSubCallRecord[];
	totalSubCalls?: number;
	droppedSubCalls?: number;
	isError?: boolean;
};

function formatSnapshotText(snapshot: RunCodeJobSnapshot): string {
	const label = snapshot.title ? ` (${snapshot.title})` : "";
	const header = `Script ${snapshot.scriptId}${label}: ${snapshot.status} (${snapshot.durationMs}ms)`;
	const parts: string[] = [header];
	if (snapshot.error && snapshot.status !== "running") {
		parts.push(`Error: ${snapshot.error}`);
	}
	if (snapshot.outputLogPath) {
		parts.push(`Full output log: ${snapshot.outputLogPath}`);
	}
	if (snapshot.output) {
		parts.push(snapshot.output);
	}
	return parts.join("\n");
}

function toDetails(snapshot: RunCodeJobSnapshot): WaitForScriptToolDetails {
	const isError = snapshot.status === "error";
	return {
		scriptId: snapshot.scriptId,
		status: snapshot.status,
		durationMs: snapshot.durationMs,
		...(snapshot.outputLogPath ? { outputLogPath: snapshot.outputLogPath } : {}),
		...(snapshot.exitCode !== undefined ? { exitCode: snapshot.exitCode } : {}),
		...(snapshot.error !== undefined ? { error: snapshot.error } : {}),
		...(snapshot.title !== undefined ? { title: snapshot.title } : {}),
		...(snapshot.truncated ? { truncated: snapshot.truncated } : {}),
		...(snapshot.totalCodePoints !== undefined ? { totalCodePoints: snapshot.totalCodePoints } : {}),
		...(snapshot.statusEvents ? { statusEvents: snapshot.statusEvents } : {}),
		...(snapshot.totalStatusEvents !== undefined ? { totalStatusEvents: snapshot.totalStatusEvents } : {}),
		...(snapshot.subCalls ? { subCalls: snapshot.subCalls } : {}),
		...(snapshot.totalSubCalls !== undefined ? { totalSubCalls: snapshot.totalSubCalls } : {}),
		...(snapshot.droppedSubCalls !== undefined ? { droppedSubCalls: snapshot.droppedSubCalls } : {}),
		...(isError ? { isError: true } : {}),
	};
}

export class WaitForScriptTool implements AgentTool<typeof waitForScriptSchema> {
	readonly name = "wait_for_script";
	readonly label = "Wait For Script";
	readonly description = waitForScriptDescription.trim();
	readonly approval = "read" as const;
	readonly strict = true;
	readonly interruptible = true;
	readonly parameters = waitForScriptSchema;

	constructor(private readonly session: ToolSession | null) {}

	async execute(
		_toolCallId: string,
		params: WaitForScriptToolParams,
		signal?: AbortSignal,
	): Promise<AgentToolResult<WaitForScriptToolDetails>> {
		if (!this.session) {
			throw new ToolError("wait_for_script tool requires a session");
		}
		if (!this.session.codeMode || this.session.codeMode === "off") {
			throw new ToolError("wait_for_script is not enabled for this session (code mode is off).");
		}
		if (signal?.aborted) {
			throw new ToolAbortError();
		}

		const registry = getRunCodeJobRegistry(this.session);
		let snapshot: RunCodeJobSnapshot;

		if (params.action === "status") {
			snapshot = registry.status(params.scriptId);
		} else if (params.action === "kill") {
			snapshot = registry.kill(params.scriptId);
		} else {
			const rawTimeout = params.timeout ?? WAIT_FOR_SCRIPT_DEFAULT_TIMEOUT_S;
			if (!Number.isFinite(rawTimeout) || rawTimeout < 0) {
				throw new ToolError("timeout must be a non-negative finite number of seconds.");
			}
			const maxTimeout = this.session.settings.get("tools.maxTimeout");
			const timeoutS =
				rawTimeout === 0
					? 0
					: maxTimeout !== undefined && maxTimeout > 0
						? Math.min(rawTimeout, maxTimeout)
						: rawTimeout;
			snapshot = await registry.wait(params.scriptId, timeoutS * 1000, signal);
		}

		const details = toDetails(snapshot);
		return {
			content: [{ type: "text", text: formatSnapshotText(snapshot) }],
			details,
			...(details.isError ? { isError: true } : {}),
		};
	}
}
