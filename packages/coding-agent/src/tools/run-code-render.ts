/**
 * TUI renderer for `run_code` (Code Mode).
 *
 * Kept separate from `run-code.ts` (matching `eval-render.ts`) so `renderers.ts`
 * never pulls the JS eval runtime graph into module-init order.
 */
import type { Component } from "@musepi/pi-tui";
import { Text, visibleWidth } from "@musepi/pi-tui";
import { sanitizeText } from "@musepi/pi-utils";
import type { EvalStatusEvent } from "../eval/types";
import type { RenderResultOptions } from "../extensibility/custom-tools/types";
import { renderDiff } from "../modes/components/diff";
import {
	formatBadge,
	formatDuration,
	formatStatusIcon,
	PREVIEW_LIMITS,
	previewWindowRows,
	replaceTabs,
	shortenPath,
	truncateToWidth,
} from "../render/render-utils";
import type { Theme } from "../render/theme/theme";
import { truncateToVisualLines } from "../render/visual-truncate";
import { Hasher, markFramedBlockComponent, outputBlockContentWidth, renderCodeCell } from "../tui";
import { formatEvalCodeForDisplay } from "./eval-format";
import type { ToolActivityContext, ToolActivitySummary, ToolRenderer } from "./renderers";

const RUN_CODE_DEFAULT_PREVIEW_LINES = 10;
const RUN_CODE_COLLAPSED_CALL_TAIL = 8;
const RUN_CODE_EXPANDED_CALL_LIMIT = 60;
const RUN_CODE_SMALL_SETTLED_LIMIT = 3;
const RUN_CODE_DELEGATED_PREVIEW_LINES = 6;

const TS_HINT_RE =
	/(?:\binterface\s+\w|\btype\s+\w+\s*=|\b(?:as|satisfies)\s+(?:[A-Z]|\bconst\b)|:\s*(?:string|number|boolean|any|unknown|void|never|object|[A-Z]\w*)\b|<\s*[A-Z]\w*\s*[,>])/;

const NON_DELEGATED_TOOLS = new Set(["run_code", "eval", "wait_for_script"]);

type RunCodeRendererLookup = (name: string) => ToolRenderer | undefined;

/**
 * Injected lazily by `renderers.ts` (matching `setXdevRendererLookup`) so
 * `run-code-render.ts` can delegate inner calls to real native TUI renderers
 * without closing a circular import back into `renderers.ts`.
 */
let rendererLookup: RunCodeRendererLookup | undefined;

export function setRunCodeRendererLookup(lookup: RunCodeRendererLookup): void {
	rendererLookup = lookup;
}

function lookupInnerRenderer(rawTool: string): ToolRenderer | undefined {
	if (!rawTool || NON_DELEGATED_TOOLS.has(rawTool)) return undefined;
	return rendererLookup?.(rawTool);
}

interface RunCodeFileDiff {
	path: string;
	diff: string;
}

interface RunCodeRenderArgs {
	code?: string;
	title?: string;
	background?: boolean;
	__partialJson?: string;
}

interface RunCodeSubCallResult {
	content: Array<{ type: string; text?: string }>;
	details?: unknown;
	isError?: boolean;
}

interface RunCodeRenderSubCall {
	toolCallId?: string;
	name?: string;
	args?: unknown;
	running?: boolean;
	partialResult?: RunCodeSubCallResult;
	result?: RunCodeSubCallResult;
}

interface RunCodeRenderDetails {
	truncated?: boolean;
	totalCodePoints?: number;
	exitCode?: number;
	durationMs?: number;
	statusEvents?: EvalStatusEvent[];
	totalStatusEvents?: number;
	subCalls?: RunCodeRenderSubCall[];
	isError?: boolean;
	scriptId?: string;
	background?: boolean;
	outputLogPath?: string;
	totalSubCalls?: number;
	droppedSubCalls?: number;
	preflightError?: string;
}

interface NormalizedCallLine {
	toolCallId?: string;
	rawTool: string;
	tool: string;
	running: boolean;
	ok: boolean;
	detail: string;
	durationMs?: number;
	error?: string;
	exitCode?: number;
	cmd?: string;
	path?: string;
	pattern?: string;
	count?: number;
	argsPreview?: string;
	outputPreview?: string;
	fileDiffs?: RunCodeFileDiff[];
	subCall?: RunCodeRenderSubCall;
}

interface CollapsedCallEntry {
	call: NormalizedCallLine;
	count: number;
	totalDurationMs?: number;
}

