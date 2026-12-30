/**
 * `run_code` (Code Mode) — structured orchestration card.
 *
 * Replaces raw JSON parameter dumps with:
 * - Header: semantic `title`, shared activity label, or inferred
 *   `tools.<name>()` / `tools["mcp__..."]()` call, aggregated inner-tool badges
 *   from live `statusEvents`, background/failure pills, and duration.
 * - Body: interactive expandable inner-call rows (collapsing consecutive
 *   identical ok calls to `×N`, keeping MCP namespace pills, delegating
 *   `edit`/`apply_patch` `fileDiffs` and structured process calls to native
 *   `ToolRenderer` views via `resolveToolRenderer`, falling back to sanitized
 *   `Output` for thin legacy events), pagination past 24 rows, P2 notices
 *   (`preflightError`, `background`, `droppedSubCalls`, `outputLogPath`), and
 *   a TS/JS-aware code disclosure with wrap toggle and copy feedback.
 */
import type { ReactNode } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { ImageStatusGrid, type ImageStatusSlot } from "../../components/transcript/image-status-grid";
import { WidgetCard, type WidgetPayload } from "../../components/transcript/widget-standalone";
import { t } from "../../i18n/index.js";
import { fmtDuration } from "../../lib/format";
import { canOpenFileInPanel, isOpenableLocalPath, openFileInPanel } from "../../lib/open-file-panel.js";
import { type ToolActivityKind, toolActivityKind } from "../../lib/tool-activity";
import {
	Badge,
	Badges,
	DiffBlock,
	InvalidArg,
	Note,
	Output,
	PathText,
	ResultImages,
	ResultVideo,
	ResultVideos,
} from "../parts";
import { parsePresentedFiles, type PresentedFile, PresentFilesCard } from "../presented";
import { resolveToolRenderer } from "../registry";
import type { ToolRenderer, ToolRenderHost, ToolRenderProps, ToolResultBlock, ToolResultLike } from "../types";
import { detailsRecord, isRecord, num, resultImagesOf, resultTextOf, str, truncate } from "../util";
import { diffStats } from "./edit";

export interface RunCodeSubCall {
	readonly toolCallId: string;
	readonly name: string;
	readonly args: unknown;
	readonly startedAt?: number;
	readonly running?: boolean;
	readonly partialResult?: ToolResultLike;
	readonly result?: ToolResultLike;
}

export interface RunCodeRichDisplay {
	readonly imageSlots: readonly ImageStatusSlot[];
	readonly widgets: readonly WidgetPayload[];
	readonly presentedFiles: readonly PresentedFile[];
	readonly videoUrl: string | null;
	readonly hasAny: boolean;
}

export interface RunCodeFileDiff {
	readonly path: string;
	readonly diff: string;
}

export interface InnerStatusEvent {
	readonly id: string;
	readonly tool: string;
	readonly running: boolean;
	readonly ok: boolean;
	readonly durationMs: number | null;
	readonly detail: string;
	readonly argsPreview: string;
	readonly outputPreview: string;
	readonly error: string;
	readonly path: string | null;
	readonly cmd: string | null;
	readonly pattern: string | null;
	readonly exitCode: number | null;
	readonly count: number | null;
	readonly preview: string;
	readonly matches: readonly string[];
	readonly fileDiffs: readonly RunCodeFileDiff[];
	readonly browserMeta: Record<string, unknown> | null;
	readonly rawArgs: Record<string, unknown> | null;
	readonly rawDetails: Record<string, unknown> | null;
}

interface GroupedStatusEvent {
	readonly key: string;
	readonly event: InnerStatusEvent;
	readonly count: number;
	readonly totalDurationMs: number | null;
}

const STATUS_LIST_LIMIT = 24;
const STATUS_LIST_INITIAL = 20;
const AUTO_EXPAND_DIFF_LIMIT = 5;

function asToolResultLike(value: unknown): ToolResultLike | undefined {
	if (!isRecord(value) || !Array.isArray(value.content)) return undefined;
	return value as unknown as ToolResultLike;
}

export function extractRunCodeSubCalls(details: Record<string, unknown> | null): RunCodeSubCall[] {
	const raw = details?.subCalls;
	if (!Array.isArray(raw)) return [];
	const out: RunCodeSubCall[] = [];
	for (let i = 0; i < raw.length; i++) {
		const item = raw[i];
		if (!isRecord(item)) continue;
		const name = str(item.name);
		if (!name) continue;
		const toolCallId = str(item.toolCallId) ?? `sub-${i}`;
		const startedAt = num(item.startedAt) ?? undefined;
		const running = item.running === true;
		const partialResult = asToolResultLike(item.partialResult);
		const result = asToolResultLike(item.result);
		out.push({
			toolCallId,
			name,
			args: item.args,
			...(startedAt !== undefined ? { startedAt } : {}),
			running,
			...(partialResult ? { partialResult } : {}),
			...(result ? { result } : {}),
		});
	}
	return out;
}

function withDetailImages(result: ToolResultLike | undefined): ToolResultLike | undefined {
	const details = detailsRecord(result);
	if (!result || !details || !Array.isArray(details.images)) return result;
	const extra: ToolResultBlock[] = [];
	for (const img of details.images) {
		if (isRecord(img) && typeof img.data === "string" && typeof img.mimeType === "string") {
			extra.push({ type: "image", data: img.data, mimeType: img.mimeType });
		}
	}
	if (extra.length === 0) return result;
	return { content: [...result.content, ...extra], details: result.details, isError: result.isError };
}

