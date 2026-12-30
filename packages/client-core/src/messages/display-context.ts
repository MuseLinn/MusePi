import type { ChatQuoteAnchor, DisplayContext, MessageDisplayContext } from "@musepi/pi-wire";
import type { AnnotationPayload } from "../annotation/contract";

export type { DisplayContext, MessageDisplayContext } from "@musepi/pi-wire";

type BrowserAnnotationContext = Extract<DisplayContext, { kind: "browser-annotation" }>;
type ChatQuoteContext = Extract<DisplayContext, { kind: "chat-quote" }>;
type FileQuoteContext = Extract<DisplayContext, { kind: "file-quote" }>;
type QuotableContext = ChatQuoteContext | FileQuoteContext;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const optionalString = (value: unknown): boolean => value === undefined || typeof value === "string";
const optionalLine = (value: unknown): boolean =>
	value === undefined || (typeof value === "number" && Number.isInteger(value) && value > 0);
const nonNegativeInteger = (value: unknown): boolean =>
	typeof value === "number" && Number.isInteger(value) && value >= 0;
const optionalNumber = (value: unknown): boolean => value === undefined || typeof value === "number";

function isPdfAnchor(value: unknown): boolean {
	if (!isRecord(value)) return false;
	return (
		optionalLine(value.startPage) &&
		optionalLine(value.endPage) &&
		nonNegativeInteger(value.startIndex) &&
		nonNegativeInteger(value.endIndex) &&
		Array.isArray(value.selections) &&
		optionalNumber(value.fileSize) &&
		optionalNumber(value.fileMtime)
	);
}

/** Anchors arrive from persisted sessions and peer GUIs, so a malformed shape
 *  is dropped instead of making the whole quote unreadable. */
function isChatQuoteAnchor(value: unknown): boolean {
	if (!isRecord(value)) return false;
	return (
		typeof value.text === "string" &&
		optionalString(value.prefix) &&
		optionalString(value.suffix) &&
		optionalNumber(value.start)
	);
}

function isOfficeAnchor(value: unknown): boolean {
	if (!isRecord(value)) return false;
	if (value.kind === "word") return nonNegativeInteger(value.paragraphId);
	if (value.kind === "workbook") {
		return optionalString(value.sheet) && optionalString(value.startCell) && optionalString(value.endCell);
	}
	return value.kind === "presentation" && optionalLine(value.slide) && optionalString(value.shapeId);
}

const isNormalizedUnit = (value: unknown): boolean =>
	typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;

function isImageAnchor(value: unknown): boolean {
	if (!isRecord(value)) return false;
	return (
		optionalString(value.id) &&
		optionalString(value.targetPath) &&
		isNormalizedUnit(value.x) &&
		isNormalizedUnit(value.y) &&
		isNormalizedUnit(value.width) &&
		isNormalizedUnit(value.height) &&
		optionalNumber(value.naturalWidth) &&
		optionalNumber(value.naturalHeight)
	);
}

export function isDisplayContext(value: unknown): value is DisplayContext {
	if (!isRecord(value)) return false;
	if (value.kind === "browser-annotation") {
		return (
			typeof value.pageUrl === "string" &&
			typeof value.prompt === "string" &&
			optionalString(value.comment) &&
			optionalString(value.image)
		);
	}
	if (value.kind === "chat-quote") {
		return (
			typeof value.quote === "string" &&
			optionalString(value.messageId) &&
			optionalString(value.comment) &&
			(value.anchor === undefined || isChatQuoteAnchor(value.anchor))
		);
	}
	if (value.kind === "file-quote") {
		return (
			typeof value.path === "string" &&
			typeof value.quote === "string" &&
			optionalString(value.language) &&
			optionalString(value.comment) &&
			optionalLine(value.startLine) &&
			optionalLine(value.endLine) &&
			(value.pdf === undefined || isPdfAnchor(value.pdf)) &&
			(value.office === undefined || isOfficeAnchor(value.office)) &&
			(value.image === undefined || isImageAnchor(value.image))
		);
	}
	return false;
}

export function createBrowserAnnotationContext({
	payload,
	prompt,
	image,
}: {
	payload: AnnotationPayload;
	prompt: string;
	image?: string;
}): BrowserAnnotationContext {
	return {
		kind: "browser-annotation",
		pageUrl: payload.pageUrl,
		prompt,
		...(payload.comment.trim() ? { comment: payload.comment.trim() } : {}),
		...(image ? { image } : {}),
	};
}

