/**
 * Pure cross-mode history projection: converts historical `run_code` calls and
 * their persisted `subCalls`/`statusEvents` into equivalent direct tool-call /
 * tool-result message pairs while hiding `wait_for_script` orchestration calls.
 *
 * Input messages are never mutated.
 */

import type { AgentMessage } from "@musepi/pi-agent-core";
import type { AssistantMessage, TextContent, ToolCall, ToolResultMessage } from "@musepi/pi-ai";
import { EVAL_TIMEOUT_PAUSE_OP, EVAL_TIMEOUT_RESUME_OP } from "../eval/bridge-timeout";
import { EVAL_SUBCALL_OP } from "../eval/js/tool-bridge";
import type { EvalStatusEvent } from "../eval/types";
import type { RunCodeSubCallRecord, RunCodeToolDetails } from "./run-code";

function isInternalStatusOp(op: string): boolean {
	return (
		op === EVAL_SUBCALL_OP ||
		op === EVAL_TIMEOUT_PAUSE_OP ||
		op === EVAL_TIMEOUT_RESUME_OP ||
		op === "log" ||
		op === "phase" ||
		op === "env"
	);
}

interface ProjectedPair {
	call: ToolCall;
	result: ToolResultMessage;
}

function asArgsRecord(value: unknown): Record<string, unknown> {
	if (value && typeof value === "object" && !Array.isArray(value)) {
		return value as Record<string, unknown>;
	}
	return {};
}

function parseArgsPreview(preview: unknown): Record<string, unknown> {
	if (typeof preview !== "string" || !preview.trim().startsWith("{")) return {};
	try {
		return asArgsRecord(JSON.parse(preview));
	} catch {
		return {};
	}
}

function textFromResultMessage(msg: ToolResultMessage | undefined): string {
	if (!msg) return "";
	return msg.content
		.filter((block): block is TextContent => block.type === "text" && typeof block.text === "string")
		.map(block => block.text)
		.join("");
}

function projectFromSubCall(sub: RunCodeSubCallRecord, fallbackId: string, fallbackTimestamp: number): ProjectedPair {
	const id = sub.toolCallId || fallbackId;
	const call: ToolCall = {
		type: "toolCall",
		id,
		name: sub.name,
		arguments: asArgsRecord(sub.args),
	};
	if (sub.result) {
		const result: ToolResultMessage = {
			role: "toolResult",
			toolCallId: id,
			toolName: sub.result.toolName || sub.name,
			content: [...sub.result.content],
			...(sub.result.details !== undefined ? { details: sub.result.details } : {}),
			isError: sub.result.isError === true,
			timestamp: typeof sub.result.timestamp === "number" ? sub.result.timestamp : fallbackTimestamp,
		};
		return { call, result };
	}
	return {
		call,
		result: {
			role: "toolResult",
			toolCallId: id,
			toolName: sub.name,
			content: [{ type: "text", text: sub.running ? "[incomplete sub-call]" : "" }],
			isError: false,
			timestamp: typeof sub.startedAt === "number" ? sub.startedAt : fallbackTimestamp,
		},
	};
}

function projectFromStatusEvent(
	event: EvalStatusEvent,
	fallbackId: string,
	fallbackTimestamp: number,
): ProjectedPair | null {
	if (isInternalStatusOp(event.op)) return null;
	const toolName = typeof event.tool === "string" ? event.tool : undefined;
	if (!toolName) return null;
	const id = typeof event.toolCallId === "string" && event.toolCallId.length > 0 ? event.toolCallId : fallbackId;
	const isError = event.ok === false || event.status === "error" || event.hasError === true;
	const text =
		(isError && typeof event.error === "string" && event.error) ||
		(typeof event.outputPreview === "string" && event.outputPreview) ||
		(typeof event.preview === "string" && event.preview) ||
		(typeof event.output === "string" && event.output) ||
		(typeof event.summary === "string" && event.summary) ||
		"";
	const timestamp =
		typeof event.startedAt === "number"
			? event.startedAt + (typeof event.durationMs === "number" ? event.durationMs : 0)
			: fallbackTimestamp;
	return {
		call: {
			type: "toolCall",
			id,
			name: toolName,
			arguments: parseArgsPreview(event.argsPreview),
		},
		result: {
			role: "toolResult",
			toolCallId: id,
			toolName,
			content: text ? [{ type: "text", text }] : [],
			isError,
			timestamp,
		},
	};
}

