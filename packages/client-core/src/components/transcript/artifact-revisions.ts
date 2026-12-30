/**
 * Pure transcript artifact revision & repair superseding index.
 *
 * Groups repeated `widget` tool calls that share an explicit `id` (or the same
 * normalized `title` for non-answered pages) and tracks `ui-block-repair` turns
 * that successfully produced replacement ```ui blocks.
 *
 * Derived solely from the immutable session entry list — never mutates stored
 * messages, and switching preview versions never rewrites history.
 */

import type { ToolResultMessage } from "@musepi/pi-wire";
import { hashUiBlockSource } from "../../ui-blocks/render.js";
import { type WidgetPayload, widgetPayloadFromResult } from "./widget-standalone.js";

export interface WidgetRevisionEntry {
	toolCallId: string;
	/** 1-based version number among renderable revisions for this artifact. */
	version: number;
	payload: WidgetPayload;
	timestamp?: string;
	/** True when this revision came from a hidden `ui-block-repair` turn. */
	repaired?: boolean;
}

export interface WidgetRevisionInfo {
	artifactKey: string;
	/** 1-based version number of this call (0 for a failed attempt before any valid revision). */
	version: number;
	/** Total number of valid renderable revisions in the group. */
	totalVersions: number;
	/** Latest valid revision number. */
	latestVersion: number;
	/** Display title of the latest revision (used by superseded summary bars). */
	latestTitle?: string;
	/** True for the single winning visible revision of the group. */
	isLatest: boolean;
	/** True when superseded by a newer valid call inside the SAME user turn. */
	sameTurnSuperseded: boolean;
	/** True when the winning newer revision came from a `ui-block-repair` turn. */
	repairedByLater: boolean;
	/** Ordered list of all renderable revisions in this group (length >= 1). */
	versions: readonly WidgetRevisionEntry[];
}

export interface ArtifactRevisions {
	widgetByCallId: ReadonlyMap<string, WidgetRevisionInfo>;
	supersededUiBlocks: ReadonlySet<string>;
}

const EMPTY_WIDGET_MAP: ReadonlyMap<string, WidgetRevisionInfo> = new Map();
const EMPTY_HASH_SET: ReadonlySet<string> = new Set();

export const EMPTY_ARTIFACT_REVISIONS: ArtifactRevisions = {
	widgetByCallId: EMPTY_WIDGET_MAP,
	supersededUiBlocks: EMPTY_HASH_SET,
};

/** Derive the stable grouping key for a `widget` call, or null when ungrouped. */
export function widgetArtifactKey(info: {
	id?: string;
	title?: string;
	awaitAnswer?: boolean;
	answered?: boolean;
}): string | null {
	const id = typeof info.id === "string" ? info.id.trim().toLowerCase() : "";
	if (id) return `id:${id}`;
	// Distinct decision forms that already captured a user's answer stay put
	// unless the caller explicitly reused the same `id`.
	if (info.awaitAnswer && info.answered) return null;
	const title = typeof info.title === "string" ? info.title.trim().toLowerCase().replace(/\s+/g, " ") : "";
	if (title) return `title:${title}`;
	return null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

function extractText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	let out = "";
	for (const block of content) {
		const rec = asRecord(block);
		if (rec?.type === "text" && typeof rec.text === "string") {
			out += `${out ? "\n" : ""}${rec.text}`;
		}
	}
	return out;
}

/** Extract ```ui / ```openui fenced block bodies from assistant text. */
function extractUiFenceSources(text: string): string[] {
	const out: string[] = [];
	const re = /^```(?:ui|openui|openui-lang)\s*\r?\n([\s\S]*?)^```\s*$/gm;
	for (const match of text.matchAll(re)) {
		if (typeof match[1] === "string") out.push(match[1]);
	}
	return out;
}

/** Extract quoted ```text blocks from a repair request message (fallback for
 *  legacy/batched `ui-block-repair` entries lacking `details.blockHash`). */