export function createChatQuoteContext({
	messageId,
	quote,
	comment,
	anchor,
}: {
	messageId?: string;
	quote: string;
	comment?: string;
	anchor?: ChatQuoteAnchor;
}): ChatQuoteContext {
	return {
		kind: "chat-quote",
		...(messageId ? { messageId } : {}),
		quote,
		...(comment !== undefined ? { comment } : {}),
		...(anchor ? { anchor } : {}),
	};
}

export function createFileQuoteContext({
	path,
	quote,
	language,
	startLine,
	endLine,
	pdf,
	office,
	image,
	comment,
}: {
	path: string;
	quote: string;
	language?: string;
	startLine?: number;
	endLine?: number;
	pdf?: FileQuoteContext["pdf"];
	office?: FileQuoteContext["office"];
	image?: FileQuoteContext["image"];
	comment?: string;
}): FileQuoteContext {
	return {
		kind: "file-quote",
		path,
		quote,
		...(language ? { language } : {}),
		...(startLine !== undefined && endLine !== undefined ? { startLine, endLine } : {}),
		...(pdf ? { pdf } : {}),
		...(office ? { office } : {}),
		...(image ? { image } : {}),
		...(comment !== undefined ? { comment } : {}),
	};
}

export function normalizeDisplayContexts(value: MessageDisplayContext | undefined): DisplayContext[] {
	return Array.isArray(value) ? value : value ? [value] : [];
}

export function messageDisplayContext(contexts: readonly DisplayContext[]): MessageDisplayContext | undefined {
	if (contexts.length === 0) return undefined;
	return contexts.length === 1 ? contexts[0] : [...contexts];
}

function chatQuotePrompt(context: ChatQuoteContext): string {
	const quote = `> ${context.quote.split("\n").join("\n> ")}`;
	const comment = context.comment?.trim();
	return comment ? `${quote}\n\n${comment}` : quote;
}

/** Compact, readable percentage coordinates for image region comments. */
export function formatImageRegion(anchor: NonNullable<FileQuoteContext["image"]>): string {
	const pct = (v: number): number => Math.round(v * 100);
	const base = `region ${pct(anchor.x)}%,${pct(anchor.y)}% ${pct(anchor.width)}x${pct(anchor.height)}%`;
	if (anchor.naturalWidth && anchor.naturalHeight) {
		const px = Math.round(anchor.x * anchor.naturalWidth);
		const py = Math.round(anchor.y * anchor.naturalHeight);
		const pw = Math.round(anchor.width * anchor.naturalWidth);
		const ph = Math.round(anchor.height * anchor.naturalHeight);
		return `${base} (${px},${py} ${pw}×${ph}px)`;
	}
	return base;
}

const INLINE_IMAGE_PATH_RE = /^musepi-image:\/\/\d+\//;

function fileQuotePrompt(context: FileQuoteContext): string {
	const isVirtualImage = INLINE_IMAGE_PATH_RE.test(context.path);
	const displayPath = isVirtualImage ? context.path.replace(INLINE_IMAGE_PATH_RE, "") || "image.png" : context.path;
	const location = context.pdf
		? ` PDF pages ${context.pdf.startPage}-${context.pdf.endPage}`
		: context.office?.kind === "word"
			? ` Word paragraph ${context.office.paragraphId + 1}`
			: context.office?.kind === "workbook"
				? ` sheet ${context.office.sheet}, cells ${context.office.startCell}:${context.office.endCell}`
				: context.office?.kind === "presentation"
					? ` slide ${context.office.slide}, shape ${context.office.shapeId}`
					: context.image
						? ` ${formatImageRegion(context.image)}`
						: context.startLine !== undefined && context.endLine !== undefined
							? ` lines ${context.startLine}-${context.endLine}`
							: "";
	const source = context.image
		? `Comment on this region of \`${displayPath}\`${location}:`
		: context.quote
			? `Comment on this fragment of \`${displayPath}\`${location}:\n> ${context.quote.split("\n").join("\n> ")}`
			: isVirtualImage
				? `Attached image reference: \`${displayPath}\``
				: `Workspace file reference: \`${displayPath}\``;
	const comment = context.comment?.trim();
	return comment ? `${source}\n\n${comment}` : source;
}

function quotablePrompt(context: QuotableContext): string {
	return context.kind === "chat-quote" ? chatQuotePrompt(context) : fileQuotePrompt(context);
}

