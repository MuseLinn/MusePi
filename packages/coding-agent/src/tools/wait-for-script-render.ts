/**
 * TUI renderer for `wait_for_script` (Code Mode background scripts).
 *
 * Leaf module with zero imports from tool runtime, eval, or session modules so
 * `renderers.ts` never pulls execution state into module-init order.
 */
import type { Component } from "@musepi/pi-tui";
import { Text, visibleWidth } from "@musepi/pi-tui";
import { sanitizeText } from "@musepi/pi-utils";
import type { RenderResultOptions } from "../extensibility/custom-tools/types";
import {
	formatBadge,
	formatDuration,
	formatStatusIcon,
	previewWindowRows,
	replaceTabs,
	shortenPath,
	type ToolUIColor,
	truncateToWidth,
} from "../render/render-utils";
import type { Theme, ThemeColor } from "../render/theme/theme";
import { truncateToVisualLines } from "../render/visual-truncate";
import { Hasher, markFramedBlockComponent, outputBlockContentWidth } from "../tui";

const WAIT_PREVIEW_LINES = 6;

export type WaitForScriptAction = "wait" | "status" | "kill";
export type WaitForScriptStatus = "running" | "done" | "error" | "killed";

interface WaitForScriptRenderArgs {
	action?: WaitForScriptAction | string;
	scriptId?: string;
	timeout?: number;
}

interface WaitForScriptRenderDetails {
	scriptId?: string;
	status?: WaitForScriptStatus | string;
	durationMs?: number;
	outputLogPath?: string;
	exitCode?: number;
	error?: string;
	title?: string;
	truncated?: boolean;
	totalCodePoints?: number;
	totalStatusEvents?: number;
	totalSubCalls?: number;
	droppedSubCalls?: number;
	isError?: boolean;
}

interface WaitForScriptActivityContext {
	readonly expanded: boolean;
	readonly isPartial: boolean;
	readonly spinnerFrame?: number;
	readonly renderContext?: Record<string, unknown>;
}

