/**
 * TUI renderer for `run_code` (Code Mode).
 *
 * Kept separate from `run-code.ts` (matching `eval-render.ts`) so `renderers.ts`
 * never pulls the JS eval runtime graph into module-init order.
 */
import type { Component } from "@musepi/pi-tui";
import { Text } from "@musepi/pi-tui";
import type { EvalStatusEvent } from "../eval/types";
import type { RenderResultOptions } from "../extensibility/custom-tools/types";
import {
	formatBadge,
	formatDuration,
	formatStatusIcon,
	previewWindowRows,
	replaceTabs,
	shortenPath,
	truncateToWidth,
} from "../render/render-utils";
import type { Theme } from "../render/theme/theme";
import { truncateToVisualLines } from "../render/visual-truncate";
import { markFramedBlockComponent, outputBlockContentWidth, renderCodeCell } from "../tui";
import { formatEvalCodeForDisplay } from "./eval-format";
import type { ToolActivityContext, ToolActivitySummary } from "./renderers";

const RUN_CODE_DEFAULT_PREVIEW_LINES = 10;
const RUN_CODE_COLLAPSED_CALL_TAIL = 8;
const RUN_CODE_EXPANDED_CALL_LIMIT = 60;

const TS_HINT_RE =
	/(?:\binterface\s+\w|\btype\s+\w+\s*=|\b(?:as|satisfies)\s+(?:[A-Z]|\bconst\b)|:\s*(?:string|number|boolean|any|unknown|void|never|object|[A-Z]\w*)\b|<\s*[A-Z]\w*\s*[,>])/;

interface RunCodeRenderArgs {
	code?: string;
	title?: string;
	__partialJson?: string;
}

interface RunCodeRenderSubCall {
	toolCallId?: string;
	name?: string;
	running?: boolean;
	result?: { isError?: boolean };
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
}

interface NormalizedCallLine {
	tool: string;
	running: boolean;
	ok: boolean;
	detail: string;
	durationMs?: number;
	error?: string;
}

