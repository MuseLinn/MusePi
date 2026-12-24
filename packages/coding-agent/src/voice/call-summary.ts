/**
 * Spoken-reply condensation and post-call summary generation for live voice calls.
 *
 * Reuses a bounded SHA-256 cache and strict timeouts so spoken feedback never
 * blocks the user and hanging up never fails even when no model is reachable.
 */
import { createHash } from "node:crypto";
import type { VoiceCallTranscriptLine } from "@musepi/pi-wire";

const VERBATIM_MAX_BYTES = 600;
const SPOKEN_SUMMARY_TIMEOUT_MS = 5_000;
const CALL_SUMMARY_TIMEOUT_MS = 8_000;
const SUMMARY_CACHE_MAX = 200;
const MAX_SPOKEN_CHARS = 480;
const MAX_FALLBACK_BULLETS = 3;

const CODE_FENCE_RE = /```[\s\S]*?```/g;
const TABLE_LINE_RE = /^\s*\|.+\|\s*$/m;
const INLINE_CODE_RE = /`{1,2}([^`]+)`{1,2}/g;
const IMAGE_RE = /!\[([^\]]*)\]\([^)]*\)/g;
const LINK_RE = /\[([^\]]+)\]\([^)]*\)/g;
const URL_RE = /\bhttps?:\/\/[^\s<>()"'\]]+/g;
const HEADING_OR_BULLET_RE = /^\s*(?:#{1,6}\s+|[-*+]\s+|\d+\.\s+|>\s*)/gm;
const EMPHASIS_RE = /\*\*|__|~~|\*(?=\S)|(?<=\S)\*/g;
const HTML_TAG_RE = /<\/?[a-zA-Z][^<>]*>/g;

export type VoiceTextSummarizer = (
	systemPrompt: string,
	userPrompt: string,
	signal: AbortSignal,
) => Promise<string | null>;

export interface SpokenReplyResult {
	spokenText: string;
	summarized: boolean;
}

export interface CallSummaryDraft {
	title: string;
	bullets: string[];
}

const SPOKEN_SYSTEM_PROMPT =
	"You summarize an assistant reply so a voice reads it aloud. " +
	"Give the key facts and any important limits in one or two short sentences in the same language as the answer. " +
	"Use plain conversational sentences without markdown, code, links, lists, or labels. " +
	"Never add or change facts. End naturally by noting that the full details are in the chat.";

const CALL_SUMMARY_SYSTEM_PROMPT =
	"You summarize a voice call transcript between a user and an AI assistant. " +
	'Reply strictly as JSON with shape {"title":"...","bullets":["..."]} in the conversation\'s language. ' +
	"Title: concise outcome headline (<= 14 words or <= 28 CJK characters). " +
	"Bullets: 2 to 4 crisp factual points covering decisions, edits, or next steps. " +
	"Never invent facts not present in the transcript.";

/** Strip markdown syntax into clean plain prose suitable for speech or excerpts. */
export function stripMarkdownForSpeech(raw: string): string {
	return raw
		.replace(CODE_FENCE_RE, " ")
		.replace(IMAGE_RE, "$1")
		.replace(LINK_RE, "$1")
		.replace(URL_RE, "")
		.replace(INLINE_CODE_RE, "$1")
		.replace(HEADING_OR_BULLET_RE, "")
		.replace(EMPHASIS_RE, "")
		.replace(HTML_TAG_RE, " ")
		.replace(/\s+/g, " ")
		.trim();
}

function truncateClean(text: string, maxChars: number): string {
	if (text.length <= maxChars) return text;
	const slice = text.slice(0, maxChars).trimEnd();
	const stop = Math.max(
		slice.lastIndexOf("。"),
		slice.lastIndexOf(". "),
		slice.lastIndexOf("! "),
		slice.lastIndexOf("? "),
	);
	if (stop >= Math.floor(maxChars * 0.45)) return slice.slice(0, stop + 1).trim();
	return `${slice}…`;
}

function hasComplexMarkup(raw: string): boolean {
	return /```/.test(raw) || TABLE_LINE_RE.test(raw);
}

/**
 * Bounded LRU-ish cache for spoken summaries so replaying the same answer
 * skips redundant model calls.
 */
export function createSpokenReplyCache(maxEntries = SUMMARY_CACHE_MAX) {
	const cache = new Map<string, string>();
	return {
		get(key: string): string | undefined {
			return cache.get(key);
		},
		set(key: string, value: string): void {
			if (cache.has(key)) cache.delete(key);
			cache.set(key, value);
			if (cache.size > maxEntries) {
				const oldest = cache.keys().next().value;
				if (oldest !== undefined) cache.delete(oldest);
			}
		},
	};
}

const defaultSpokenCache = createSpokenReplyCache();

/**
 * Decide whether to speak an assistant reply verbatim or condense it into
 * 1–2 plain spoken sentences.
 */