const PERSIST_TRUNCATION_MARKER = "[Session persistence truncated large content]";

function imageSlotsOf(details: Record<string, unknown> | null): ImageStatusSlot[] {
	const raw = details?.imageSlots;
	if (!Array.isArray(raw)) return [];
	const detailImages: Array<{ data: string; mimeType: string }> = [];
	if (Array.isArray(details?.images)) {
		for (const img of details.images) {
			if (isRecord(img) && typeof img.data === "string" && typeof img.mimeType === "string") {
				detailImages.push({ data: img.data, mimeType: img.mimeType });
			}
		}
	}
	const slots: ImageStatusSlot[] = [];
	let doneIdx = 0;
	for (let i = 0; i < raw.length; i++) {
		const item = raw[i];
		if (!isRecord(item)) continue;
		const stateRaw = str(item.state)?.toLowerCase();
		const state: ImageStatusSlot["state"] =
			stateRaw === "queued" || stateRaw === "generating" || stateRaw === "done" || stateRaw === "error"
				? stateRaw
				: str(item.src)
					? "done"
					: "generating";
		let src = str(item.src) ?? undefined;
		let mimeType = str(item.mimeType) ?? undefined;
		if (state === "done") {
			const fallback = detailImages[doneIdx];
			doneIdx += 1;
			// Legacy sessions persisted `imageSlots[i].src` as a raw `data:image/...`
			// string that got truncated at 500 KB by session-persistence, while the
			// companion `details.images[i]` was cleanly externalized to `blob:sha256:`.
			if ((!src || src.includes(PERSIST_TRUNCATION_MARKER)) && fallback) {
				src =
					fallback.data.startsWith("blob:sha256:") || fallback.data.startsWith("data:")
						? fallback.data
						: `data:${fallback.mimeType};base64,${fallback.data}`;
				mimeType = fallback.mimeType;
			}
		}
		slots.push({
			id: str(item.id) ?? `slot-${i}`,
			state,
			src,
			mimeType,
			alt: str(item.alt) ?? undefined,
			prompt: str(item.prompt) ?? undefined,
			error: str(item.error) ?? undefined,
			aspectRatio: str(item.aspectRatio) ?? str(item.aspect_ratio) ?? undefined,
		});
	}
	return slots;
}

function widgetsOf(details: Record<string, unknown> | null): WidgetPayload[] {
	const raw = details?.widgets;
	if (!Array.isArray(raw)) return [];
	const out: WidgetPayload[] = [];
	for (const item of raw) {
		if (!isRecord(item)) continue;
		const type = str(item.type);
		if (!type || !isRecord(item.data)) continue;
		const title = str(item.title);
		out.push({
			type,
			data: item.data,
			...(title ? { title } : {}),
		});
	}
	return out;
}

export function extractRunCodeRichDisplay(details: Record<string, unknown> | null): RunCodeRichDisplay {
	const imageSlots = imageSlotsOf(details);
	const widgets = widgetsOf(details);
	const presentedFiles = parsePresentedFiles(details?.presentedFiles);
	const videoUrl = str(details?.videoUrl);
	const hasAny = imageSlots.length > 0 || widgets.length > 0 || presentedFiles.length > 0 || Boolean(videoUrl);
	return { imageSlots, widgets, presentedFiles, videoUrl, hasAny };
}

/** True when a `run_code` / `wait_for_script` result carries hoisted standalone cards
 *  (via unified `subCalls` or legacy persisted fields) that survive folded turns. */
export function hasRunCodeStandaloneSurface(details: Record<string, unknown> | null): boolean {
	if (!details) return false;
	const subCalls = extractRunCodeSubCalls(details);
	if (subCalls.some(sub => sub.name !== "present")) return true;
	const legacy = extractRunCodeRichDisplay(details);
	return legacy.imageSlots.length > 0 || legacy.widgets.length > 0 || Boolean(legacy.videoUrl);
}

/** Strip rich-display fields already hoisted to standalone cards by ToolCard
 *  so expanding the collapsed row never duplicates images/widgets. */
export function stripRunCodeRichDisplay<T extends ToolResultLike>(result: T | undefined): T | undefined {
	if (!result) return result;
	const details = detailsRecord(result);
	if (!details) return result;
	const nextDetails: Record<string, unknown> = { ...details };
	delete nextDetails.subCalls;
	delete nextDetails.imageSlots;
	delete nextDetails.widgets;
	delete nextDetails.presentedFiles;
	delete nextDetails.videoUrl;
	delete nextDetails.images;
	return {
		...result,
		content: result.content.filter(block => block.type !== "image"),
		details: nextDetails,
	};
}

/** Collapse accidental base64 image payloads dumped via console.log(JSON.stringify(...)). */
export function sanitizeRunCodeOutput(text: string): string {
	if (!text) return text;
	return text
		.replace(/("data"\s*:\s*")[A-Za-z0-9+/=]{120,}("?)/g, "$1[base64 omitted]$2")
		.replace(/(data:image\/[a-zA-Z0-9.+-]+;base64,)[A-Za-z0-9+/=]{120,}/g, "$1[base64 omitted]");
}

