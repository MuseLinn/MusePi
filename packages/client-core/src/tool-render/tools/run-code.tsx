/**
 * `run_code` (Code Mode) — structured orchestration card.
 *
 * Replaces the generic JSON parameter dump with:
 * - Header: semantic `title`, shared activity label, or inferred
 *   `tools.<name>()` / `tools["mcp__..."]()` call, aggregated inner-tool badges
 *   from live `statusEvents` + `subCalls`, and duration.
 * - Body: interactive expandable inner-call rows (status/namespace/summary/
 *   duration + args/output preview), pagination past 24 rows, clean head+tail
 *   output, and a TS/JS-aware code disclosure with a tactile copy action.
 */
import type { ReactNode } from "react";
import { useState } from "react";
import { ImageStatusGrid, type ImageStatusSlot } from "../../components/transcript/image-status-grid";
import { WidgetCard, type WidgetPayload } from "../../components/transcript/widget-standalone";
import { t } from "../../i18n/index.js";
import { fmtDuration } from "../../lib/format";
import { type ToolActivityKind, toolActivityKind } from "../../lib/tool-activity";
import { Badge, Badges, CodeBlock, InvalidArg, Output, ResultImages, ResultVideo, ResultVideos } from "../parts";
import { parsePresentedFiles, type PresentedFile, PresentFilesCard } from "../presented";
import type { ToolRenderer, ToolRenderProps, ToolResultBlock, ToolResultLike } from "../types";
import { detailsRecord, isRecord, num, resultImagesOf, resultTextOf, str, truncate } from "../util";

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

const STATUS_LIST_LIMIT = 24;
const STATUS_LIST_INITIAL = 20;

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

/** True when a `run_code` result carries hoisted standalone cards (via unified
 *  `subCalls` or legacy persisted fields) that should survive folded turns. */
export function hasRunCodeStandaloneSurface(details: Record<string, unknown> | null): boolean {
	if (!details) return false;
	const subCalls = extractRunCodeSubCalls(details);
	if (subCalls.some(sub => sub.name !== "present")) return true;
	const legacy = extractRunCodeRichDisplay(details);
	return legacy.imageSlots.length > 0 || legacy.widgets.length > 0 || Boolean(legacy.videoUrl);
}

/** Strip rich-display fields already hoisted to standalone cards by ToolCard
 *  so expanding the collapsed `run_code` row never duplicates images/widgets. */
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
function sanitizeRunCodeOutput(text: string): string {
	if (!text) return text;
	return text
		.replace(/("data"\s*:\s*")[A-Za-z0-9+/=]{120,}("?)/g, "$1[base64 omitted]$2")
		.replace(/(data:image\/[a-zA-Z0-9.+-]+;base64,)[A-Za-z0-9+/=]{120,}/g, "$1[base64 omitted]");
}