function extractQuotedRepairSources(text: string): string[] {
	const out: string[] = [];
	const re = /```text\r?\n([\s\S]*?)\r?\n```/g;
	for (const match of text.matchAll(re)) {
		if (typeof match[1] === "string" && match[1].trim()) out.push(match[1].trim());
	}
	return out;
}

interface RawWidgetCall {
	toolCallId: string;
	turnIndex: number;
	inRepairTurn: boolean;
	timestamp?: string;
	key: string;
	payload: WidgetPayload | null;
}

/**
 * Compute widget revision groups and superseded ```ui block hashes from the
 * session entry array in a single linear pass.
 */
export function computeArtifactRevisions(entries: readonly unknown[]): ArtifactRevisions {
	if (entries.length === 0) return EMPTY_ARTIFACT_REVISIONS;

	const resultsByCallId = new Map<string, ToolResultMessage>();
	for (const raw of entries) {
		const entry = asRecord(raw);
		if (entry?.type !== "message") continue;
		const msg = asRecord(entry.message);
		if (msg?.role !== "toolResult") continue;
		const callId = typeof msg.toolCallId === "string" ? msg.toolCallId : "";
		if (callId) resultsByCallId.set(callId, msg as unknown as ToolResultMessage);
	}

	const callsByKey = new Map<string, RawWidgetCall[]>();
	const supersededUiBlocks = new Set<string>();

	let turnIndex = 0;
	let inRepairTurn = false;
	let lastAssistantUiHashes: string[] = [];
	let lastAssistantUiByTrimmed = new Map<string, string>();
	let pendingRepairHashes: string[] = [];

	for (const raw of entries) {
		const entry = asRecord(raw);
		if (!entry) continue;
		const timestamp = typeof entry.timestamp === "string" ? entry.timestamp : undefined;

		if (entry.type === "custom_message" && entry.customType === "ui-block-repair") {
			turnIndex += 1;
			inRepairTurn = true;
			const details = asRecord(entry.details);
			const targetKind = details?.targetKind;
			const blockHash = typeof details?.blockHash === "string" ? details.blockHash.trim() : "";
			if (blockHash) {
				pendingRepairHashes.push(blockHash);
			} else if (targetKind !== "widget") {
				const quoted = extractQuotedRepairSources(extractText(entry.content));
				for (const source of quoted) {
					const matched = lastAssistantUiByTrimmed.get(source);
					if (matched) pendingRepairHashes.push(matched);
				}
				// Single-block fallback when formatting differs slightly.
				if (pendingRepairHashes.length === 0 && quoted.length === 0 && lastAssistantUiHashes.length === 1) {
					pendingRepairHashes.push(lastAssistantUiHashes[0]!);
				}
			}
			continue;
		}

		if (entry.type !== "message") continue;
		const msg = asRecord(entry.message);
		if (!msg) continue;

		if (msg.role === "user") {
			turnIndex += 1;
			inRepairTurn = false;
			pendingRepairHashes = [];
			continue;
		}

		if (msg.role !== "assistant") continue;
		const content = Array.isArray(msg.content) ? msg.content : [];

		// If this assistant message is inside a repair turn and actually emits a
		// replacement ```ui block, mark the targeted earlier block(s) superseded.
		const text = extractText(content);
		const uiSources = extractUiFenceSources(text);
		if (uiSources.length > 0) {
			const nextHashes: string[] = [];
			const nextByTrimmed = new Map<string, string>();
			for (const src of uiSources) {
				const h = hashUiBlockSource(src);
				nextHashes.push(h);
				nextByTrimmed.set(src.trim(), h);
			}
			if (inRepairTurn && pendingRepairHashes.length > 0) {
				const replacementSet = new Set(nextHashes);
				for (const oldHash of pendingRepairHashes) {
					if (!replacementSet.has(oldHash)) supersededUiBlocks.add(oldHash);
				}
				pendingRepairHashes = [];
			}
			lastAssistantUiHashes = nextHashes;
			lastAssistantUiByTrimmed = nextByTrimmed;
		}

		for (const rawBlock of content) {
			const block = asRecord(rawBlock);
			if (block?.type !== "toolCall") continue;
			const blockName = typeof block.name === "string" ? block.name : "";
			const blockId = typeof block.id === "string" ? block.id : "";
			if (!blockId) continue;

			const recordWidgetCall = (
				toolCallId: string,
				args: Record<string, unknown> | null,
				result: ToolResultMessage | undefined,
			): void => {
				const details = asRecord(result?.details);
				const payload = widgetPayloadFromResult(result);
				const id = payload?.id ?? (typeof args?.id === "string" ? args.id : undefined);
				const title = payload?.title ?? (typeof args?.title === "string" ? args.title : undefined);
				const awaitAnswer = details?.awaitAnswer === true || args?.awaitAnswer === true;
				const answered = asRecord(details?.answer) !== null;
				const key = widgetArtifactKey({ id, title, awaitAnswer, answered });
				if (!key) return;
				let group = callsByKey.get(key);
				if (!group) {
					group = [];
					callsByKey.set(key, group);
				}
				group.push({
					toolCallId,
					turnIndex,
					inRepairTurn,
					timestamp,
					key,
					payload,
				});
			};

			if (blockName === "widget") {
				recordWidgetCall(blockId, asRecord(block.arguments), resultsByCallId.get(blockId));
			} else if (blockName === "run_code" || blockName === "wait_for_script") {
				const runDetails = asRecord(resultsByCallId.get(blockId)?.details);
				const subCalls = Array.isArray(runDetails?.subCalls) ? runDetails.subCalls : [];
				for (const rawSub of subCalls) {
					const sub = asRecord(rawSub);
					if (sub?.name !== "widget") continue;
					const subId = typeof sub.toolCallId === "string" ? sub.toolCallId : "";
					if (!subId) continue;
					const subResult = asRecord(sub.result) as unknown as ToolResultMessage | null;
					recordWidgetCall(subId, asRecord(sub.args), subResult ?? undefined);
				}
			}
		}
	}

	const widgetByCallId = new Map<string, WidgetRevisionInfo>();
	for (const [key, calls] of callsByKey) {
		if (calls.length < 2) continue;
		const versions: WidgetRevisionEntry[] = [];
		const versionByCallId = new Map<string, number>();
		for (const call of calls) {
			if (!call.payload) continue;
			const version = versions.length + 1;
			versionByCallId.set(call.toolCallId, version);
			versions.push({
				toolCallId: call.toolCallId,
				version,
				payload: call.payload,
				...(call.timestamp ? { timestamp: call.timestamp } : {}),
				...(call.inRepairTurn ? { repaired: true } : {}),
			});
		}
		if (versions.length === 0) continue;
		const latestEntry = versions[versions.length - 1]!;
		const latestCall = calls.find(call => call.toolCallId === latestEntry.toolCallId)!;
		const latestTitle = latestEntry.payload.title;

		for (const call of calls) {
			const isLatest = call.toolCallId === latestEntry.toolCallId;
			const callVersion = versionByCallId.get(call.toolCallId) ?? 0;
			// Only supersede calls that appeared BEFORE the latest valid call.
			const callIdx = calls.indexOf(call);
			const latestIdx = calls.indexOf(latestCall);
			if (callIdx > latestIdx) {
				// A trailing still-running or failed call stays visible as-is.
				continue;
			}
			widgetByCallId.set(call.toolCallId, {
				artifactKey: key,
				version: callVersion,
				totalVersions: versions.length,
				latestVersion: latestEntry.version,
				...(latestTitle ? { latestTitle } : {}),
				isLatest,
				sameTurnSuperseded: !isLatest && call.turnIndex === latestCall.turnIndex,
				repairedByLater: !isLatest && latestCall.inRepairTurn,
				versions,
			});
		}
	}

	if (widgetByCallId.size === 0 && supersededUiBlocks.size === 0) {
		return EMPTY_ARTIFACT_REVISIONS;
	}
	return { widgetByCallId, supersededUiBlocks };
}