export async function prepareSpokenReply(
	raw: string,
	summarize?: VoiceTextSummarizer,
	options?: { signal?: AbortSignal; cache?: ReturnType<typeof createSpokenReplyCache> },
): Promise<SpokenReplyResult> {
	const trimmed = raw.trim();
	if (!trimmed) return { spokenText: "", summarized: false };

	const plain = stripMarkdownForSpeech(trimmed);
	const byteLength = Buffer.byteLength(trimmed, "utf8");
	if (!hasComplexMarkup(trimmed) && byteLength <= VERBATIM_MAX_BYTES) {
		return { spokenText: plain || truncateClean(trimmed, MAX_SPOKEN_CHARS), summarized: false };
	}

	const cache = options?.cache ?? defaultSpokenCache;
	const cacheKey = createHash("sha256").update(trimmed).digest("hex");
	const cached = cache.get(cacheKey);
	if (cached) return { spokenText: cached, summarized: true };

	if (summarize) {
		try {
			const timeout = AbortSignal.timeout(SPOKEN_SUMMARY_TIMEOUT_MS);
			const signal = options?.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
			const result = await summarize(SPOKEN_SYSTEM_PROMPT, trimmed.slice(0, 8_000), signal);
			const cleaned = result ? stripMarkdownForSpeech(result) : "";
			if (cleaned) {
				const bounded = truncateClean(cleaned, MAX_SPOKEN_CHARS);
				cache.set(cacheKey, bounded);
				return { spokenText: bounded, summarized: true };
			}
		} catch {
			// Fall back cleanly to plain truncated text.
		}
	}

	const fallback = plain ? truncateClean(plain, MAX_SPOKEN_CHARS) : "详情已发送到对话中。";
	return { spokenText: fallback, summarized: false };
}

function parseSummaryJson(raw: string): CallSummaryDraft | null {
	const stripped = raw
		.trim()
		.replace(/^```(?:json)?\s*/i, "")
		.replace(/\s*```$/, "")
		.trim();
	const start = stripped.indexOf("{");
	const end = stripped.lastIndexOf("}");
	if (start < 0 || end <= start) return null;
	try {
		const parsed = JSON.parse(stripped.slice(start, end + 1)) as { title?: unknown; bullets?: unknown };
		const title = typeof parsed.title === "string" ? parsed.title.trim() : "";
		const bullets = Array.isArray(parsed.bullets)
			? parsed.bullets
					.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
					.map(item => item.trim())
					.slice(0, 5)
			: [];
		if (!title && bullets.length === 0) return null;
		return { title: title || bullets[0] || "", bullets };
	} catch {
		return null;
	}
}

function fallbackCallSummary(lines: readonly VoiceCallTranscriptLine[], fallbackTitle: string): CallSummaryDraft {
	const finalized = lines.filter(line => line.text.trim().length > 0);
	if (finalized.length === 0) {
		return { title: fallbackTitle, bullets: [] };
	}
	const firstUser = finalized.find(line => line.role === "user");
	const titleSource = stripMarkdownForSpeech((firstUser ?? finalized[0])?.text ?? "");
	const title = titleSource ? truncateClean(titleSource, 56) : fallbackTitle;
	const bullets: string[] = [];
	const seen = new Set<string>();
	for (const line of finalized.slice(-6)) {
		const text = truncateClean(stripMarkdownForSpeech(line.text), 110);
		if (!text || seen.has(text)) continue;
		seen.add(text);
		bullets.push(text);
		if (bullets.length >= MAX_FALLBACK_BULLETS) break;
	}
	return { title, bullets };
}

/**
 * Produce a post-call headline and bullet list. Always resolves to a usable
 * summary even when the model is unconfigured, offline, or times out.
 */
export async function buildVoiceCallSummary(
	lines: readonly VoiceCallTranscriptLine[],
	summarize?: VoiceTextSummarizer,
	fallbackTitle = "Voice call summary",
	signal?: AbortSignal,
): Promise<CallSummaryDraft> {
	const cleanLines = lines.filter(line => line.text.trim().length > 0);
	if (cleanLines.length === 0) {
		return { title: fallbackTitle, bullets: [] };
	}

	if (summarize) {
		const transcriptText = cleanLines
			.slice(-80)
			.map(line => `${line.role === "user" ? "User" : "Assistant"}: ${stripMarkdownForSpeech(line.text)}`)
			.join("\n")
			.slice(0, 12_000);
		try {
			const timeout = AbortSignal.timeout(CALL_SUMMARY_TIMEOUT_MS);
			const merged = signal ? AbortSignal.any([signal, timeout]) : timeout;
			const result = await summarize(CALL_SUMMARY_SYSTEM_PROMPT, transcriptText, merged);
			const parsed = result ? parseSummaryJson(result) : null;
			if (parsed) {
				return {
					title: parsed.title || fallbackTitle,
					bullets: parsed.bullets,
				};
			}
		} catch {
			// Fall through to deterministic excerpts.
		}
	}

	return fallbackCallSummary(cleanLines, fallbackTitle);
}