function tryParseJsonRecord(text: string): Record<string, unknown> | null {
	const trimmed = text.trim();
	if (!trimmed.startsWith("{")) return null;
	try {
		const parsed: unknown = JSON.parse(trimmed);
		return isRecord(parsed) ? parsed : null;
	} catch {
		return null;
	}
}

function fileDiffsOf(value: unknown): RunCodeFileDiff[] {
	if (!Array.isArray(value)) return [];
	const out: RunCodeFileDiff[] = [];
	for (const item of value) {
		if (!isRecord(item)) continue;
		const path = str(item.path);
		const diff = str(item.diff);
		if (path && diff) out.push({ path, diff });
	}
	return out;
}

function extractSubCallFileDiffs(name: string, details: Record<string, unknown> | null): RunCodeFileDiff[] {
	if (!details || (name !== "edit" && name !== "apply_patch")) return [];
	if (Array.isArray(details.perFileResults)) {
		const out: RunCodeFileDiff[] = [];
		for (const item of details.perFileResults) {
			if (!isRecord(item) || item.isError === true) continue;
			const path = str(item.path);
			const diff = str(item.diff);
			if (path && diff) out.push({ path, diff });
		}
		return out;
	}
	const path = str(details.path);
	const diff = str(details.diff);
	return path && diff ? [{ path, diff }] : [];
}

function legacyStatusDetail(item: Record<string, unknown>, errText: string | null): string {
	const explicit = str(item.summary) ?? str(item.label);
	if (explicit) return explicit;
	const path = str(item.path);
	const cmd = str(item.cmd);
	const pattern = str(item.pattern);
	const count = num(item.count);
	const chars = num(item.chars);
	const code = num(item.code);
	const prompt = str(item.prompt);
	const title = str(item.title);
	if (cmd) return code !== null && code !== 0 ? `${cmd} (${t("tools.errorWithCode", { code: String(code) })})` : cmd;
	if (pattern && count !== null) return `${pattern} (${count})`;
	if (pattern) return pattern;
	if (path && chars !== null) return `${path} (${chars})`;
	if (path) return path;
	if (title) return title;
	if (prompt) return prompt;
	if (count !== null) return String(count);
	return errText ?? "";
}

function statusEventsOf(details: Record<string, unknown> | null): InnerStatusEvent[] {
	const raw = details?.statusEvents;
	if (!Array.isArray(raw)) return [];
	const out: InnerStatusEvent[] = [];
	for (let i = 0; i < raw.length; i++) {
		const item = raw[i];
		if (!isRecord(item)) continue;
		const rawTool = str(item.tool) ?? str(item.name) ?? str(item.op) ?? str(item.type) ?? "";
		if (!rawTool || rawTool === "__subcall__" || rawTool === "timeout-pause" || rawTool === "timeout-resume")
			continue;
		const cmd = str(item.cmd);
		const tool = rawTool === "run" && cmd ? "bash" : rawTool;
		const status = str(item.status)?.toLowerCase();
		const running = status === "running";
		const exitCode = num(item.code);
		const errText = str(item.error);
		const ok =
			running ||
			!(
				item.ok === false ||
				item.isError === true ||
				item.hasError === true ||
				status === "error" ||
				status === "failed" ||
				(exitCode !== null && exitCode !== 0) ||
				Boolean(errText)
			);
		const durationMs = num(item.durationMs);
		const fileDiffs = fileDiffsOf(item.fileDiffs);
		const detail =
			fileDiffs.length > 1
				? `${fileDiffs[0]!.path} +${fileDiffs.length - 1}`
				: fileDiffs.length === 1
					? fileDiffs[0]!.path
					: legacyStatusDetail(item, errText);
		const id = str(item.toolCallId) ?? `${tool}-${i}`;
		const matches = Array.isArray(item.matches) ? item.matches.filter((m): m is string => typeof m === "string") : [];
		out.push({
			id,
			tool,
			running,
			ok,
			durationMs,
			detail,
			argsPreview: str(item.argsPreview) ?? "",
			outputPreview: str(item.outputPreview) ?? "",
			error: errText ?? "",
			path: str(item.path),
			cmd,
			pattern: str(item.pattern),
			exitCode,
			count: num(item.count),
			preview: str(item.preview) ?? "",
			matches,
			fileDiffs,
			browserMeta: isRecord(item.browserMeta) ? item.browserMeta : null,
			rawArgs: null,
			rawDetails: null,
		});
	}
	return out;
}

function subCallToStatusEvent(sub: RunCodeSubCall): InnerStatusEvent {
	const subRes = sub.result ?? sub.partialResult;
	const subDetails = detailsRecord(subRes);
	const rawArgs = isRecord(sub.args) ? sub.args : null;
	const rawText = resultTextOf(subRes);
	const isError = subRes?.isError === true;
	const fileDiffs = extractSubCallFileDiffs(sub.name, subDetails);
	const detail =
		fileDiffs.length > 1
			? `${fileDiffs[0]!.path} +${fileDiffs.length - 1}`
			: fileDiffs.length === 1
				? fileDiffs[0]!.path
				: (str(rawArgs?.path) ?? str(rawArgs?.command) ?? str(rawArgs?.pattern) ?? rawText);
	return {
		id: sub.toolCallId,
		tool: sub.name,
		running: sub.running === true,
		ok: !isError,
		durationMs: num(subDetails?.wallTimeMs) ?? num(subDetails?.durationMs),
		detail,
		argsPreview: "",
		outputPreview: rawText,
		error: isError ? rawText : "",
		path: str(rawArgs?.path),
		cmd: str(rawArgs?.command),
		pattern: str(rawArgs?.pattern),
		exitCode: num(subDetails?.exitCode),
		count: num(subDetails?.matchCount) ?? num(subDetails?.fileCount),
		preview: "",
		matches: [],
		fileDiffs,
		browserMeta: sub.name === "browser" ? subDetails : null,
		rawArgs,
		rawDetails: subDetails,
	};
}