function asString(value: unknown): string | undefined {
	return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function asNumber(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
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
	return firstLine ? truncateToWidth(replaceTabs(firstLine), 64) : "";
}

function eventDetail(event: EvalStatusEvent): string {
	const summary = asString(event.summary) ?? asString(event.label);
	if (summary) {
		const tool = asString(event.tool) ?? asString(event.op) ?? "";
		if (tool === "read" || tool === "write" || tool === "edit" || tool === "read_image") {
			return shortenPath(summary);
		}
		return replaceTabs(summary);
	}
	const cmd = asString(event.cmd);
	if (cmd) return replaceTabs(cmd);
	const path = asString(event.path);
	if (path) return shortenPath(path);
	const pattern = asString(event.pattern);
	if (pattern) {
		const count = asNumber(event.count);
		return count !== undefined ? `${replaceTabs(pattern)} (${count})` : replaceTabs(pattern);
	}
	const title = asString(event.title);
	if (title) return replaceTabs(title);
	const prompt = asString(event.prompt);
	if (prompt) return replaceTabs(prompt);
	return "";
}

function normalizeCalls(details: RunCodeRenderDetails | undefined): NormalizedCallLine[] {
	const events = Array.isArray(details?.statusEvents) ? details.statusEvents : [];
	const out: NormalizedCallLine[] = [];
	for (const event of events) {
		if (!event || typeof event !== "object") continue;
		const rawTool = asString(event.tool) ?? asString(event.name) ?? asString(event.op) ?? "";
		if (!rawTool || rawTool === "__subcall__" || rawTool === "timeout-pause" || rawTool === "timeout-resume")
			continue;
		const tool = rawTool === "run" && asString(event.cmd) ? "bash" : rawTool;
		const status = asString(event.status)?.toLowerCase();
		const running = status === "running";
		const exitCode = asNumber(event.code);
		const error = asString(event.error);
		const ok =
			running ||
			!(
				event.ok === false ||
				event.isError === true ||
				event.hasError === true ||
				status === "error" ||
				status === "failed" ||
				(exitCode !== undefined && exitCode !== 0) ||
				Boolean(error)
			);
		out.push({
			tool: shortenMcpName(tool),
			running,
			ok,
			detail: eventDetail(event),
			durationMs: asNumber(event.durationMs),
			error: error ? replaceTabs(error).split("\n")[0] : undefined,
		});
	}
	if (out.length === 0 && Array.isArray(details?.subCalls)) {
		for (const sub of details.subCalls) {
			if (!sub || typeof sub !== "object" || !asString(sub.name)) continue;
			const running = sub.running === true;
			const ok = running || sub.result?.isError !== true;
			out.push({
				tool: shortenMcpName(sub.name!),
				running,
				ok,
				detail: "",
			});
		}
	}
	return out;
}

function formatCallSummaryBadges(calls: readonly NormalizedCallLine[], totalCount: number): string[] {
	const counts = new Map<string, number>();
	let failed = 0;
	for (const call of calls) {
		counts.set(call.tool, (counts.get(call.tool) ?? 0) + 1);
		if (!call.running && !call.ok) failed += 1;
	}
	const badges = [...counts.entries()].slice(0, 3).map(([name, count]) => (count > 1 ? `${name} ×${count}` : name));
	if (counts.size > 3) badges.push(`+${counts.size - 3}`);
	if (totalCount > calls.length) badges.push(`${totalCount} calls`);
	if (failed > 0) badges.push(`${failed} failed`);
	return badges;
}

function renderInnerCalls(
	calls: readonly NormalizedCallLine[],
	totalStatusEvents: number | undefined,
	expanded: boolean,
	spinnerFrame: number | undefined,
	width: number,
	uiTheme: Theme,
): string[] {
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
	for (const call of shown) {
		const iconState = call.running ? "running" : call.ok ? "done" : "error";
		const iconColor = call.running ? "accent" : call.ok ? "success" : "error";
		const icon = uiTheme.fg(iconColor, formatStatusIcon(iconState, uiTheme, call.running ? spinnerFrame : undefined));
		const dur = call.durationMs !== undefined ? uiTheme.fg("dim", ` ${formatDuration(call.durationMs)}`) : "";
		const detail = call.detail
			? ` ${uiTheme.fg("muted", truncateToWidth(call.detail, Math.max(16, width - 30)))}`
			: "";
		const err = !call.ok && call.error ? ` ${uiTheme.fg("error", truncateToWidth(call.error, 48))}` : "";
		lines.push(truncateToWidth(`${icon} ${uiTheme.fg("accent", call.tool)}${detail}${dur}${err}`, width));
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
		detail: title || inferLabelFromCode(code) || undefined,
	};
}

export const runCodeToolRenderer = {
	mergeCallAndResult: true,
	inline: true,
	animatedPendingPreview: true,
	animatedPartialResult: true,
	activitySummary: summarizeActivity,

	renderCall(args: RunCodeRenderArgs, options: RenderResultOptions, uiTheme: Theme): Component {
		const rawCode = typeof args?.code === "string" ? args.code : "";
		const title = asString(args?.title) ?? (rawCode ? inferLabelFromCode(rawCode) : undefined);
		const lang = detectCodeLanguage(rawCode);
		const code = formatEvalCodeForDisplay(rawCode, "js");

		if (!code.trim()) {
			return new Text(
				`${uiTheme.fg("accent", formatStatusIcon("running", uiTheme, options.spinnerFrame))} ${uiTheme.fg("muted", title ?? "run_code …")}`,
				0,
				0,
			);
		}

		let cached: { key: string; width: number; result: string[] } | undefined;
		return markFramedBlockComponent({
			render: (width: number): readonly string[] => {
				const key = `${options.expanded ? 1 : 0}|${options.spinnerFrame ?? "-"}|${previewWindowRows()}|${title ?? ""}|${code.length}`;
				if (cached && cached.key === key && cached.width === width) return cached.result;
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
				cached = { key, width, result };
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
		const expanded = (options.renderContext?.expanded as boolean | undefined) ?? options.expanded;
		const rawCode = typeof args?.code === "string" ? args.code : "";
		const lang = detectCodeLanguage(rawCode);
		const code = rawCode ? formatEvalCodeForDisplay(rawCode, "js") : "";
		const title = asString(args?.title) ?? (rawCode ? inferLabelFromCode(rawCode) : undefined);
		const isError =
			result.isError === true ||
			details?.isError === true ||
			(details?.exitCode !== undefined && details.exitCode !== 0);
		const calls = normalizeCalls(details);
		const totalEvents = asNumber(details?.totalStatusEvents) ?? calls.length;
		const outputText = result.content
			.filter(
				(block): block is { type: "text"; text: string } => block.type === "text" && typeof block.text === "string",
			)
			.map(block => block.text)
			.join("")
			.trimEnd();

		let cached: { key: string; width: number; lines: string[] } | undefined;
		return markFramedBlockComponent({
			render: (width: number): readonly string[] => {
				const previewLines = Math.min(RUN_CODE_DEFAULT_PREVIEW_LINES, previewWindowRows());
				const key = `${expanded ? 1 : 0}|${options.isPartial ? 1 : 0}|${options.spinnerFrame ?? "-"}|${previewLines}|${calls.length}|${outputText.length}|${isError ? 1 : 0}`;
				if (cached && cached.key === key && cached.width === width) return cached.lines;

				const lines: string[] = [];
				const statusState = options.isPartial ? "running" : isError ? "error" : "done";
				const statusColor = options.isPartial ? "accent" : isError ? "error" : "success";
				const icon = uiTheme.fg(
					statusColor,
					formatStatusIcon(statusState, uiTheme, options.isPartial ? options.spinnerFrame : undefined),
				);
				const badges = formatCallSummaryBadges(calls, totalEvents)
					.map(badge => formatBadge(badge, badge.endsWith("failed") ? "error" : "muted", uiTheme))
					.join(" ");
				const dur =
					details?.durationMs !== undefined && details.durationMs >= 0
						? `${uiTheme.sep.dot}${uiTheme.fg("dim", formatDuration(details.durationMs))}`
						: "";
				const headTitle = title
					? ` ${uiTheme.fg("accent", uiTheme.bold(truncateToWidth(title, 48)))}`
					: ` ${uiTheme.fg("accent", uiTheme.bold("run_code"))}`;
				const exitBadge =
					isError && details?.exitCode !== undefined && details.exitCode !== 0
						? ` ${formatBadge(`exit ${details.exitCode}`, "error", uiTheme)}`
						: "";
				lines.push(truncateToWidth(`${icon}${headTitle}${badges ? ` ${badges}` : ""}${exitBadge}${dur}`, width));

				if (code && (options.isPartial || expanded)) {
					lines.push(
						...renderCodeCell(
							{
								code,
								language: lang,
								showLanguage: true,
								title,
								status: options.isPartial ? "running" : isError ? "error" : "complete",
								spinnerFrame: options.spinnerFrame,
								width,
								codeTail: options.isPartial,
								codeMaxLines: previewLines,
								expanded,
							},
							uiTheme,
						),
					);
				}

				const callLines = renderInnerCalls(
					calls,
					details?.totalStatusEvents,
					expanded,
					options.spinnerFrame,
					width,
					uiTheme,
				);
				if (callLines.length > 0) lines.push(...callLines);

				if (outputText) {
					const innerWidth = outputBlockContentWidth(width);
					const styled = outputText
						.split("\n")
						.map(line => {
							const cleaned = replaceTabs(line);
							return isError ? uiTheme.fg("error", cleaned) : uiTheme.fg("toolOutput", cleaned);
						})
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

				cached = { key, width, lines };
				return lines;
			},
			invalidate: () => {
				cached = undefined;
			},
		});
	},
};
