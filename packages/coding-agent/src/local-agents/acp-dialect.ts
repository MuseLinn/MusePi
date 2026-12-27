/**
 * Lightweight per-engine ACP dialect hooks (Orca `src/main/acp/acp-dialects/`
 * parity, scoped to high-value normalization without a heavy 20-CLI matrix).
 *
 * Unknown engines fall back to default no-op behavior; dialects only patch
 * documented vendor quirks (tool output normalization, cross-folder load
 * refusals, launch environment guards).
 */

import type { ToolCall, ToolCallUpdate } from "@musepi/pi-utils/acp";
import { parseProfileEngineRef } from "./profiles";

export interface AcpDialect {
	/** Default launch env applied before profile/user overrides. */
	readonly defaultEnv?: Readonly<Record<string, string>>;
	/** Normalize vendor-specific `rawOutput` shapes onto shared `stdout`/`stderr`/`exitCode` fields. */
	normalizeToolUpdate?<T extends ToolCall | ToolCallUpdate>(update: T): T;
	/** Identify a `session/load` refusal caused by the saved session belonging to another folder. */
	isSessionInOtherFolder?(error: unknown, sessionId: string, cwd: string): boolean;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
	if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
	return value as Record<string, unknown>;
}

/**
 * OpenCode ACP dialect:
 * - `OPENCODE_ENABLE_QUESTION_TOOL=false`: OpenCode 1.x cannot answer ACP
 *   question prompts; OpenCode 2.x ignores this guard and negotiates form
 *   elicitation normally.
 * - `normalizeToolUpdate`: lifts `rawOutput.output` / `rawOutput.metadata.output`
 *   and `rawOutput.metadata.exit` onto shared `stdout` / `exitCode` fields.
 * - `isSessionInOtherFolder`: recognizes OpenCode 2.x `-32602` load refusals
 *   carrying `{ sessionId, cwd }`.
 */
const OPENCODE_DIALECT: AcpDialect = {
	defaultEnv: {
		OPENCODE_CLIENT: "acp",
		OPENCODE_ENABLE_QUESTION_TOOL: "false",
	},
	normalizeToolUpdate<T extends ToolCall | ToolCallUpdate>(update: T): T {
		const rawOutput = asRecord(update.rawOutput);
		if (!rawOutput) return update;
		const metadata = asRecord(rawOutput.metadata);
		const output =
			typeof rawOutput.output === "string"
				? rawOutput.output
				: typeof metadata?.output === "string"
					? metadata.output
					: undefined;
		const hasSharedOutput =
			rawOutput.stdout !== undefined || rawOutput.stderr !== undefined || rawOutput.output_for_prompt !== undefined;
		const hasSharedExitCode = rawOutput.exitCode !== undefined || rawOutput.exit_code !== undefined;
		const exitCode =
			typeof metadata?.exit === "number" && Number.isInteger(metadata.exit) ? metadata.exit : undefined;
		if ((output === undefined || hasSharedOutput) && (exitCode === undefined || hasSharedExitCode)) {
			return update;
		}
		return {
			...update,
			rawOutput: {
				...rawOutput,
				...(output !== undefined && !hasSharedOutput ? { stdout: output } : {}),
				...(exitCode !== undefined && !hasSharedExitCode ? { exitCode } : {}),
			},
		};
	},
	isSessionInOtherFolder(error: unknown, sessionId: string, cwd: string): boolean {
		const err = asRecord(error);
		if (!err || err.code !== -32602) return false;
		const data = asRecord(err.data);
		return data?.sessionId === sessionId && data?.cwd === cwd;
	},
};

const DIALECTS: Readonly<Record<string, AcpDialect>> = {
	opencode: OPENCODE_DIALECT,
};

/** Resolve the dialect for a base engine id or `engine@profile` reference. */
export function resolveAcpDialect(engineId: string | undefined): AcpDialect | undefined {
	if (!engineId) return undefined;
	const baseId = parseProfileEngineRef(engineId.trim()).engineId;
	return DIALECTS[baseId];
}