/** Collapse consecutive settled ok calls that share the same tool and summary
 *  (and carry no diffs or rich details) so repeated identical reads/polls read as `×N`. */
function groupConsecutiveStatusEvents(events: readonly InnerStatusEvent[]): GroupedStatusEvent[] {
	const out: GroupedStatusEvent[] = [];
	for (const event of events) {
		const collapsible =
			!event.running && event.ok && event.fileDiffs.length === 0 && !event.browserMeta && event.rawDetails === null;
		const prev = out[out.length - 1];
		if (
			collapsible &&
			prev !== undefined &&
			!prev.event.running &&
			prev.event.ok &&
			prev.event.fileDiffs.length === 0 &&
			!prev.event.browserMeta &&
			prev.event.rawDetails === null &&
			prev.event.tool === event.tool &&
			prev.event.detail === event.detail
		) {
			const nextDuration =
				prev.totalDurationMs !== null || event.durationMs !== null
					? (prev.totalDurationMs ?? 0) + (event.durationMs ?? 0)
					: null;
			out[out.length - 1] = {
				key: prev.key,
				event,
				count: prev.count + 1,
				totalDurationMs: nextDuration,
			};
			continue;
		}
		out.push({
			key: event.id,
			event,
			count: 1,
			totalDurationMs: event.durationMs,
		});
	}
	return out;
}

const ACTIVITY_LABELS: Partial<Record<ToolActivityKind, () => string>> = {
	reading: () => t("tools.runCodeActivityReading"),
	searching: () => t("tools.runCodeActivitySearching"),
	writing: () => t("tools.runCodeActivityWriting"),
	"running-commands": () => t("tools.runCodeActivityCommands"),
	browsing: () => t("tools.runCodeActivityBrowsing"),
	"using-computer": () => t("tools.runCodeActivityComputer"),
	messaging: () => t("tools.runCodeActivityMessaging"),
	waiting: () => t("tools.runCodeActivityWaiting"),
};

function sharedActivityLabel(events: readonly InnerStatusEvent[]): { label: string; count: number } | null {
	if (events.length === 0) return null;
	let shared: ToolActivityKind | null = null;
	for (const event of events) {
		const kind = toolActivityKind(event.tool);
		if (kind === "working" || kind === "thinking") return null;
		if (shared === null) shared = kind;
		else if (shared !== kind) return null;
	}
	if (!shared) return null;
	const getter = ACTIVITY_LABELS[shared];
	return getter ? { label: getter(), count: events.length } : null;
}

function splitMcpToolName(name: string): { server: string; tool: string } | null {
	const match = /^mcp__([^_]+(?:_[^_]+)*?)__(.+)$/.exec(name);
	if (!match) return null;
	return { server: match[1]!, tool: match[2]! };
}

function renderToolChip(name: string): ReactNode {
	const mcp = splitMcpToolName(name);
	if (!mcp) return name;
	return (
		<span className="tv-rc-mcp">
			<span className="tv-rc-mcp-ns">{mcp.server}</span>
			<span>{mcp.tool}</span>
		</span>
	);
}

function aggregateToolCounts(events: readonly InnerStatusEvent[]): string[] {
	const counts = new Map<string, number>();
	for (const event of events) {
		const label = splitMcpToolName(event.tool)?.tool ?? event.tool;
		counts.set(label, (counts.get(label) ?? 0) + 1);
	}
	return [...counts.entries()].map(([tool, count]) => (count > 1 ? `${tool} ×${count}` : tool));
}

const TS_HINT_RE =
	/(?:\binterface\s+\w|\btype\s+\w+\s*=|\b(?:as|satisfies)\s+(?:[A-Z]|\bconst\b)|:\s*(?:string|number|boolean|any|unknown|void|never|object|[A-Z]\w*)\b|<\s*[A-Z]\w*\s*[,>])/;

function detectScriptLang(code: string): { lang: "typescript" | "javascript"; tag: "ts" | "js" } {
	return TS_HINT_RE.test(code) ? { lang: "typescript", tag: "ts" } : { lang: "javascript", tag: "js" };
}