function asString(value: unknown): string | undefined {
	return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function asNumber(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function cleanInline(text: string): string {
	return replaceTabs(sanitizeText(text)).replace(/\r\n?|\n/g, " ");
}

function cleanBlock(text: string): string {
	return replaceTabs(sanitizeText(text));
}

function cleanPath(filePath: string): string {
	return cleanInline(shortenPath(filePath));
}

function shortenMcpName(name: string): string {
	const match = /^mcp__([^_]+(?:_[^_]+)*?)__(.+)$/.exec(name);
	return match ? `${match[1]}.${match[2]}` : name;
}

function detectCodeLanguage(code: string): "typescript" | "javascript" {
	return TS_HINT_RE.test(code) ? "typescript" : "javascript";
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
	return firstLine ? truncateToWidth(cleanInline(firstLine), 64) : "";
}

function extractFileDiffs(value: unknown): RunCodeFileDiff[] | undefined {
	if (!Array.isArray(value)) return undefined;
	const out: RunCodeFileDiff[] = [];
	for (const item of value) {
		if (!item || typeof item !== "object") continue;
		const rec = item as Record<string, unknown>;
		const filePath = asString(rec.path);
		const diff = typeof rec.diff === "string" && rec.diff.length > 0 ? sanitizeText(rec.diff) : undefined;
		if (!filePath || !diff) continue;
		out.push({ path: cleanInline(filePath), diff });
	}
	return out.length > 0 ? out : undefined;
}

function eventDetail(event: EvalStatusEvent, tool: string): string {
	const summary = asString(event.summary) ?? asString(event.label);
	if (summary) {
		if (tool === "read" || tool === "write" || tool === "edit" || tool === "read_image") {
			return cleanPath(summary);
		}
		return cleanInline(summary);
	}
	const cmd = asString(event.cmd);
	if (cmd) return cleanInline(cmd);
	const filePath = asString(event.path);
	if (filePath) return cleanPath(filePath);
	const pattern = asString(event.pattern);
	if (pattern) {
		const count = asNumber(event.count);
		return count !== undefined ? `${cleanInline(pattern)} (${count})` : cleanInline(pattern);
	}
	const title = asString(event.title);
	if (title) return cleanInline(title);
	const prompt = asString(event.prompt);
	if (prompt) return cleanInline(prompt);
	return "";
}

function subCallDetail(args: unknown, tool: string): string {
	if (!args || typeof args !== "object" || Array.isArray(args)) return "";
	const rec = args as Record<string, unknown>;
	const filePath = asString(rec.path) ?? asString(rec.file_path) ?? asString(rec.filePath);
	if (filePath && (tool === "read" || tool === "write" || tool === "edit" || tool === "read_image")) {
		return cleanPath(filePath);
	}
	const cmd = asString(rec.command);
	if (cmd) return cleanInline(cmd);
	const pattern = asString(rec.pattern);
	if (pattern) return cleanInline(pattern);
	const title = asString(rec.title);
	if (title) return cleanInline(title);
	return filePath ? cleanPath(filePath) : "";
}

function normalizeCalls(details: RunCodeRenderDetails | undefined): NormalizedCallLine[] {
	const subCalls = Array.isArray(details?.subCalls) ? details.subCalls : [];
	const subById = new Map<string, RunCodeRenderSubCall>();
	for (const sub of subCalls) {
		if (!sub || typeof sub !== "object") continue;
		const id = asString(sub.toolCallId);
		if (id) subById.set(id, sub);
	}

	const events = Array.isArray(details?.statusEvents) ? details.statusEvents : [];
	const out: NormalizedCallLine[] = [];
	for (const event of events) {
		if (!event || typeof event !== "object") continue;
		const rawName = asString(event.tool) ?? asString(event.name) ?? asString(event.op) ?? "";
		if (!rawName || rawName === "__subcall__" || rawName === "timeout-pause" || rawName === "timeout-resume")
			continue;
		const rawTool = rawName === "run" && asString(event.cmd) ? "bash" : rawName;
		const status = asString(event.status)?.toLowerCase();
		const running = status === "running";
		const exitCode = asNumber(event.code);
		const rawError = asString(event.error);
		const error = rawError ? cleanBlock(rawError).split("\n")[0] : undefined;
		const ok =
			running ||
			!(
				event.ok === false ||
				event.isError === true ||
				event.hasError === true ||
				status === "error" ||
				status === "failed" ||
				(exitCode !== undefined && exitCode !== 0) ||
				Boolean(rawError)
			);
		const toolCallId = asString(event.toolCallId);
		const rawArgsPreview = typeof event.argsPreview === "string" ? event.argsPreview : undefined;
		const rawOutputPreview =
			asString(event.outputPreview) ?? asString(event.preview) ?? asString(event.output) ?? undefined;
		const cmd = asString(event.cmd);
		const filePath = asString(event.path);
		const pattern = asString(event.pattern);
		out.push({
			toolCallId,
			rawTool,
			tool: shortenMcpName(rawTool),
			running,
			ok,
			detail: eventDetail(event, rawTool),
			durationMs: asNumber(event.durationMs),
			error,
			exitCode,
			cmd: cmd ? cleanBlock(cmd) : undefined,
			path: filePath ? cleanInline(filePath) : undefined,
			pattern: pattern ? cleanInline(pattern) : undefined,
			count: asNumber(event.count),
			argsPreview: rawArgsPreview ? cleanBlock(rawArgsPreview) : undefined,
			outputPreview: rawOutputPreview ? cleanBlock(rawOutputPreview) : undefined,
			fileDiffs: extractFileDiffs(event.fileDiffs),
			subCall: toolCallId ? subById.get(toolCallId) : undefined,
		});
	}

	if (out.length === 0 && subCalls.length > 0) {
		for (const sub of subCalls) {
			if (!sub || typeof sub !== "object") continue;
			const rawTool = asString(sub.name);
			if (!rawTool) continue;
			const running = sub.running === true;
			const ok = running || sub.result?.isError !== true;
			out.push({
				toolCallId: asString(sub.toolCallId),
				rawTool,
				tool: shortenMcpName(rawTool),
				running,
				ok,
				detail: subCallDetail(sub.args, rawTool),
				subCall: sub,
			});
		}
	}
	return out;
}

function splitSummaryBadges(
	calls: readonly NormalizedCallLine[],
	totalCount: number,
): { toolBadges: string[]; failedCount: number } {
	const counts = new Map<string, number>();
	let failedCount = 0;
	for (const call of calls) {
		counts.set(call.tool, (counts.get(call.tool) ?? 0) + 1);
		if (!call.running && !call.ok) failedCount += 1;
	}
	const toolBadges = [...counts.entries()]
		.slice(0, 3)
		.map(([name, count]) => (count > 1 ? `${name} ×${count}` : name));
	if (counts.size > 3) toolBadges.push(`+${counts.size - 3}`);
	if (totalCount > calls.length) toolBadges.push(`${totalCount} calls`);
	return { toolBadges, failedCount };
}

/**
 * Reserve critical right-hand badges (failed, exit, background) and duration
 * FIRST so 60–120 col terminals never clip timing or failure status.
 */
function buildRunCodeHeader(params: {
	icon: string;
	title: string;
	toolBadges: string[];
	criticalBadges: string[];
	durationText: string;
	width: number;
	uiTheme: Theme;
}): string {
	const safeWidth = Math.max(1, params.width);
	const criticalPart = params.criticalBadges.length > 0 ? ` ${params.criticalBadges.join(" ")}` : "";
	const rightSuffix = `${criticalPart}${params.durationText}`;
	const remaining = safeWidth - visibleWidth(params.icon) - visibleWidth(rightSuffix);

	if (remaining <= 1) {
		const compact = `${params.icon}${rightSuffix}`;
		return visibleWidth(compact) > safeWidth ? truncateToWidth(compact, safeWidth) : compact;
	}

	const avail = remaining - 1;
	const cleanTitle = cleanInline(params.title) || "run_code";
	const titleWidth = visibleWidth(cleanTitle);
	const minTitleWidth = Math.min(titleWidth, Math.min(avail, 18));

	const keptBadges: string[] = [];
	let badgesWidth = 0;
	for (const badge of params.toolBadges) {
		const needed = 1 + visibleWidth(badge);
		if (badgesWidth + needed + minTitleWidth <= avail) {
			keptBadges.push(badge);
			badgesWidth += needed;
		} else {
			break;
		}
	}

	const titleBudget = Math.max(1, avail - badgesWidth);
	const fittedTitle = titleWidth <= titleBudget ? cleanTitle : truncateToWidth(cleanTitle, titleBudget);
	const styledTitle = params.uiTheme.fg("accent", params.uiTheme.bold(fittedTitle));
	const keptPart = keptBadges.length > 0 ? ` ${keptBadges.join(" ")}` : "";
	const line = `${params.icon} ${styledTitle}${keptPart}${rightSuffix}`;
	return visibleWidth(line) > safeWidth ? truncateToWidth(line, safeWidth) : line;
}

function collapseConsecutiveCalls(calls: readonly NormalizedCallLine[]): CollapsedCallEntry[] {
	const grouped: CollapsedCallEntry[] = [];
	for (const call of calls) {
		const prev = grouped.at(-1);
		const canMerge =
			prev !== undefined &&
			!call.running &&
			call.ok &&
			!prev.call.running &&
			prev.call.ok &&
			prev.call.tool === call.tool &&
			prev.call.detail === call.detail;
		if (canMerge) {
			prev.count += 1;
			if (prev.totalDurationMs !== undefined && call.durationMs !== undefined) {
				prev.totalDurationMs += call.durationMs;
			} else {
				prev.totalDurationMs = undefined;
			}
			continue;
		}
		grouped.push({ call, count: 1, totalDurationMs: call.durationMs });
	}
	return grouped;
}

function renderCompactCallLine(
	call: NormalizedCallLine,
	repeatCount: number,
	totalDurationMs: number | undefined,
	spinnerFrame: number | undefined,
	width: number,
	uiTheme: Theme,
): string {
	const iconState = call.running ? "running" : call.ok ? "done" : "error";
	const iconColor = call.running ? "accent" : call.ok ? "success" : "error";
	const icon = uiTheme.fg(iconColor, formatStatusIcon(iconState, uiTheme, call.running ? spinnerFrame : undefined));
	const countSuffix = repeatCount > 1 ? uiTheme.fg("muted", ` ×${repeatCount}`) : "";
	const durMs = repeatCount > 1 ? totalDurationMs : call.durationMs;
	const dur = durMs !== undefined ? uiTheme.fg("dim", ` ${formatDuration(durMs)}`) : "";
	const err =
		!call.ok && call.error
			? ` ${uiTheme.fg("error", truncateToWidth(call.error, Math.max(16, Math.min(48, Math.floor(width / 2)))))}`
			: "";
	const fixedHead = `${icon} ${uiTheme.fg("accent", call.tool)}${countSuffix}`;
	const fixedTail = `${dur}${err}`;
	const detailBudget = width - visibleWidth(fixedHead) - visibleWidth(fixedTail) - 1;
	const detail =
		call.detail && detailBudget >= 6 ? ` ${uiTheme.fg("muted", truncateToWidth(call.detail, detailBudget))}` : "";
	const line = `${fixedHead}${detail}${fixedTail}`;
	return visibleWidth(line) > width ? truncateToWidth(line, width) : line;
}

function sanitizeSubCallResult(result: RunCodeSubCallResult): RunCodeSubCallResult {
	return {
		...result,
		content: Array.isArray(result.content)
			? result.content.map(block =>
					block && block.type === "text" && typeof block.text === "string"
						? { ...block, text: cleanBlock(block.text) }
						: block,
				)
			: [],
	};
}

function nestDelegatedLines(lines: readonly string[], uiTheme: Theme): string[] {
	const gutter = uiTheme.fg("dim", "│ ");
	return lines.map(line => `${gutter}${replaceTabs(line)}`);
}

function makeEditRenderContext(uiTheme: Theme): Record<string, unknown> {
	return {
		renderDiff: (diffText: string, opts?: { filePath?: string }) =>
			renderDiff(diffText, { filePath: opts?.filePath, theme: uiTheme }),
	};
}

function tryDelegateDiffs(
	call: NormalizedCallLine,
	expanded: boolean,
	spinnerFrame: number | undefined,
	width: number,
	uiTheme: Theme,
): string[] | undefined {
	const diffs = call.fileDiffs;
	if (!diffs || diffs.length === 0) return undefined;
	const innerWidth = Math.max(12, width - 2);
	const editRenderer = lookupInnerRenderer(call.rawTool) ?? lookupInnerRenderer("edit");
	if (editRenderer) {
		try {
			const details =
				diffs.length === 1
					? { path: diffs[0]!.path, diff: diffs[0]!.diff }
					: { perFileResults: diffs.map(fd => ({ path: fd.path, diff: fd.diff })) };
			const args = diffs.length === 1 ? { path: diffs[0]!.path } : {};
			const comp = editRenderer.renderResult(
				{ content: [], details, isError: !call.ok },
				{ expanded, isPartial: call.running, spinnerFrame, renderContext: makeEditRenderContext(uiTheme) },
				uiTheme,
				args,
			);
			const rendered = comp.render(innerWidth);
			if (rendered.length > 0) return nestDelegatedLines(rendered, uiTheme);
		} catch {
			// Fall back to direct renderDiff below.
		}
	}
	const out: string[] = [renderCompactCallLine(call, 1, call.durationMs, spinnerFrame, width, uiTheme)];
	for (const fd of diffs) {
		if (diffs.length > 1) {
			out.push(truncateToWidth(uiTheme.fg("dim", `  ${cleanPath(fd.path)}`), width));
		}
		const diffLines = renderDiff(fd.diff, { filePath: fd.path, theme: uiTheme }).split("\n");
		const visible = expanded ? diffLines : diffLines.slice(0, PREVIEW_LIMITS.DIFF_COLLAPSED_LINES);
		out.push(...nestDelegatedLines(visible, uiTheme));
		if (!expanded && diffLines.length > visible.length) {
			out.push(truncateToWidth(uiTheme.fg("dim", `  … ${diffLines.length - visible.length} more lines`), width));
		}
	}
	return out;
}

function tryDelegateSubCall(
	call: NormalizedCallLine,
	expanded: boolean,
	spinnerFrame: number | undefined,
	width: number,
	uiTheme: Theme,
): string[] | undefined {
	const subResult = call.subCall?.result;
	if (!subResult) return undefined;
	const renderer = lookupInnerRenderer(call.rawTool);
	if (!renderer) return undefined;
	const innerWidth = Math.max(12, width - 2);
	const renderContext: Record<string, unknown> =
		call.rawTool === "edit" || call.rawTool === "apply_patch"
			? makeEditRenderContext(uiTheme)
			: call.rawTool === "bash" || call.rawTool === "pwsh"
				? { expanded, previewLines: Math.min(RUN_CODE_DELEGATED_PREVIEW_LINES, previewWindowRows()) }
				: {};
	try {
		const comp = renderer.renderResult(
			sanitizeSubCallResult(subResult),
			{ expanded, isPartial: false, spinnerFrame, renderContext },
			uiTheme,
			call.subCall?.args ?? {},
		);
		const rendered = comp.render(innerWidth);
		return rendered.length > 0 ? nestDelegatedLines(rendered, uiTheme) : undefined;
	} catch {
		return undefined;
	}
}

function tryDelegateStatusEvent(
	call: NormalizedCallLine,
	expanded: boolean,
	spinnerFrame: number | undefined,
	width: number,
	uiTheme: Theme,
): string[] | undefined {
	const renderer = lookupInnerRenderer(call.rawTool);
	if (!renderer) return undefined;
	const innerWidth = Math.max(12, width - 2);
	try {
		if (call.rawTool === "bash" || call.rawTool === "pwsh") {
			const hasPayload = Boolean(call.outputPreview || call.error || call.exitCode !== undefined);
			if (!call.cmd || !hasPayload) return undefined;
			const text = !call.ok && call.error ? call.error : (call.outputPreview ?? "");
			const comp = renderer.renderResult(
				{
					content: text ? [{ type: "text", text }] : [],
					details: {
						...(call.exitCode !== undefined ? { exitCode: call.exitCode } : {}),
						...(call.durationMs !== undefined ? { wallTimeMs: call.durationMs } : {}),
					},
					isError: !call.ok,
				},
				{
					expanded,
					isPartial: call.running,
					spinnerFrame,
					renderContext: {
						expanded,
						previewLines: Math.min(RUN_CODE_DELEGATED_PREVIEW_LINES, previewWindowRows()),
					},
				},
				uiTheme,
				{ command: call.cmd },
			);
			const rendered = comp.render(innerWidth);
			return rendered.length > 0 ? nestDelegatedLines(rendered, uiTheme) : undefined;
		}
		if (call.rawTool === "read" && call.path && call.outputPreview) {
			const comp = renderer.renderResult(
				{
					content: [{ type: "text", text: call.outputPreview }],
					isError: !call.ok,
				},
				{ expanded, isPartial: call.running, spinnerFrame },
				uiTheme,
				{ path: call.path },
			);
			const rendered = comp.render(innerWidth);
			return rendered.length > 0 ? nestDelegatedLines(rendered, uiTheme) : undefined;
		}
		if (call.rawTool === "grep" && call.pattern && call.outputPreview) {
			const comp = renderer.renderResult(
				{
					content: [{ type: "text", text: call.outputPreview }],
					isError: !call.ok,
				},
				{ expanded, isPartial: call.running, spinnerFrame },
				uiTheme,
				{ pattern: call.pattern },
			);
			const rendered = comp.render(innerWidth);
			return rendered.length > 0 ? nestDelegatedLines(rendered, uiTheme) : undefined;
		}
	} catch {
		return undefined;
	}
	return undefined;
}

function renderExpandedFallbackPreviews(call: NormalizedCallLine, width: number, uiTheme: Theme): string[] {
	const lines: string[] = [];
	const pushSection = (label: string, text: string, color: "dim" | "toolOutput" | "error", maxLines: number): void => {
		const rawLines = text.split("\n").slice(0, maxLines);
		for (let i = 0; i < rawLines.length; i++) {
			const prefix = i === 0 ? `  ${label}: ` : " ".repeat(label.length + 4);
			lines.push(truncateToWidth(`${uiTheme.fg("dim", prefix)}${uiTheme.fg(color, rawLines[i] ?? "")}`, width));
		}
	};
	if (call.argsPreview) pushSection("args", call.argsPreview, "dim", 4);
	if (call.outputPreview && call.ok) pushSection("out", call.outputPreview, "toolOutput", 6);
	return lines;
}

function renderInnerCalls(params: {
	calls: readonly NormalizedCallLine[];
	totalStatusEvents: number | undefined;
	expanded: boolean;
	isPartial: boolean;
	truncated: boolean;
	spinnerFrame: number | undefined;
	width: number;
	uiTheme: Theme;
}): string[] {
	const { calls, totalStatusEvents, expanded, isPartial, truncated, spinnerFrame, width, uiTheme } = params;
	if (calls.length === 0) return [];
	const omittedByProducer =
		totalStatusEvents !== undefined && totalStatusEvents > calls.length ? totalStatusEvents - calls.length : 0;
	const maxShown = expanded ? RUN_CODE_EXPANDED_CALL_LIMIT : RUN_CODE_COLLAPSED_CALL_TAIL;
	const shown = calls.length > maxShown ? calls.slice(-maxShown) : calls;
	const earlier = calls.length - shown.length + omittedByProducer;
	const lines: string[] = [];
	if (earlier > 0) {
		lines.push(truncateToWidth(uiTheme.fg("dim", `… ${earlier} earlier call${earlier === 1 ? "" : "s"}`), width));
	}

	const isSmallSettledRun =
		!isPartial &&
		!truncated &&
		calls.length >= 1 &&
		calls.length <= RUN_CODE_SMALL_SETTLED_LIMIT &&
		omittedByProducer === 0;
	const allowRichDelegation = (expanded && calls.length <= RUN_CODE_COLLAPSED_CALL_TAIL) || isSmallSettledRun;

	if (!allowRichDelegation) {
		const entries = expanded
			? shown.map(call => ({ call, count: 1, totalDurationMs: call.durationMs }))
			: collapseConsecutiveCalls(shown);
		for (const entry of entries) {
			lines.push(
				renderCompactCallLine(entry.call, entry.count, entry.totalDurationMs, spinnerFrame, width, uiTheme),
			);
			if (expanded) {
				lines.push(...renderExpandedFallbackPreviews(entry.call, width, uiTheme));
			}
		}
		return lines;
	}

	for (const call of shown) {
		const delegated =
			tryDelegateDiffs(call, expanded, spinnerFrame, width, uiTheme) ??
			tryDelegateSubCall(call, expanded, spinnerFrame, width, uiTheme) ??
			tryDelegateStatusEvent(call, expanded, spinnerFrame, width, uiTheme);
		if (delegated) {
			lines.push(...delegated);
			continue;
		}
		lines.push(renderCompactCallLine(call, 1, call.durationMs, spinnerFrame, width, uiTheme));
		if (expanded) {
			lines.push(...renderExpandedFallbackPreviews(call, width, uiTheme));
		}
	}
	return lines;
}

function summarizeActivity(args: RunCodeRenderArgs | undefined, context: ToolActivityContext): ToolActivitySummary {
	const title = asString(args?.title);
	const code = typeof args?.code === "string" ? args.code : "";
	const details = context.renderContext?.details as RunCodeRenderDetails | undefined;
	const calls = normalizeCalls(details);
	const runningCall = [...calls].reverse().find(call => call.running) ?? calls.at(-1);
	if (runningCall && context.isPartial) {
		return {
			label: "run_code",
			detail: runningCall.detail ? `${runningCall.tool}: ${runningCall.detail}` : runningCall.tool,
		};
	}
	return {
		label: "run_code",
		detail: (title ? cleanInline(title) : undefined) || inferLabelFromCode(code) || undefined,
	};
}

function hashCalls(hasher: Hasher, calls: readonly NormalizedCallLine[]): void {
	hasher.u32(calls.length);
	for (const call of calls) {
		hasher
			.str(call.rawTool)
			.bool(call.running)
			.bool(call.ok)
			.str(call.detail)
			.bool(call.durationMs !== undefined)
			.u32(call.durationMs !== undefined ? Math.max(0, Math.round(call.durationMs)) >>> 0 : 0xffffffff)
			.bool(call.exitCode !== undefined)
			.u32(call.exitCode !== undefined ? call.exitCode >>> 0 : 0xffffffff)
			.optional(call.error)
			.optional(call.cmd)
			.optional(call.path)
			.optional(call.pattern)
			.optional(call.argsPreview)
			.optional(call.outputPreview)
			.u32(call.fileDiffs?.length ?? 0);
		if (call.fileDiffs) {
			for (const fd of call.fileDiffs) {
				hasher.str(fd.path).str(fd.diff);
			}
		}
		hasher.bool(call.subCall?.result !== undefined).bool(call.subCall?.result?.isError === true);
		const subContent = call.subCall?.result?.content;
		if (Array.isArray(subContent)) {
			hasher.u32(subContent.length);
			for (const block of subContent) {
				hasher.str(block?.type ?? "").optional(typeof block?.text === "string" ? block.text : undefined);
			}
		} else {
			hasher.u32(0);
		}
	}
}

export const runCodeToolRenderer = {
	mergeCallAndResult: true,
	inline: true,
	animatedPendingPreview: true,
	animatedPartialResult: true,
	activitySummary: summarizeActivity,

	renderCall(args: RunCodeRenderArgs, options: RenderResultOptions, uiTheme: Theme): Component {
		const rawCode = typeof args?.code === "string" ? args.code : "";
		const titleRaw = asString(args?.title);
		const title = titleRaw ? cleanInline(titleRaw) : rawCode ? inferLabelFromCode(rawCode) : undefined;
		const lang = detectCodeLanguage(rawCode);
		const code = formatEvalCodeForDisplay(rawCode, "js");

		if (!code.trim()) {
			return new Text(
				`${uiTheme.fg("accent", formatStatusIcon("running", uiTheme, options.spinnerFrame))} ${uiTheme.fg("muted", title ?? "run_code …")}`,
				0,
				0,
			);
		}

		let cached: { key: bigint; theme: Theme; width: number; result: string[] } | undefined;
		return markFramedBlockComponent({
			render: (width: number): readonly string[] => {
				const key = new Hasher()
					.u32(width)
					.bool(options.expanded)
					.optional(options.spinnerFrame !== undefined ? String(options.spinnerFrame) : undefined)
					.u32(previewWindowRows())
					.optional(title)
					.str(code)
					.digest();
				if (cached && cached.theme === uiTheme && cached.width === width && cached.key === key) {
					return cached.result;
				}
				const result = renderCodeCell(
					{
						code,
						language: lang,
						showLanguage: true,
						title,
						status: options.spinnerFrame !== undefined ? "running" : "pending",
						spinnerFrame: options.spinnerFrame,
						width,
						codeTail: true,
						codeMaxLines: previewWindowRows(),
						expanded: options.expanded,
					},
					uiTheme,
				);
				cached = { key, theme: uiTheme, width, result };
				return result;
			},
			invalidate: () => {
				cached = undefined;
			},
		});
	},

	renderResult(
		result: { content: Array<{ type: string; text?: string }>; details?: RunCodeRenderDetails; isError?: boolean },
		options: RenderResultOptions & { renderContext?: Record<string, unknown> },
		uiTheme: Theme,
		args?: RunCodeRenderArgs,
	): Component {
		const details = result.details;
		const rawCode = typeof args?.code === "string" ? args.code : "";
		const lang = detectCodeLanguage(rawCode);
		const code = rawCode ? formatEvalCodeForDisplay(rawCode, "js") : "";
		const titleRaw = asString(args?.title);
		const title = titleRaw ? cleanInline(titleRaw) : rawCode ? inferLabelFromCode(rawCode) : undefined;
		const isError =
			result.isError === true ||
			details?.isError === true ||
			(details?.exitCode !== undefined && details.exitCode !== 0) ||
			Boolean(asString(details?.preflightError));
		const calls = normalizeCalls(details);
		const totalEvents = asNumber(details?.totalStatusEvents) ?? calls.length;
		const preflightError = asString(details?.preflightError);
		const cleanedPreflight = preflightError ? cleanBlock(preflightError) : undefined;
		const outputLogPath = asString(details?.outputLogPath);
		const droppedSubCalls = asNumber(details?.droppedSubCalls) ?? 0;
		const totalSubCalls = asNumber(details?.totalSubCalls);
		const scriptId = asString(details?.scriptId);
		const isBackground = details?.background === true;
		const outputText = result.content
			.filter(
				(block): block is { type: "text"; text: string } => block.type === "text" && typeof block.text === "string",
			)
			.map(block => cleanBlock(block.text))
			.join("")
			.trimEnd();

		let cached: { key: bigint; theme: Theme; width: number; lines: string[] } | undefined;
		return markFramedBlockComponent({
			render: (width: number): readonly string[] => {
				const expanded = (options.renderContext?.expanded as boolean | undefined) ?? options.expanded;
				const isPartial = options.isPartial === true;
				const spinnerFrame = options.spinnerFrame;
				const previewLines = Math.min(RUN_CODE_DEFAULT_PREVIEW_LINES, previewWindowRows());
				const hasher = new Hasher()
					.u32(width)
					.bool(expanded)
					.bool(isPartial)
					.optional(spinnerFrame !== undefined ? String(spinnerFrame) : undefined)
					.u32(previewLines)
					.bool(rendererLookup !== undefined)
					.bool(isError)
					.bool(isBackground)
					.bool(details?.truncated === true)
					.u32(details?.durationMs !== undefined ? Math.max(0, Math.round(details.durationMs)) >>> 0 : 0xffffffff)
					.bool(details?.durationMs !== undefined)
					.u32(details?.exitCode !== undefined ? details.exitCode >>> 0 : 0xffffffff)
					.bool(details?.exitCode !== undefined)
					.u32(totalEvents >>> 0)
					.u32(droppedSubCalls >>> 0)
					.u32((totalSubCalls ?? 0) >>> 0)
					.optional(title)
					.optional(scriptId)
					.optional(outputLogPath)
					.optional(cleanedPreflight)
					.str(code)
					.str(outputText);
				hashCalls(hasher, calls);
				const key = hasher.digest();
				if (cached && cached.theme === uiTheme && cached.width === width && cached.key === key) {
					return cached.lines;
				}

				const lines: string[] = [];
				const statusState = isPartial ? "running" : isError ? "error" : "done";
				const statusColor = isPartial ? "accent" : isError ? "error" : "success";
				const icon = uiTheme.fg(
					statusColor,
					formatStatusIcon(statusState, uiTheme, isPartial ? spinnerFrame : undefined),
				);
				const { toolBadges, failedCount } = splitSummaryBadges(calls, totalEvents);
				const formattedToolBadges = toolBadges.map(badge => formatBadge(badge, "muted", uiTheme));
				const criticalBadges: string[] = [];
				if (isBackground && !isError) criticalBadges.push(formatBadge("bg", "accent", uiTheme));
				if (failedCount > 0) criticalBadges.push(formatBadge(`${failedCount} failed`, "error", uiTheme));
				if (isError && details?.exitCode !== undefined && details.exitCode !== 0) {
					criticalBadges.push(formatBadge(`exit ${details.exitCode}`, "error", uiTheme));
				}
				const durationText =
					details?.durationMs !== undefined && details.durationMs >= 0
						? `${uiTheme.sep.dot}${uiTheme.fg("dim", formatDuration(details.durationMs))}`
						: "";
				lines.push(
					buildRunCodeHeader({
						icon,
						title: title ?? "run_code",
						toolBadges: formattedToolBadges,
						criticalBadges,
						durationText,
						width,
						uiTheme,
					}),
				);

				if (isBackground && scriptId) {
					lines.push(
						truncateToWidth(
							uiTheme.fg(
								"muted",
								`Background script ${cleanInline(scriptId)} — use wait_for_script to wait, inspect, or kill`,
							),
							width,
						),
					);
				} else if (expanded && scriptId) {
					lines.push(truncateToWidth(uiTheme.fg("dim", `script ${cleanInline(scriptId)}`), width));
				}

				if (cleanedPreflight) {
					lines.push(truncateToWidth(uiTheme.fg("error", "Preflight rejected"), width));
					if (!outputText || !outputText.includes(cleanedPreflight)) {
						for (const line of cleanedPreflight.split("\n")) {
							lines.push(
								expanded ? uiTheme.fg("error", line) : truncateToWidth(uiTheme.fg("error", line), width),
							);
						}
					}
				}

				if (code && (isPartial || expanded)) {
					lines.push(
						...renderCodeCell(
							{
								code,
								language: lang,
								showLanguage: true,
								title,
								status: isPartial ? "running" : isError ? "error" : "complete",
								spinnerFrame,
								width,
								codeTail: isPartial,
								codeMaxLines: previewLines,
								expanded,
							},
							uiTheme,
						),
					);
				}

				const callLines = renderInnerCalls({
					calls,
					totalStatusEvents: details?.totalStatusEvents,
					expanded,
					isPartial,
					truncated: details?.truncated === true,
					spinnerFrame,
					width,
					uiTheme,
				});
				if (callLines.length > 0) lines.push(...callLines);

				if (droppedSubCalls > 0) {
					const omittedText =
						totalSubCalls !== undefined
							? `… ${droppedSubCalls} sub-call${droppedSubCalls === 1 ? "" : "s"} omitted (${totalSubCalls} total)`
							: `… ${droppedSubCalls} sub-call${droppedSubCalls === 1 ? "" : "s"} omitted`;
					lines.push(truncateToWidth(uiTheme.fg("warning", omittedText), width));
				}

				if (outputText) {
					const innerWidth = outputBlockContentWidth(width);
					const styled = outputText
						.split("\n")
						.map(line => (isError ? uiTheme.fg("error", line) : uiTheme.fg("toolOutput", line)))
						.join("\n");
					if (expanded) {
						lines.push(...styled.split("\n"));
					} else {
						const truncated = truncateToVisualLines(styled, previewLines, innerWidth);
						if (truncated.skippedCount > 0) {
							lines.push(
								truncateToWidth(
									uiTheme.fg("dim", `… (${truncated.skippedCount} earlier lines, ctrl+o to expand)`),
									width,
								),
							);
						}
						lines.push(...truncated.visualLines);
					}
				}

				if (details?.truncated) {
					lines.push(truncateToWidth(uiTheme.fg("warning", "Output truncated (head + tail preserved)"), width));
				}

				if (outputLogPath) {
					lines.push(truncateToWidth(uiTheme.fg("dim", `Full output log: ${cleanPath(outputLogPath)}`), width));
				}

				cached = { key, theme: uiTheme, width, lines };
				return lines;
			},
			invalidate: () => {
				cached = undefined;
			},
		});
	},
};