function annotationPromptForSend(context: BrowserAnnotationContext): string {
	if (!context.prompt.split("\n").some(line => line.startsWith("Comment: "))) return context.prompt;
	return withDisplayContextComment(context, context.comment?.trim() ?? "").prompt;
}

export function composeDisplayContextPrompt(contexts: readonly DisplayContext[], draft: string): string {
	const quotes = contexts.filter(
		(context): context is QuotableContext => context.kind === "chat-quote" || context.kind === "file-quote",
	);
	const annotations = contexts.filter(
		(context): context is BrowserAnnotationContext => context.kind === "browser-annotation",
	);
	return [...quotes.map(quotablePrompt), draft.trim(), ...annotations.map(annotationPromptForSend)]
		.filter(part => part.length > 0)
		.join("\n\n")
		.trim();
}

export function withDisplayContextComment<T extends DisplayContext>(context: T, comment: string): T {
	const next = comment;
	if (context.kind !== "browser-annotation") return { ...context, comment: next };
	const lines = context.prompt.split("\n");
	const commentIndex = lines.findIndex(line => line.startsWith("Comment: "));
	if (commentIndex >= 0) lines.splice(commentIndex, 1);
	if (next) {
		const screenshotIndex = lines.findIndex(line => line.startsWith("Screenshot: "));
		lines.splice(screenshotIndex >= 0 ? screenshotIndex + 1 : Math.min(2, lines.length), 0, `Comment: ${next}`);
	}
	return { ...context, comment: next, prompt: lines.join("\n") };
}

export function browserAnnotationTargetCount(context: BrowserAnnotationContext): number {
	return context.prompt.match(/^(?:Element|Region|Drawing) \d+:/gm)?.length ?? 0;
}

export function displayContextQuote(context: DisplayContext): string {
	if (context.kind === "attachment-ref") return context.name;
	if (context.kind === "bot-message") return context.fromName;
	if (context.kind === "im-channel") return context.channel;
	if (context.kind === "client-surface") return context.surface;
	return context.kind === "browser-annotation" ? context.prompt : context.quote;
}

/** Merge a `client-surface` provenance entry into an existing displayContext
 *  without duplicating or overriding explicit `im-channel` / `client-surface` provenance. */
export function withClientSurfaceContext(
	existing: MessageDisplayContext | undefined,
	surfaceContext: Extract<DisplayContext, { kind: "client-surface" }>,
): MessageDisplayContext {
	const entries = normalizeDisplayContexts(existing);
	if (entries.some(entry => entry.kind === "client-surface" || entry.kind === "im-channel")) {
		return existing!;
	}
	return entries.length > 0 ? [...entries, surfaceContext] : surfaceContext;
}

/** Compact, locale-neutral source coordinates for quote cards and transcripts. */
export function officeQuoteLocation(anchor: NonNullable<FileQuoteContext["office"]>): string {
	if (anchor.kind === "word") return `P${anchor.paragraphId + 1}`;
	if (anchor.kind === "workbook") return `${anchor.sheet} · ${anchor.startCell}:${anchor.endCell}`;
	return `S${anchor.slide} · #${anchor.shapeId}`;
}

export function textWithoutDisplayContext(text: string, value: MessageDisplayContext | undefined): string {
	let remaining = text;
	for (const context of normalizeDisplayContexts(value)) {
		// An attachment reference adds no prefix: its pointer is already in the
		// body the reader typed, and the record only says how to paint it.
		// A bot-message record is the same shape: the `[Sender]` header line
		// stays in the body exactly as the model read it; the record only
		// says where the received marker capsule hangs.
		if (
			context.kind === "attachment-ref" ||
			context.kind === "bot-message" ||
			context.kind === "im-channel" ||
			context.kind === "client-surface"
		)
			continue;
		if (context.kind !== "browser-annotation") {
			const prefix = quotablePrompt(context);
			if (remaining.startsWith(prefix)) remaining = remaining.slice(prefix.length).replace(/^\n{1,2}/, "");
		} else if (remaining.endsWith(context.prompt)) {
			remaining = remaining.slice(0, -context.prompt.length).replace(/\n{1,2}$/, "");
		}
	}
	// Trailing `<referenced_*>` blocks are model-only context appended when a
	// draft cites another conversation, plugin, or rule via `@history://`,
	// `@plugin://`, or `@rule://`, so the reader sees only what they wrote.
	return remaining.replace(
		/(?:\n*<(referenced_sessions|referenced_plugins|referenced_rules)>[\s\S]*?<\/\1>)+\s*$/,
		"",
	);
}