function inferLabelFromCode(code: string): string {
	const stripped = code.replace(/\/\*[\s\S]*?\*\//g, "");
	const match = /\btools?(?:\.([A-Za-z_][A-Za-z0-9_]*)|\[\s*["']([^"']+)["']\s*\])\s*\(/.exec(stripped);
	if (match) {
		const toolName = match[1] ?? match[2] ?? "";
		if (toolName) return `tools.${toolName}()`;
	}
	const firstLine = stripped
		.split("\n")
		.map(line => line.trim())
		.find(line => line.length > 0 && !line.startsWith("//") && !line.startsWith("*"));
	return firstLine ?? "";
}

export function stripWallTimeFooter(text: string, hasDurationBadge: boolean): string {
	if (!hasDurationBadge) return text;
	return text
		.replace(/\n*\s*Wall time:\s*[\d.]+\s*seconds?(?=\s*(?:\n|$|Command exited with code))/gi, "")
		.replace(/\n{3,}/g, "\n\n")
		.trimEnd();
}

function buildDelegatedRenderProps(event: InnerStatusEvent): {
	args: Record<string, unknown>;
	result: ToolResultLike;
} | null {
	// Guard against recursive run_code / wait_for_script delegation.
	if (event.tool === "run_code" || event.tool === "wait_for_script") return null;

	const text = sanitizeRunCodeOutput(
		event.error || event.outputPreview || event.preview || (event.matches.length > 0 ? event.matches.join("\n") : ""),
	);
	const content: ToolResultBlock[] = text ? [{ type: "text", text }] : [];
	const parsedArgs = event.rawArgs ?? (event.argsPreview ? tryParseJsonRecord(event.argsPreview) : null);

	if ((event.tool === "edit" || event.tool === "apply_patch") && event.fileDiffs.length > 0) {
		return {
			args: {},
			result: {
				content: [],
				details: {
					perFileResults: event.fileDiffs.map(fd => ({ path: fd.path, diff: fd.diff })),
				},
				isError: !event.ok,
			},
		};
	}

	if (event.tool === "bash" || event.tool === "pwsh") {
		const command = str(parsedArgs?.command) ?? event.cmd;
		if (!command) return null;
		return {
			args: { ...(parsedArgs ?? {}), command },
			result: {
				content,
				details: {
					...(event.rawDetails ?? {}),
					...(event.exitCode !== null && event.exitCode !== 0 ? { exitCode: event.exitCode } : {}),
					...(event.durationMs !== null ? { wallTimeMs: event.durationMs } : {}),
				},
				isError: !event.ok,
			},
		};
	}

	if (event.tool === "read") {
		const path = str(parsedArgs?.path) ?? str(parsedArgs?.file_path) ?? event.path;
		if (!path) return null;
		return {
			args: { ...(parsedArgs ?? {}), path },
			result: {
				content,
				...(event.rawDetails ? { details: event.rawDetails } : {}),
				isError: !event.ok,
			},
		};
	}

	if (event.tool === "grep") {
		const pattern = str(parsedArgs?.pattern) ?? event.pattern;
		if (!pattern) return null;
		return {
			args: {
				...(parsedArgs ?? {}),
				pattern,
				...(event.path && !parsedArgs?.path ? { path: event.path } : {}),
			},
			result: {
				content,
				details: {
					...(event.rawDetails ?? {}),
					...(event.count !== null ? { matchCount: event.count } : {}),
				},
				isError: !event.ok,
			},
		};
	}

	if (event.tool === "glob") {
		const hasPath = str(parsedArgs?.path) !== null || Array.isArray(parsedArgs?.paths) || Boolean(event.pattern);
		if (!hasPath && event.matches.length === 0) return null;
		return {
			args: {
				...(parsedArgs ?? {}),
				...(event.pattern && !parsedArgs?.path ? { path: event.pattern } : {}),
			},
			result: {
				content,
				details: {
					...(event.rawDetails ?? {}),
					...(event.count !== null ? { fileCount: event.count } : {}),
				},
				isError: !event.ok,
			},
		};
	}

	if (event.tool === "write") {
		// writeRenderer emits an invalid-arg marker if content is omitted from a truncated preview.
		if (!parsedArgs || typeof parsedArgs.content !== "string") return null;
		return {
			args: parsedArgs,
			result: {
				content,
				...(event.rawDetails ? { details: event.rawDetails } : {}),
				isError: !event.ok,
			},
		};
	}

	if (event.tool === "browser" && event.browserMeta) {
		return {
			args: parsedArgs ?? {},
			result: {
				content,
				details: event.browserMeta,
				isError: !event.ok,
			},
		};
	}

	if (parsedArgs !== null) {
		return {
			args: parsedArgs,
			result: {
				content,
				...(event.rawDetails ? { details: event.rawDetails } : {}),
				isError: !event.ok,
			},
		};
	}

	return null;
}

function summarizeFileDiffStats(fileDiffs: readonly RunCodeFileDiff[]): { added: number; removed: number } {
	let added = 0;
	let removed = 0;
	for (const fd of fileDiffs) {
		const stats = diffStats(fd.diff);
		added += stats.added;
		removed += stats.removed;
	}
	return { added, removed };
}

function CopyCodeButton({ code }: { code: string }): ReactNode {
	const [state, setState] = useState<"idle" | "done" | "err">("idle");
	const timerRef = useRef<Timer | null>(null);
	const mountedRef = useRef(true);
	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
			if (timerRef.current !== null) clearTimeout(timerRef.current);
		};
	}, []);
	const labelKey =
		state === "done" ? "tools.runCodeCopied" : state === "err" ? "tools.runCodeCopyFailed" : "tools.runCodeCopy";
	return (
		<button
			type="button"
			className={`tv-rc-copy${state === "done" ? " tv-rc-copy--done" : state === "err" ? " tv-rc-copy--err" : ""}`}
			aria-label={t(labelKey)}
			onClick={e => {
				e.preventDefault();
				e.stopPropagation();
				const scheduleReset = (next: "done" | "err"): void => {
					if (!mountedRef.current) return;
					setState(next);
					if (timerRef.current !== null) clearTimeout(timerRef.current);
					timerRef.current = setTimeout(() => {
						timerRef.current = null;
						if (mountedRef.current) setState("idle");
					}, 1600);
				};
				if (!navigator.clipboard?.writeText) {
					scheduleReset("err");
					return;
				}
				void navigator.clipboard.writeText(code).then(
					() => scheduleReset("done"),
					() => scheduleReset("err"),
				);
			}}
		>
			{t(labelKey)}
		</button>
	);
}

