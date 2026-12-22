/**
 * `run_code` (Code Mode) — structured orchestration card.
 *
 * Replaces the generic JSON parameter dump with:
 * - Header: semantic `title` (or first inner `tools.<name>(...)` call),
 *   aggregated inner-tool badges from `details.statusEvents`, and duration.
 * - Body: structured inner-call trace (status/name/duration), clean output
 *   (stripping trailing `Wall time:` once shown as a badge), and a syntax-
 *   highlighted JS/TS code block without wrapping JSON noise.
 */
import type { ReactNode } from "react";
import { ImageStatusGrid, type ImageStatusSlot } from "../../components/transcript/image-status-grid";
import { WidgetCard, type WidgetPayload } from "../../components/transcript/widget-standalone";
import { t } from "../../i18n/index.js";
import { fmtDuration } from "../../lib/format";
import { Badges, CodeBlock, InvalidArg, Output, ResultImages, ResultVideo, ResultVideos } from "../parts";
import { type PresentedFile, PresentFilesCard, parsePresentedFiles } from "../presented";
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
	tool: string;
	ok: boolean;
	durationMs: number | null;
	detail: string;
}

function statusEventsOf(details: Record<string, unknown> | null): InnerStatusEvent[] {
	const raw = details?.statusEvents;
	if (!Array.isArray(raw)) return [];
	const out: InnerStatusEvent[] = [];
	for (const item of raw) {
		if (!isRecord(item)) continue;
		const tool = str(item.tool) ?? str(item.name) ?? str(item.op) ?? str(item.type) ?? "";
		if (!tool) continue;
		const status = str(item.status)?.toLowerCase();
		const errText = str(item.error);
		const ok = !(
			item.ok === false ||
			item.isError === true ||
			item.hasError === true ||
			status === "error" ||
			status === "failed" ||
			Boolean(errText)
		);
		const durationMs = num(item.durationMs);
		const detail = str(item.summary) ?? str(item.label) ?? errText ?? "";
		out.push({ tool, ok, durationMs, detail });
	}
	return out;
}

function aggregateToolCounts(events: readonly InnerStatusEvent[]): string[] {
	const counts = new Map<string, number>();
	for (const event of events) {
		counts.set(event.tool, (counts.get(event.tool) ?? 0) + 1);
	}
	return [...counts.entries()].map(([tool, count]) => (count > 1 ? `${tool} ×${count}` : tool));
}

function inferLabelFromCode(code: string): string {
	const match = /\btools\.([A-Za-z_][A-Za-z0-9_]*)\s*\(/.exec(code);
	if (match) return `tools.${match[1]}()`;
	const firstLine = code
		.split("\n")
		.map(line => line.trim())
		.find(line => line.length > 0 && !line.startsWith("//"));
	return firstLine ?? "";
}

function stripWallTimeFooter(text: string, hasDurationBadge: boolean): string {
	if (!hasDurationBadge) return text;
	return text
		.replace(/\n*\s*Wall time:\s*[\d.]+\s*seconds?(?=\s*(?:\n|$|Command exited with code))/gi, "")
		.replace(/\n{3,}/g, "\n\n")
		.trimEnd();
}

function Summary({ args, result }: ToolRenderProps): ReactNode {
	const details = detailsRecord(result);
	const events = statusEventsOf(details);
	const title = str(args.title)?.trim() ?? "";
	const code = str(args.code) ?? "";
	const label = title || inferLabelFromCode(code);
	const durationMs = num(details?.durationMs);
	const durationBadge = durationMs !== null && durationMs >= 0 ? fmtDuration(durationMs) : null;
	const toolBadges = aggregateToolCounts(events);
	const badges = [...toolBadges.slice(0, 3), durationBadge];
	if (toolBadges.length > 3) badges.splice(3, 0, `+${toolBadges.length - 3}`);
	return (
		<>
			{label ? <span>{truncate(label, 72)}</span> : null}
			<Badges items={badges} />
		</>
	);
}

function Body({ args, result, host }: ToolRenderProps): ReactNode {
	const details = detailsRecord(result);
	const code = str(args.code);
	const title = str(args.title)?.trim() ?? "";
	const events = statusEventsOf(details);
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

	const codeMeta: string[] = [];
	if (title) codeMeta.push(title);
	codeMeta.push("js");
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
			{events.length > 0 && (
				<div className="tv-kv" role="list" aria-label={t("tools.toolEval")}>
					{events.map((event, index) => (
						<div key={`${event.tool}-${index}`} role="listitem" className="tv-row">
							<span className={event.ok ? "tv-k" : "tv-k tv-err"}>
								{event.ok ? "✓ " : "✕ "}
								{event.tool}
							</span>
							<span className="tv-v">
								{event.detail ? `${truncate(event.detail, 80)} ` : ""}
								{event.durationMs !== null ? `(${fmtDuration(event.durationMs)})` : ""}
							</span>
						</div>
					))}
				</div>
			)}
			{outputText ? <Output text={outputText} maxLines={16} error={isError} /> : null}
			{truncated ? <div className="tv-muted">{t("tools.outputTruncated")}</div> : null}
			<details className="tv-disclosure" open={isError && !outputText ? true : undefined}>
				<summary>{codeMeta.join(" · ")}</summary>
				<CodeBlock code={code} lang="javascript" />
			</details>
		</div>
	);
}

export const runCodeRenderer: ToolRenderer = { Summary, Body };
