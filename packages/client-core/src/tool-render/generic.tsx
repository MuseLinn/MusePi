/**
 * Fallback renderer for tools without a dedicated view.
 *
 * Hierarchy:
 * - Summary: first semantic arg value (`title`, `label`, `name`, `query`,
 *   `path`, `url`, `command`, `prompt`, `message`, `id`) plus a compact count
 *   badge for remaining args instead of dumping raw JSON fragments.
 * - Body: result first (media, JSON-highlighted or error-styled text, or a
 *   quiet empty note), with parameters tucked into a collapsible disclosure
 *   rendered as a compact `KvGrid` for flat scalars or JSON for nested args.
 */
import type { ReactNode } from "react";
import { t } from "../i18n/index.js";
import { Badges, DiffBlock, Kv, KvGrid, Output, ResultImages, ResultText, ResultVideos } from "./parts";
import type { ToolRenderer, ToolRenderProps } from "./types";
import { isRecord, normalizeWs, resultImagesOf, resultTextOf, truncate } from "./util";

const SUMMARY_KEYS = ["title", "label", "name", "query", "path", "url", "command", "prompt", "message", "id"] as const;

function pickSummaryArg(args: Record<string, unknown>): { key: string | null; text: string } {
	for (const key of SUMMARY_KEYS) {
		const value = args[key];
		if (typeof value === "string" && value.trim().length > 0) {
			return { key, text: truncate(normalizeWs(value), 72) };
		}
	}
	for (const [key, value] of Object.entries(args)) {
		if (typeof value === "string" && value.trim().length > 0) {
			return { key, text: truncate(normalizeWs(value), 72) };
		}
		if (typeof value === "number" || typeof value === "boolean") {
			return { key, text: `${key}: ${String(value)}` };
		}
	}
	return { key: null, text: "" };
}

function isFlatScalars(args: Record<string, unknown>): boolean {
	const entries = Object.entries(args);
	if (entries.length === 0 || entries.length > 8) return false;
	return entries.every(([, value]) => {
		if (value === null || value === undefined) return true;
		if (typeof value === "number" || typeof value === "boolean") return true;
		if (typeof value === "string") return value.length <= 160 && !value.includes("\n");
		return false;
	});
}

function tryFormatJson(text: string): string | null {
	const trimmed = text.trim();
	if (!(trimmed.startsWith("{") || trimmed.startsWith("["))) return null;
	try {
		return JSON.stringify(JSON.parse(trimmed), null, 2);
	} catch {
		return null;
	}
}

function Summary({ args }: ToolRenderProps): ReactNode {
	const totalKeys = Object.keys(args).length;
	const { key, text } = pickSummaryArg(args);
	const remaining = key !== null ? Math.max(0, totalKeys - 1) : totalKeys;
	return (
		<>
			{text ? <span>{text}</span> : null}
			{remaining > 0 ? <Badges items={[`${remaining} args`]} /> : null}
		</>
	);
}

/** A line that reads as a URL or bare domain (dimmed second line in search lists). */
function isUrlish(line: string): boolean {
	if (/^https?:\/\//i.test(line)) return true;
	return /^[\w.-]+\.[a-z]{2,}(?:\/\S*)?$/i.test(line);
}

/** Compact result list (aicss web-search): title-ish lines highlighted,
 * URL-ish lines dimmed underneath. */
function SearchList({ text }: { text: string }): ReactNode {
	const lines = text
		.split("\n")
		.map(l => l.trim())
		.filter(l => l.length > 0);
	if (lines.length === 0) return null;
	return (
		<ul className="tr-tool-search">
			{lines.map((line, i) => (
				<li key={i} className={isUrlish(line) ? "tr-tool-search-url" : "tr-tool-search-title"}>
					{line}
				</li>
			))}
		</ul>
	);
}

/** First plausible prompt-ish arg for image tools (used as the caption). */
function imagePrompt(args: Record<string, unknown>): string | null {
	for (const key of ["prompt", "subject", "description", "caption"]) {
		const v = args[key];
		if (typeof v === "string" && v.trim().length > 0) return v.trim();
	}
	return null;
}

function ArgsSection({ args, defaultOpen }: { args: Record<string, unknown>; defaultOpen: boolean }): ReactNode {
	const entries = Object.entries(args);
	if (entries.length === 0) return null;

	let body: ReactNode;
	if (isFlatScalars(args)) {
		body = (
			<KvGrid>
				{entries.map(([k, v]) => (
					<Kv key={k} k={k}>
						{v === null || v === undefined ? "" : String(v)}
					</Kv>
				))}
			</KvGrid>
		);
	} else {
		let argText = "";
		try {
			argText = JSON.stringify(args, null, 2) ?? "";
		} catch {
			argText = String(args);
		}
		if (!argText || argText === "{}") return null;
		body = <Output text={argText} lang="json" variant="code" maxLines={12} />;
	}

	return (
		<details className="tv-disclosure" open={defaultOpen ? true : undefined}>
			<summary>
				{t("tools.args")} · {entries.length}
			</summary>
			{body}
		</details>
	);
}

function Body({ args, result, kind, running }: ToolRenderProps): ReactNode {
	const isError = result?.isError === true;
	const rawText = resultTextOf(result);
	const hasImages = resultImagesOf(result).length > 0;
	const hasVideos = Array.isArray(result?.details && isRecord(result.details) ? result.details.videos : undefined);

	// aicss treatments for kind-detected tools (set by the transcript ToolCard).
	if (kind === "diff" && rawText) {
		return <DiffBlock diff={rawText} maxLines={30} />;
	}
	if (kind === "search") {
		const list = SearchList({ text: rawText });
		if (list !== null) {
			return (
				<div className="tv-cells">
					{list}
					<ResultImages result={result} />
					<ResultVideos result={result} />
					<ArgsSection args={args} defaultOpen={false} />
				</div>
			);
		}
	}
	if (kind === "image") {
		const prompt = imagePrompt(args);
		return (
			<div className="tv-cells">
				<figure className="tr-tool-image">
					<ResultImages result={result} />
					<ResultVideos result={result} />
					{prompt && <figcaption className="tr-tool-image-caption">{prompt}</figcaption>}
				</figure>
				{!hasImages && rawText && <Output text={rawText} maxLines={10} error={isError} />}
				<ArgsSection args={args} defaultOpen={!hasImages && isError} />
			</div>
		);
	}

	const prettyJson = rawText ? tryFormatJson(rawText) : null;
	const hasOutput = rawText.trim().length > 0 || hasImages || hasVideos;

	return (
		<div className="tv-cells">
			<ResultImages result={result} />
			<ResultVideos result={result} />
			{prettyJson !== null ? (
				<Output text={prettyJson} lang="json" variant="code" maxLines={16} error={isError} />
			) : rawText.trim().length > 0 ? (
				<Output text={rawText} maxLines={12} error={isError} />
			) : !running && result !== undefined && !hasOutput ? (
				<div className="tv-muted">No output</div>
			) : null}
			<ArgsSection args={args} defaultOpen={!hasOutput && isError} />
		</div>
	);
}

export const genericRenderer: ToolRenderer = { Summary, Body };