function expandRunCodeCall(
	runCodeCall: ToolCall,
	resultMsg: ToolResultMessage | undefined,
): { pairs: ProjectedPair[]; fallbackText?: string; dropSilently: boolean } {
	const details =
		resultMsg?.details && typeof resultMsg.details === "object"
			? (resultMsg.details as RunCodeToolDetails)
			: undefined;
	const pairs: ProjectedPair[] = [];
	const seenIds = new Set<string>();

	const subCalls = Array.isArray(details?.subCalls) ? details.subCalls : [];
	for (let i = 0; i < subCalls.length; i++) {
		const sub = subCalls[i]!;
		if (!sub || typeof sub.name !== "string" || !sub.name) continue;
		const pair = projectFromSubCall(sub, `${runCodeCall.id}:sub:${i}`, resultMsg?.timestamp ?? 0);
		seenIds.add(pair.call.id);
		pairs.push(pair);
	}

	const statusEvents = Array.isArray(details?.statusEvents) ? details.statusEvents : [];
	for (let i = 0; i < statusEvents.length; i++) {
		const event = statusEvents[i]!;
		if (!event || typeof event !== "object") continue;
		const eventId = typeof event.toolCallId === "string" ? event.toolCallId : "";
		if (eventId && seenIds.has(eventId)) continue;
		const pair = projectFromStatusEvent(event, `${runCodeCall.id}:evt:${i}`, resultMsg?.timestamp ?? 0);
		if (!pair) continue;
		seenIds.add(pair.call.id);
		pairs.push(pair);
	}

	if (pairs.length > 0) {
		return { pairs, dropSilently: false };
	}
	if (details?.background === true) {
		return { pairs: [], dropSilently: true };
	}
	const text = textFromResultMessage(resultMsg).trim();
	return {
		pairs: [],
		...(text ? { fallbackText: `[run_code output]\n${text}` } : {}),
		dropSilently: text.length === 0,
	};
}

/**
 * Project a message sequence into direct-tool history suitable when switching
 * a session away from `run_code` / `code-only` mode.
 */
export function projectMessagesForDirectMode(messages: readonly AgentMessage[]): AgentMessage[] {
	const resultsByCallId = new Map<string, ToolResultMessage>();
	for (const message of messages) {
		if (message.role === "toolResult") {
			resultsByCallId.set(message.toolCallId, message as ToolResultMessage);
		}
	}

	const hiddenResultIds = new Set<string>();
	const expandedResults = new Map<string, ToolResultMessage[]>();
	const output: AgentMessage[] = [];

	for (const message of messages) {
		if (message.role === "assistant") {
			const assistant = message as AssistantMessage;
			const nextContent: AssistantMessage["content"] = [];
			let changed = false;

			for (const block of assistant.content) {
				if (block.type !== "toolCall") {
					nextContent.push(block);
					continue;
				}
				if (block.name === "wait_for_script") {
					hiddenResultIds.add(block.id);
					changed = true;
					continue;
				}
				if (block.name !== "run_code") {
					nextContent.push(block);
					continue;
				}
				changed = true;
				hiddenResultIds.add(block.id);
				const paired = resultsByCallId.get(block.id);
				const expanded = expandRunCodeCall(block, paired);
				if (expanded.pairs.length > 0) {
					for (const pair of expanded.pairs) {
						nextContent.push(pair.call);
					}
					expandedResults.set(
						block.id,
						expanded.pairs.map(pair => pair.result),
					);
				} else if (expanded.fallbackText) {
					nextContent.push({ type: "text", text: expanded.fallbackText });
				}
			}

			if (!changed) {
				output.push(assistant);
			} else if (nextContent.length > 0) {
				output.push({ ...assistant, content: nextContent });
			}
			continue;
		}

		if (message.role === "toolResult") {
			const toolResult = message as ToolResultMessage;
			const replacements = expandedResults.get(toolResult.toolCallId);
			if (replacements) {
				output.push(...replacements);
				expandedResults.delete(toolResult.toolCallId);
				continue;
			}
			if (hiddenResultIds.has(toolResult.toolCallId)) {
				continue;
			}
		}

		output.push(message);
	}

	// If a projected `run_code` call had no matching toolResult message in the
	// input, append its synthesized results so toolCall/toolResult adjacency stays valid.
	for (const pending of expandedResults.values()) {
		output.push(...pending);
	}

	return output;
}