export function OutputLogRow({ path, host }: { path: string; host?: ToolRenderHost }): ReactNode {
	const openable = isOpenableLocalPath(path);
	const onOpen =
		openable && canOpenFileInPanel()
			? () => void openFileInPanel(path)
			: openable && host?.openFile
				? () => void host.openFile?.(path)
				: undefined;
	return (
		<div className="tv-rc-log">
			<span>{t("tools.runCodeFullOutputLog")}</span>
			<PathText path={path} onOpen={onOpen} />
		</div>
	);
}

export function DroppedSubCallsNotice({
	droppedSubCalls,
	totalSubCalls,
}: {
	droppedSubCalls: number | null;
	totalSubCalls: number | null;
}): ReactNode {
	if (droppedSubCalls === null || droppedSubCalls <= 0) return null;
	return (
		<div className="tv-muted tv-rc-omitted">
			{t("tools.runCodeDroppedSubCalls", {
				dropped: String(droppedSubCalls),
				total: String(totalSubCalls ?? droppedSubCalls),
			})}
		</div>
	);
}

function StatusEventRow({
	group,
	host,
	defaultOpen,
}: {
	group: GroupedStatusEvent;
	host?: ToolRenderHost;
	defaultOpen: boolean;
}): ReactNode {
	const { event, count, totalDurationMs } = group;
	const [expanded, setExpanded] = useState(defaultOpen);
	const delegated = useMemo(() => buildDelegatedRenderProps(event), [event]);
	const diffTotals = useMemo(
		() => (event.fileDiffs.length > 0 ? summarizeFileDiffStats(event.fileDiffs) : null),
		[event.fileDiffs],
	);
	const fallbackOutput = sanitizeRunCodeOutput(
		event.error || event.outputPreview || event.preview || (event.matches.length > 0 ? event.matches.join("\n") : ""),
	);
	const hasDetail = Boolean(delegated !== null || event.argsPreview || fallbackOutput || event.fileDiffs.length > 0);
	const glyph = event.running ? "…" : event.ok ? "✓" : "✕";
	const stateCls = event.running ? "tv-rc-call--run" : event.ok ? "tv-rc-call--ok" : "tv-rc-call--err";
	const head = (
		<>
			<span className={`tv-rc-glyph ${stateCls}`} aria-hidden>
				{glyph}
			</span>
			<span className="tv-rc-tool">{renderToolChip(event.tool)}</span>
			{event.detail ? <span className="tv-rc-detail">{truncate(event.detail, 96)}</span> : null}
			{diffTotals !== null && (diffTotals.added > 0 || diffTotals.removed > 0) ? (
				<span className="tv-rc-diff-stats">
					{diffTotals.added > 0 ? <Badge tone="ok">{`+${diffTotals.added}`}</Badge> : null}
					{diffTotals.removed > 0 ? <Badge tone="err">{`−${diffTotals.removed}`}</Badge> : null}
				</span>
			) : null}
			{count > 1 ? <span className="tv-rc-repeat">{`×${count}`}</span> : null}
			{totalDurationMs !== null ? <span className="tv-rc-dur">{fmtDuration(totalDurationMs)}</span> : null}
		</>
	);

	const renderBody = (): ReactNode => {
		if (delegated !== null) {
			const renderer = resolveToolRenderer(event.tool);
			const NativeBody = renderer.Body;
			if (NativeBody) {
				return (
					<>
						<NativeBody
							toolCallId={event.id}
							name={event.tool}
							args={delegated.args}
							result={delegated.result}
							running={event.running}
							host={host}
						/>
						{event.fileDiffs.length > 0 && event.error ? (
							<Output text={sanitizeRunCodeOutput(event.error)} maxLines={8} error variant="plain" />
						) : null}
					</>
				);
			}
		}
		if (event.fileDiffs.length > 0) {
			return event.fileDiffs.map((fd, idx) => (
				<div key={`${fd.path}:${idx}`}>
					<div className="tv-row">
						<span className="tv-row-val">
							<PathText path={fd.path} />
						</span>
					</div>
					<DiffBlock diff={fd.diff} maxLines={40} />
				</div>
			));
		}
		return (
			<>
				{event.argsPreview ? (
					<Output text={event.argsPreview} maxLines={6} title={t("tools.runCodeArgs")} variant="code" />
				) : null}
				{fallbackOutput ? (
					<Output
						text={fallbackOutput}
						maxLines={8}
						title={t("tools.runCodeOutput")}
						error={!event.ok}
						variant="plain"
					/>
				) : null}
			</>
		);
	};

	return (
		<div role="listitem" className={`tv-rc-call ${stateCls}`}>
			{hasDetail ? (
				<button
					type="button"
					className="tv-rc-call-head tv-rc-call-head--btn"
					aria-expanded={expanded}
					onClick={() => setExpanded(v => !v)}
				>
					{head}
				</button>
			) : (
				<div className="tv-rc-call-head">{head}</div>
			)}
			{expanded && hasDetail ? <div className="tv-rc-call-body">{renderBody()}</div> : null}
		</div>
	);
}