interface InnerStatusEvent {
	id: string;
	tool: string;
	running: boolean;
	ok: boolean;
	durationMs: number | null;
	detail: string;
	argsPreview: string;
	outputPreview: string;
	error: string;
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
		const tool = rawTool === "run" && str(item.cmd) ? "bash" : rawTool;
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
		const detail = legacyStatusDetail(item, errText);
		const id = str(item.toolCallId) ?? `${tool}-${i}`;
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
			<span className="tv-rc-mcp-dot">.</span>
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

function stripWallTimeFooter(text: string, hasDurationBadge: boolean): string {
	if (!hasDurationBadge) return text;
	return text
		.replace(/\n*\s*Wall time:\s*[\d.]+\s*seconds?(?=\s*(?:\n|$|Command exited with code))/gi, "")
		.replace(/\n{3,}/g, "\n\n")
		.trimEnd();
}

function CopyCodeButton({ code }: { code: string }): ReactNode {
	const [copied, setCopied] = useState(false);
	return (
		<button
			type="button"
			className={`tv-rc-copy${copied ? " tv-rc-copy--done" : ""}`}
			aria-label={t(copied ? "tools.runCodeCopied" : "tools.runCodeCopy")}
			onClick={e => {
				e.preventDefault();
				e.stopPropagation();
				void navigator.clipboard?.writeText(code).then(
					() => {
						setCopied(true);
						setTimeout(() => setCopied(false), 1600);
					},
					() => undefined,
				);
			}}
		>
			{t(copied ? "tools.runCodeCopied" : "tools.runCodeCopy")}
		</button>
	);
}

function StatusEventRow({ event }: { event: InnerStatusEvent }): ReactNode {
	const [expanded, setExpanded] = useState(false);
	const hasDetail = Boolean(event.argsPreview || event.outputPreview || event.error);
	const glyph = event.running ? "…" : event.ok ? "✓" : "✕";
	const stateCls = event.running ? "tv-rc-call--run" : event.ok ? "tv-rc-call--ok" : "tv-rc-call--err";
	const head = (
		<>
			<span className={`tv-rc-glyph ${stateCls}`} aria-hidden>
				{glyph}
			</span>
			<span className="tv-rc-tool">{renderToolChip(event.tool)}</span>
			{event.detail ? <span className="tv-rc-detail">{truncate(event.detail, 96)}</span> : null}
			{event.durationMs !== null ? <span className="tv-rc-dur">{fmtDuration(event.durationMs)}</span> : null}
		</>
	);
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
			{expanded && hasDetail ? (
				<div className="tv-rc-call-body">
					{event.argsPreview ? (
						<Output text={event.argsPreview} maxLines={6} title={t("tools.runCodeArgs")} variant="code" />
					) : null}
					{event.error || event.outputPreview ? (
						<Output
							text={event.error || event.outputPreview}
							maxLines={8}
							title={t("tools.runCodeOutput")}
							error={!event.ok}
							variant="plain"
						/>
					) : null}
				</div>
			) : null}
		</div>
	);
}