interface WaitForScriptActivitySummary {
	label: string;
	detail?: string;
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

function shortScriptId(scriptId: string | undefined): string | undefined {
	const cleaned = scriptId ? cleanInline(scriptId) : undefined;
	if (!cleaned) return undefined;
	return cleaned.length > 16 ? cleaned.slice(0, 16) : cleaned;
}

function normalizeStatus(
	details: WaitForScriptRenderDetails | undefined,
	isPartial: boolean,
	isErrorFlag: boolean,
): WaitForScriptStatus {
	const raw = asString(details?.status)?.toLowerCase();
	if (raw === "running" || raw === "done" || raw === "error" || raw === "killed") return raw;
	if (isPartial) return "running";
	if (isErrorFlag || details?.isError === true) return "error";
	return "done";
}

function statusMeta(status: WaitForScriptStatus): {
	icon: "running" | "done" | "error" | "aborted";
	color: ThemeColor;
	badgeColor: ToolUIColor;
} {
	switch (status) {
		case "running":
			return { icon: "running", color: "accent", badgeColor: "accent" };
		case "done":
			return { icon: "done", color: "success", badgeColor: "success" };
		case "error":
			return { icon: "error", color: "error", badgeColor: "error" };
		case "killed":
			return { icon: "aborted", color: "warning", badgeColor: "warning" };
	}
}

/**
 * Reserve status, exit, and duration segments on the right before truncating
 * the left-hand label so terminal width never clips status or timing.
 */
function buildHeaderLine(params: {
	icon: string;
	title: string;
	labelDetail?: string;
	optionalBadges: string[];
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
	const cleanTitle = cleanInline(params.title);
	const detail = params.labelDetail ? cleanInline(params.labelDetail) : "";
	const combined = detail ? `${cleanTitle} ${detail}` : cleanTitle;
	const combinedWidth = visibleWidth(combined);
	const minLabelWidth = Math.min(combinedWidth, Math.min(avail, visibleWidth(cleanTitle) + 4, 24));

	const keptBadges: string[] = [];
	let badgesWidth = 0;
	for (const badge of params.optionalBadges) {
		const needed = 1 + visibleWidth(badge);
		if (badgesWidth + needed + minLabelWidth <= avail) {
			keptBadges.push(badge);
			badgesWidth += needed;
		} else {
			break;
		}
	}

	const labelBudget = Math.max(1, avail - badgesWidth);
	const fittedLabel = combinedWidth <= labelBudget ? combined : truncateToWidth(combined, labelBudget);
	const keptPart = keptBadges.length > 0 ? ` ${keptBadges.join(" ")}` : "";
	const styledLabel = params.uiTheme.fg("accent", params.uiTheme.bold(fittedLabel));
	const line = `${params.icon} ${styledLabel}${keptPart}${rightSuffix}`;
	return visibleWidth(line) > safeWidth ? truncateToWidth(line, safeWidth) : line;
}

function summarizeActivity(
	args: WaitForScriptRenderArgs | undefined,
	context: WaitForScriptActivityContext,
): WaitForScriptActivitySummary {
	const details = context.renderContext?.details as WaitForScriptRenderDetails | undefined;
	const action = asString(args?.action) ?? "wait";
	const id = shortScriptId(asString(details?.scriptId) ?? asString(args?.scriptId));
	return {
		label: "wait_for_script",
		detail: id ? `${action}: ${id}` : action,
	};
}

export const waitForScriptToolRenderer = {
	mergeCallAndResult: true,
	inline: true,
	animatedPendingPreview: true,
	animatedPartialResult: true,
	activitySummary: summarizeActivity,

	renderCall(args: WaitForScriptRenderArgs, options: RenderResultOptions, uiTheme: Theme): Component {
		const action = cleanInline(asString(args?.action) ?? "wait");
		const id = shortScriptId(asString(args?.scriptId));
		const actionBadge = formatBadge(action, "muted", uiTheme);
		let cached: { key: bigint; theme: Theme; width: number; lines: string[] } | undefined;
		return markFramedBlockComponent({
			render: (width: number): readonly string[] => {
				const spinnerFrame = options.spinnerFrame;
				const icon = uiTheme.fg("accent", formatStatusIcon("running", uiTheme, spinnerFrame));
				const key = new Hasher()
					.u32(width)
					.optional(spinnerFrame !== undefined ? String(spinnerFrame) : undefined)
					.str(action)
					.optional(id)
					.digest();
				if (cached && cached.theme === uiTheme && cached.width === width && cached.key === key) {
					return cached.lines;
				}
				const line = buildHeaderLine({
					icon,
					title: "wait_for_script",
					labelDetail: id,
					optionalBadges: [actionBadge],
					criticalBadges: [],
					durationText: "",
					width,
					uiTheme,
				});
				const lines = [line];
				cached = { key, theme: uiTheme, width, lines };
				return lines;
			},
			invalidate: () => {
				cached = undefined;
			},
		});
	},

	renderResult(
		result: {
			content: Array<{ type: string; text?: string }>;
			details?: WaitForScriptRenderDetails;
			isError?: boolean;
		},
		options: RenderResultOptions & { renderContext?: Record<string, unknown> },
		uiTheme: Theme,
		args?: WaitForScriptRenderArgs,
	): Component {
		const details = result.details;
		const action = cleanInline(asString(args?.action) ?? "wait");
		const scriptId = shortScriptId(asString(details?.scriptId) ?? asString(args?.scriptId));
		const title = asString(details?.title);
		const durationMs = asNumber(details?.durationMs);
		const exitCode = asNumber(details?.exitCode);
		const rawError = asString(details?.error);
		const errorText = rawError ? cleanBlock(rawError) : undefined;
		const outputLogPath = asString(details?.outputLogPath);
		const droppedSubCalls = asNumber(details?.droppedSubCalls) ?? 0;
		const totalSubCalls = asNumber(details?.totalSubCalls);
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
				const status = normalizeStatus(details, isPartial, result.isError === true);
				const previewLines = Math.min(WAIT_PREVIEW_LINES, previewWindowRows());
				const key = new Hasher()
					.u32(width)
					.bool(expanded)
					.bool(isPartial)
					.optional(spinnerFrame !== undefined ? String(spinnerFrame) : undefined)
					.u32(previewLines)
					.str(status)
					.str(action)
					.optional(scriptId)
					.optional(title)
					.u32(durationMs !== undefined ? Math.max(0, Math.round(durationMs)) >>> 0 : 0xffffffff)
					.bool(durationMs !== undefined)
					.u32(exitCode !== undefined ? exitCode >>> 0 : 0xffffffff)
					.bool(exitCode !== undefined)
					.optional(errorText)
					.optional(outputLogPath)
					.bool(details?.truncated === true)
					.u32(droppedSubCalls >>> 0)
					.u32((totalSubCalls ?? 0) >>> 0)
					.str(outputText)
					.digest();
				if (cached && cached.theme === uiTheme && cached.width === width && cached.key === key) {
					return cached.lines;
				}

				const meta = statusMeta(status);
				const icon = uiTheme.fg(
					meta.color,
					formatStatusIcon(meta.icon, uiTheme, status === "running" ? spinnerFrame : undefined),
				);
				const criticalBadges: string[] = [formatBadge(status, meta.badgeColor, uiTheme)];
				if (status === "error" && exitCode !== undefined && exitCode !== 0) {
					criticalBadges.push(formatBadge(`exit ${exitCode}`, "error", uiTheme));
				}
				const optionalBadges: string[] = [formatBadge(action, "muted", uiTheme)];
				const durationText =
					durationMs !== undefined && durationMs >= 0
						? `${uiTheme.sep.dot}${uiTheme.fg("dim", formatDuration(durationMs))}`
						: "";
				const labelDetail = title ? `${cleanInline(title)}${scriptId ? ` · ${scriptId}` : ""}` : scriptId;

				const lines: string[] = [
					buildHeaderLine({
						icon,
						title: "wait_for_script",
						labelDetail,
						optionalBadges,
						criticalBadges,
						durationText,
						width,
						uiTheme,
					}),
				];

				if (errorText) {
					const errLines = errorText.split("\n");
					if (expanded) {
						lines.push(...errLines.map(line => uiTheme.fg("error", line)));
					} else {
						const first = errLines[0] ?? "";
						lines.push(truncateToWidth(uiTheme.fg("error", first), width));
					}
				} else if (outputText) {
					const innerWidth = outputBlockContentWidth(width);
					const styled = outputText
						.split("\n")
						.map(line => (status === "error" ? uiTheme.fg("error", line) : uiTheme.fg("toolOutput", line)))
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

				if (droppedSubCalls > 0) {
					const countLabel =
						totalSubCalls !== undefined
							? `… ${droppedSubCalls} sub-call${droppedSubCalls === 1 ? "" : "s"} omitted (${totalSubCalls} total)`
							: `… ${droppedSubCalls} sub-call${droppedSubCalls === 1 ? "" : "s"} omitted`;
					lines.push(truncateToWidth(uiTheme.fg("warning", countLabel), width));
				}

				if (outputLogPath) {
					lines.push(truncateToWidth(uiTheme.fg("dim", `Full output log: ${cleanPath(outputLogPath)}`), width));
				}

				if (details?.truncated) {
					lines.push(truncateToWidth(uiTheme.fg("warning", "Output truncated (head + tail preserved)"), width));
				}

				// Final tab-free guard on plain/styled text lines is guaranteed by cleanBlock/cleanInline/cleanPath.
				cached = { key, theme: uiTheme, width, lines };
				return lines;
			},
			invalidate: () => {
				cached = undefined;
			},
		});
	},
};

export function formatWaitForScriptText(component: Component, width: number): string {
	return component.render(width).join("\n");
}