export function StatusEventList({
	details,
	extraEvents,
	host,
}: {
	details: Record<string, unknown> | null;
	extraEvents?: readonly InnerStatusEvent[];
	host?: ToolRenderHost;
}): ReactNode {
	const [limit, setLimit] = useState(STATUS_LIST_INITIAL);
	const rawEvents = useMemo(() => {
		const fromDetails = statusEventsOf(details);
		if (!extraEvents || extraEvents.length === 0) return fromDetails;
		return [...extraEvents, ...fromDetails];
	}, [details, extraEvents]);
	const totalEvents = num(details?.totalStatusEvents);
	const omittedAtProducer =
		totalEvents !== null && totalEvents > rawEvents.length ? totalEvents - rawEvents.length : 0;
	const grouped = useMemo(() => groupConsecutiveStatusEvents(rawEvents), [rawEvents]);
	const diffRowCount = useMemo(() => grouped.filter(g => g.event.fileDiffs.length > 0).length, [grouped]);
	if (grouped.length === 0) return null;
	const listed = grouped.length > STATUS_LIST_LIMIT ? grouped.slice(0, limit) : grouped;
	const remaining = grouped.length - listed.length;
	const autoOpenDiffs = diffRowCount > 0 && diffRowCount <= AUTO_EXPAND_DIFF_LIMIT;
	return (
		<div className="tv-rc-calls" role="list" aria-label={t("tools.toolEval")}>
			{omittedAtProducer > 0 ? (
				<div className="tv-muted tv-rc-omitted">
					{t("tools.runCodeEarlierCalls", { count: String(omittedAtProducer) })}
				</div>
			) : null}
			{listed.map(group => (
				<StatusEventRow
					key={group.key}
					group={group}
					host={host}
					defaultOpen={autoOpenDiffs && group.event.fileDiffs.length > 0}
				/>
			))}
			{remaining > 0 ? (
				<button type="button" className="tv-expand" onClick={() => setLimit(prev => prev * 2)}>
					{t("tools.runCodeShowMoreCalls", { count: String(remaining) })}
				</button>
			) : null}
		</div>
	);
}

function Summary({ args, result }: ToolRenderProps): ReactNode {
	const details = detailsRecord(result);
	const events = useMemo(() => statusEventsOf(details), [details]);
	const title = str(args.title)?.trim() ?? "";
	const code = str(args.code) ?? "";
	const shared = useMemo(() => (!title ? sharedActivityLabel(events) : null), [title, events]);
	const label = title || shared?.label || inferLabelFromCode(code);
	const durationMs = num(details?.durationMs);
	const durationBadge = durationMs !== null && durationMs >= 0 ? fmtDuration(durationMs) : null;
	const background = details?.background === true;
	const failedCount = useMemo(() => events.filter(e => !e.running && !e.ok).length, [events]);
	const totalEvents = num(details?.totalStatusEvents);
	const displayTotal = totalEvents !== null && totalEvents > events.length ? totalEvents : events.length;
	const toolCounts = useMemo(
		() => (shared ? (displayTotal > 1 ? [`×${displayTotal}`] : []) : aggregateToolCounts(events)),
		[shared, displayTotal, events],
	);
	const toolBadges: ReactNode[] = [...toolCounts.slice(0, 3)];
	if (!shared && toolCounts.length > 3) toolBadges.push(`+${toolCounts.length - 3}`);
	if (durationBadge) toolBadges.push(durationBadge);
	return (
		<>
			{label ? <span>{truncate(label, 72)}</span> : null}
			{label && toolBadges.length > 0 ? " " : null}
			<Badges items={toolBadges} />
			{background ? (
				<>
					{" "}
					<Badge tone="accent">{t("tools.runCodeBackground")}</Badge>
				</>
			) : null}
			{failedCount > 0 ? (
				<>
					{" "}
					<Badge tone="err">{`✕ ${failedCount}`}</Badge>
				</>
			) : null}
		</>
	);
}