function StatusEventList({
	events,
	totalEvents,
}: {
	events: readonly InnerStatusEvent[];
	totalEvents: number | null;
}): ReactNode {
	const [limit, setLimit] = useState(STATUS_LIST_INITIAL);
	const omittedAtProducer = totalEvents !== null && totalEvents > events.length ? totalEvents - events.length : 0;
	const listed = events.length > STATUS_LIST_LIMIT ? events.slice(0, limit) : events;
	const remaining = events.length - listed.length;
	return (
		<div className="tv-rc-calls" role="list" aria-label={t("tools.toolEval")}>
			{omittedAtProducer > 0 ? (
				<div className="tv-muted tv-rc-omitted">
					{t("tools.runCodeEarlierCalls", { count: String(omittedAtProducer) })}
				</div>
			) : null}
			{listed.map(event => (
				<StatusEventRow key={event.id} event={event} />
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
	const events = statusEventsOf(details);
	const title = str(args.title)?.trim() ?? "";
	const code = str(args.code) ?? "";
	const shared = !title ? sharedActivityLabel(events) : null;
	const label = title || shared?.label || inferLabelFromCode(code);
	const durationMs = num(details?.durationMs);
	const durationBadge = durationMs !== null && durationMs >= 0 ? fmtDuration(durationMs) : null;
	const failedCount = events.filter(e => !e.running && !e.ok).length;
	const totalEvents = num(details?.totalStatusEvents);
	const displayTotal = totalEvents !== null && totalEvents > events.length ? totalEvents : events.length;
	const toolCounts = shared ? (displayTotal > 1 ? [`×${displayTotal}`] : []) : aggregateToolCounts(events);
	const toolBadges: ReactNode[] = [...toolCounts.slice(0, 3)];
	if (!shared && toolCounts.length > 3) toolBadges.push(`+${toolCounts.length - 3}`);
	if (durationBadge) toolBadges.push(durationBadge);
	return (
		<>
			{label ? <span>{truncate(label, 72)}</span> : null}
			<Badges items={toolBadges} />
			{failedCount > 0 ? <Badge tone="err">{`✕ ${failedCount}`}</Badge> : null}
		</>
	);
}

function Body({ args, result, host }: ToolRenderProps): ReactNode {
	const details = detailsRecord(result);
	const code = str(args.code);
	const title = str(args.title)?.trim() ?? "";
	const events = statusEventsOf(details);
	const totalStatusEvents = num(details?.totalStatusEvents);
	const durationMs = num(details?.durationMs);
	const exitCode = num(details?.exitCode);
	const truncated = details?.truncated === true;
	const isError = result?.isError === true || (exitCode !== null && exitCode !== 0);
	const rawText = resultTextOf(result);
	const outputText = sanitizeRunCodeOutput(stripWallTimeFooter(rawText, durationMs !== null && durationMs >= 0));

	if (code === null) {
		return (
			<>
				<InvalidArg what="code" />
				<ResultImages result={result} />
				{outputText ? <Output text={outputText} maxLines={16} error={isError} /> : null}
			</>
		);
	}

	const scriptLang = detectScriptLang(code);
	const codeMeta: string[] = [];
	if (title) codeMeta.push(title);
	codeMeta.push(scriptLang.tag);
	if (durationMs !== null && durationMs >= 0) codeMeta.push(fmtDuration(durationMs));
	if (isError) {
		codeMeta.push(
			exitCode !== null && exitCode !== 0 ? t("tools.errorWithCode", { code: String(exitCode) }) : t("tools.error"),
		);
	}

	const mergedImages = withDetailImages(result);
	const subCalls = extractRunCodeSubCalls(details);
	const imageSlots = imageSlotsOf(details);
	const widgets = widgetsOf(details);
	const presentedFiles = parsePresentedFiles(details?.presentedFiles);
	let detailVideoUrl = str(details?.videoUrl);
	const extraSubFallback: Array<{ id: string; name: string; text: string; isError: boolean }> = [];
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
			extraSubFallback.push({
				id: sub.toolCallId,
				name: sub.name,
				text: resultTextOf(subRes),
				isError: subRes?.isError === true,
			});
		}
	}

	return (
		<div className="tv-cells">
			{imageSlots.length > 0 ? (
				<ImageStatusGrid slots={imageSlots} host={host} />
			) : (
				<ResultImages result={mergedImages} />
			)}
			{widgets.map((payload, index) => (
				<WidgetCard
					key={`${payload.type}-${payload.title ?? index}`}
					payload={payload}
					host={host}
					className="tr-widget-inplace"
				/>
			))}
			{presentedFiles.length > 0 ? <PresentFilesCard files={presentedFiles} host={host} /> : null}
			{detailVideoUrl ? <ResultVideo src={detailVideoUrl} title={title || undefined} /> : null}
			<ResultVideos result={result} />
			{extraSubFallback.length > 0 ? (
				<div className="tv-rc-calls" role="list">
					{extraSubFallback.map(item => (
						<div
							key={item.id}
							role="listitem"
							className={`tv-rc-call ${item.isError ? "tv-rc-call--err" : "tv-rc-call--ok"}`}
						>
							<div className="tv-rc-call-head">
								<span className="tv-rc-glyph" aria-hidden>
									{item.isError ? "✕" : "✓"}
								</span>
								<span className="tv-rc-tool">{renderToolChip(item.name)}</span>
								{item.text ? <span className="tv-rc-detail">{truncate(item.text, 96)}</span> : null}
							</div>
						</div>
					))}
				</div>
			) : null}
			{events.length > 0 ? <StatusEventList events={events} totalEvents={totalStatusEvents} /> : null}
			{outputText ? <Output text={outputText} maxLines={16} error={isError} /> : null}
			{truncated ? <div className="tv-muted">{t("tools.outputTruncated")}</div> : null}
			<details className="tv-disclosure" open={isError && !outputText ? true : undefined}>
				<summary className="tv-rc-code-sum">
					<span>{codeMeta.join(" · ")}</span>
					<CopyCodeButton code={code} />
				</summary>
				<CodeBlock code={code} lang={scriptLang.lang} />
			</details>
		</div>
	);
}

export const runCodeRenderer: ToolRenderer = { Summary, Body };