function Body({ args, result, host }: ToolRenderProps): ReactNode {
	const [wrapCode, setWrapCode] = useState(false);
	const details = detailsRecord(result);
	const code = str(args.code);
	const title = str(args.title)?.trim() ?? "";
	const durationMs = num(details?.durationMs);
	const exitCode = num(details?.exitCode);
	const truncated = details?.truncated === true;
	const background = details?.background === true;
	const scriptId = str(details?.scriptId);
	const outputLogPath = str(details?.outputLogPath);
	const preflightError = str(details?.preflightError);
	const totalSubCalls = num(details?.totalSubCalls);
	const droppedSubCalls = num(details?.droppedSubCalls);
	const isError = result?.isError === true || (exitCode !== null && exitCode !== 0);
	const rawText = resultTextOf(result);
	const outputText = sanitizeRunCodeOutput(stripWallTimeFooter(rawText, durationMs !== null && durationMs >= 0));
	const showOutputText = Boolean(outputText && (!preflightError || outputText.trim() !== preflightError.trim()));

	const mergedImages = useMemo(() => withDetailImages(result), [result]);
	const richDisplay = useMemo(() => {
		const subCalls = extractRunCodeSubCalls(details);
		const imageSlots = imageSlotsOf(details);
		const widgets = widgetsOf(details);
		const presentedFiles = parsePresentedFiles(details?.presentedFiles);
		let detailVideoUrl = str(details?.videoUrl);
		const extraSubEvents: InnerStatusEvent[] = [];
		// Standalone export fallback (when ToolCard hasn't hoisted & stripped `subCalls`).
		for (const sub of subCalls) {
			const subRes = sub.result ?? sub.partialResult;
			const subDetails = detailsRecord(subRes);
			if (sub.name === "generate_image") {
				const blocks = resultImagesOf(withDetailImages(subRes));
				for (let idx = 0; idx < blocks.length; idx++) {
					const pic = blocks[idx]!;
					imageSlots.push({
						id: `${sub.toolCallId}-${idx}`,
						state: "done",
						src: pic.data.startsWith("blob:") ? pic.data : `data:${pic.mimeType};base64,${pic.data}`,
						mimeType: pic.mimeType,
					});
				}
			} else if (sub.name === "widget" && subDetails) {
				const wType = str(subDetails.type);
				if (wType && isRecord(subDetails.data)) {
					const wTitle = str(subDetails.title);
					widgets.push({ type: wType, data: subDetails.data, ...(wTitle ? { title: wTitle } : {}) });
				}
			} else if (sub.name === "present" && subDetails && subRes?.isError !== true) {
				presentedFiles.push(...parsePresentedFiles(subDetails.files));
			} else if ((sub.name === "agnes_video_gen" || sub.name === "generate_video") && subDetails) {
				const vUrl = str(subDetails.videoUrl);
				if (vUrl) detailVideoUrl = vUrl;
			} else {
				extraSubEvents.push(subCallToStatusEvent(sub));
			}
		}
		return { imageSlots, widgets, presentedFiles, detailVideoUrl, extraSubEvents };
	}, [details]);

	if (code === null) {
		return (
			<>
				<InvalidArg what="code" />
				{preflightError ? (
					<Note tone="err">{`${t("tools.runCodePreflightError")}: ${sanitizeRunCodeOutput(preflightError)}`}</Note>
				) : null}
				<ResultImages result={result} />
				{showOutputText ? <Output text={outputText} maxLines={16} error={isError} /> : null}
				{outputLogPath ? <OutputLogRow path={outputLogPath} host={host} /> : null}
			</>
		);
	}

	const scriptLang = detectScriptLang(code);
	const codeMeta: string[] = [];
	if (title) codeMeta.push(title);
	codeMeta.push(t("tools.runCodeViewSource", { count: String(code.split("\n").length), lang: scriptLang.tag }));
	if (durationMs !== null && durationMs >= 0) codeMeta.push(fmtDuration(durationMs));
	if (background) codeMeta.push(t("tools.runCodeBackground"));
	if (isError) {
		codeMeta.push(
			exitCode !== null && exitCode !== 0 ? t("tools.errorWithCode", { code: String(exitCode) }) : t("tools.error"),
		);
	}

	return (
		<div className="tv-cells">
			{preflightError ? (
				<Note tone="err">{`${t("tools.runCodePreflightError")}: ${sanitizeRunCodeOutput(preflightError)}`}</Note>
			) : null}
			{background && !isError && scriptId ? (
				<Note>{t("tools.runCodeBackgroundStarted", { id: scriptId })}</Note>
			) : null}
			{richDisplay.imageSlots.length > 0 ? (
				<ImageStatusGrid slots={richDisplay.imageSlots} host={host} />
			) : (
				<ResultImages result={mergedImages} />
			)}
			{richDisplay.widgets.map((payload, index) => (
				<WidgetCard
					key={`${payload.type}-${payload.title ?? index}`}
					payload={payload}
					host={host}
					className="tr-widget-inplace"
				/>
			))}
			{richDisplay.presentedFiles.length > 0 ? (
				<PresentFilesCard files={richDisplay.presentedFiles} host={host} />
			) : null}
			{richDisplay.detailVideoUrl ? (
				<ResultVideo src={richDisplay.detailVideoUrl} title={title || undefined} />
			) : null}
			<ResultVideos result={result} />
			<DroppedSubCallsNotice droppedSubCalls={droppedSubCalls} totalSubCalls={totalSubCalls} />
			<StatusEventList details={details} extraEvents={richDisplay.extraSubEvents} host={host} />
			{showOutputText ? <Output text={outputText} maxLines={16} error={isError} /> : null}
			{truncated ? <div className="tv-muted">{t("tools.outputTruncated")}</div> : null}
			{outputLogPath ? <OutputLogRow path={outputLogPath} host={host} /> : null}
			<details
				className="tv-disclosure"
				open={result === undefined || isError || code.split("\n").length <= 12 ? true : undefined}
			>
				<summary className="tv-rc-code-sum">
					<span>{codeMeta.join(" · ")}</span>
					<span className="tv-rc-code-actions">
						<button
							type="button"
							className="tv-rc-wrap"
							aria-pressed={wrapCode}
							onClick={e => {
								e.preventDefault();
								e.stopPropagation();
								setWrapCode(v => !v);
							}}
						>
							{t("tools.runCodeWrapLines")}
						</button>
						<CopyCodeButton code={code} />
					</span>
				</summary>
				<Output text={code} lang={scriptLang.lang} maxLines={14} variant={wrapCode ? "plain" : "code"} />
			</details>
		</div>
	);
}

export const runCodeRenderer: ToolRenderer = { Summary, Body };
