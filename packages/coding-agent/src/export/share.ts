/**
 * Session sharing.
 *
 * The session JSON is gzipped and sealed with a fresh AES-256-GCM key
 * (`[12B IV][ciphertext+tag]`, same layout as collab frames), then pushed to
 * one of two stores, chosen by `share.store`:
 *
 *   1. The share server (default — `POST <serverUrl>` → `{"id":"…"}`), capped
 *      at 1 MB; oversized sessions are truncated (images first, then long
 *      strings, then oldest entries) until the sealed blob fits.
 *   2. A secret GitHub gist (`store: "gist"`, when an authenticated `gh`
 *      exists; falls back to the share server) holding base64 of the blob.
 *
 * Either way the link is `<serverUrl>/<id>#<base64url key>`. The viewer page
 * served there fetches the blob (gist ids are hex; server ids never are),
 * decrypts with the fragment key — which never leaves the browser — and
 * renders the same template as `/export`.
 */
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { AgentMessage, AgentState } from "@musepi/pi-agent-core";
import type { AssistantMessage, ImageContent, TextContent, VideoContent } from "@musepi/pi-ai";
import { $which, logger } from "@musepi/pi-utils";
import { DEFAULT_SHARE_URL } from "@musepi/pi-wire";
import { $ } from "bun";
import { activeTokenForHost } from "../daemon/git-accounts";
import { obfuscateToolArguments } from "../secrets/message-transform";
import type { SecretObfuscator } from "../secrets/obfuscator";
import { type SessionEntry, type SessionHeader, TITLE_CHANGE_ENTRY_TYPE } from "../session/session-entries";
import type { SessionManager } from "../session/session-manager";
import type { OutputMeta } from "../tools/output-meta";
import {
	formatGistScopeFailure,
	isGistScopeFailure,
	missingGithubScopes,
	parseGhAuthStatusScopes,
} from "../utils/github-scopes";
import { buildSessionData, type SessionData, type SubSession } from "./html";

export { DEFAULT_SHARE_URL };

/** Hard cap for blobs accepted by the share server (mirrors relay shareMaxBytes). */
export const SERVER_MAX_SEALED_BYTES = 1_000_000;
/** Gist raw fetches cap at 10 MB; keep base64 (×4/3) comfortably under it. */
const GIST_MAX_SEALED_BYTES = 5_000_000;

const IV_LENGTH = 12;
const SHARE_KEY_BYTES = 32;
/** The viewer picks the gist file by this suffix. */
const GIST_FILENAME = "session.musepishare.txt";
/** Gist ids are hex; the relay never issues pure-hex ids, so the viewer can route on shape. */
const GIST_ID_RE = /^[0-9a-f]{20,64}$/;

/** Progressively harsher per-string caps applied when the sealed blob is over budget. */
const TEXT_CAPS = [32_768, 8_192, 2_048, 512];
/** 1×1 transparent GIF; stands in for stripped data-URL images so <img> tags stay valid. */
const BLANK_IMAGE_DATA_URL = "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";
const IMAGE_OMITTED_TEXT = "[image omitted from share]";
/** Stands in for a file-mention attachment whose content was stripped from the share. */
const FILE_CONTENT_OMITTED_TEXT = "[file content omitted from share]";
/**
 * Raw attachment payload (file-mention contents + inline image bytes) above which a share is
 * rejected up front with a structured, retryable reason instead of being silently clamped. The
 * sealed blob is gzipped, but attachment bytes are usually near-incompressible, so this uncompressed
 * budget is a conservative tripwire that keeps the share server's 1 MB cap from being the only guard.
 */
export const MAX_SHARE_ATTACHMENT_BYTES = 5_000_000;

export type ShareStore = "blob" | "gist";

export interface ShareSessionOptions {
	/** Share server/viewer base URL; defaults to {@link DEFAULT_SHARE_URL}. */
	serverUrl?: string;
	/**
	 * Where to upload the sealed blob. `"blob"` (default) posts to the share
	 * server; `"gist"` pushes to a secret GitHub gist first (needs an
	 * authenticated `gh`) and falls back to the server.
	 */
	store?: ShareStore;
	/** Agent state for system prompt + tool descriptions in the snapshot. */
	state?: AgentState;
	/**
	 * Redacts the snapshot before sealing via a typed, per-field walk over the
	 * session (header title/cwd, system prompt, tool descriptions, entry summaries,
	 * labels, and message text — including tool-result output and `@file` mentions),
	 * so secrets that landed in persisted entries (tool outputs reading .env, etc.)
	 * never leave the machine. Inline image bytes are preserved (size-trimmed
	 * separately); opaque provider-replay blobs (`providerPayload`,
	 * `redactedThinking`, `compaction.preserveData`) and untyped extension payloads
	 * (`details`/`data`/`outputSchema`) are dropped rather than walked. Pass
	 * undefined to skip redaction entirely.
	 */
	obfuscator?: SecretObfuscator;
	/**
	 * When a share would exceed the attachment budget, fail up front with a
	 * structured reason (`ShareTooLargeError` with `canRetryWithStrippedAttachments`)
	 * rather than silently dropping attachment bytes. Pass `true` to skip that
	 * pre-publish check and let {@link sealToFit} strip attachments as an explicit
	 * degradation step — the result then reports how many were removed.
	 */
	stripAttachments?: boolean;
}

export interface ShareSessionResult {
	/** Viewer link: `<serverUrl>/<id>#<key>`. */
	url: string;
	method: "gist" | "server";
	/** Underlying gist URL (gist method only). */
	gistUrl?: string;
	/** True when content was trimmed to fit the upload budget. */
	truncated: boolean;
	sealedBytes: number;
	/** How many attachment payloads (file-mention contents + inline images) were stripped to fit. */
	strippedAttachments: number;
}

/** Counts of attachment payloads carried by a share snapshot, before any stripping. */
export interface AttachmentStats {
	/** Number of `fileMention.files` entries. */
	readonly fileMentions: number;
	/** Total bytes across `fileMention.files[].content`. */
	readonly fileMentionBytes: number;
	/** Number of inline image payloads (content image blocks + `file.image` + data: URL strings). */
	readonly inlineImages: number;
	/** Total bytes across inline image payloads. */
	readonly inlineImageBytes: number;
	/** `fileMentionBytes + inlineImageBytes`. */
	readonly totalBytes: number;
}

/** Details carried by a {@link ShareTooLargeError}. */
export interface ShareTooLargeDetail {
	/** Sealed blob size (or, for the pre-publish attachment check, the raw attachment payload size). */
	readonly sealedBytes: number;
	/** Budget that was exceeded. */
	readonly maxBytes: number;
	/** Attachment payloads already stripped in the failed attempt (0 for the pre-publish check). */
	readonly strippedAttachments: number;
	/** True when the rejection was attachment-specific and the caller may retry with `stripAttachments: true`. */
	readonly canRetryWithStrippedAttachments: boolean;
}

/**
 * Thrown when a share cannot be sealed under the upload budget. Replaces the old bare
 * `"Session too large to share: …"` string so callers (the TUI command) can present a readable
 * reason and, when `detail.canRetryWithStrippedAttachments` is set, offer to strip attachments and retry.
 */
export class ShareTooLargeError extends Error {
	readonly detail: ShareTooLargeDetail;
	constructor(message: string, detail: ShareTooLargeDetail) {
		super(message);
		this.name = "ShareTooLargeError";
		this.detail = detail;
	}
}

/** Build the snapshot that gets sealed and uploaded, redacted when an obfuscator is provided. */
export function buildShareSnapshot(sm: SessionManager, options?: ShareSessionOptions): SessionData {
	const data = buildSessionData(sm, options?.state);
	return options?.obfuscator?.hasSecrets() ? redactSessionDataForShare(options.obfuscator, data) : data;
}

/**
 * Tally attachment payloads in a share snapshot — `fileMention.files` contents plus inline image
 * bytes (content image blocks, `file.image`, and `data:` URL strings), across the main entries and
 * any sub-sessions. Used for the pre-publish interception so an oversized share fails with a readable,
 * attachment-specific reason instead of silently truncating.
 */
export function computeAttachmentStats(data: SessionData): AttachmentStats {
	let fileMentions = 0;
	let fileMentionBytes = 0;
	let inlineImages = 0;
	let inlineImageBytes = 0;
	const scan = (entries: SessionEntry[]): void => {
		for (const entry of entries) {
			if (entry.type !== "message") continue;
			const message = entry.message as {
				role?: string;
				content?: unknown;
				files?: Array<{ content?: string; image?: unknown }>;
			};
			if (message.role === "fileMention" && Array.isArray(message.files)) {
				for (const file of message.files) {
					fileMentions++;
					if (typeof file.content === "string") fileMentionBytes += file.content.length;
					const image = file.image;
					if (isRecord(image) && image.type === "image" && typeof image.data === "string") {
						inlineImages++;
						inlineImageBytes += image.data.length;
					}
				}
			}
			if (Array.isArray(message.content)) {
				for (const block of message.content) {
					if (isRecord(block) && block.type === "image" && typeof block.data === "string") {
						inlineImages++;
						inlineImageBytes += block.data.length;
					}
				}
			} else if (
				typeof message.content === "string" &&
				message.content.startsWith("data:") &&
				message.content.length > 0
			) {
				inlineImages++;
				inlineImageBytes += message.content.length;
			}
		}
	};
	scan(data.entries);
	if (data.subSessions) {
		for (const sub of Object.values(data.subSessions)) scan(sub.entries);
	}
	return {
		fileMentions,
		fileMentionBytes,
		inlineImages,
		inlineImageBytes,
		totalBytes: fileMentionBytes + inlineImageBytes,
	};
}

/**
 * Redact secrets from a share snapshot. A share blob leaves the machine, so
 * every text-bearing field is rewritten through the obfuscator. The walk is
 * typed end-to-end (no generic object traversal): inline image bytes are left
 * intact (size-trimmed later by {@link stripImagePayloads}) and opaque,
 * untyped payloads we cannot redact field-by-field (`compaction.preserveData`,
 * extension `details`/`data`, `mode_change.data`, structured output schemas)
 * are dropped so they cannot leak.
 */
function collectShareRegexSecretValues(o: SecretObfuscator, data: SessionData): Set<string> {
	const values = new Set<string>();
	const add = (value: string | undefined): void => {
		if (value === undefined) return;
		for (const secretValue of o.collectRegexSecretValuesForObfuscation(value)) {
			values.add(secretValue);
		}
	};
	const addJsonStrings = (value: unknown): void => {
		if (typeof value === "string") {
			add(value);
			return;
		}
		if (Array.isArray(value)) {
			for (const item of value) addJsonStrings(item);
			return;
		}
		if (!isRecord(value)) return;
		for (const item of Object.values(value)) addJsonStrings(item);
	};
	const addContent = (content: string | (TextContent | ImageContent)[]): void => {
		if (typeof content === "string") {
			add(content);
			return;
		}
		for (const block of content) {
			if (block.type === "text") add(block.text);
		}
	};
	const addOutputMeta = (meta: OutputMeta | undefined): void => {
		if (!meta) return;
		add(meta.source?.value);
		if (!meta.diagnostics) return;
		add(meta.diagnostics.summary);
		for (const message of meta.diagnostics.messages) add(message);
	};
	const addMessage = (message: AgentMessage): void => {
		switch (message.role) {
			case "user":
			case "developer":
			case "custom":
			case "hookMessage":
			case "toolResult":
				addContent(message.content as string | (TextContent | ImageContent)[]);
				return;
			case "assistant":
				add(message.errorMessage);
				for (const block of message.content) {
					if (block.type === "text") add(block.text);
					else if (block.type === "thinking") add(block.thinking);
					else if (block.type === "toolCall") {
						addJsonStrings(block.arguments);
						add(block.intent);
						add(block.rawBlock);
					}
				}
				return;
			case "bashExecution":
				add(message.command);
				add(message.output);
				addOutputMeta(message.meta);
				return;
			case "pythonExecution":
				add(message.code);
				add(message.output);
				addOutputMeta(message.meta);
				return;
			case "branchSummary":
				add(message.summary);
				return;
			case "compactionSummary":
				add(message.summary);
				add(message.shortSummary);
				if (message.blocks) addContent(message.blocks);
				return;
			case "fileMention":
				for (const file of message.files) {
					add(file.path);
					add(file.content);
				}
				return;
			default:
				return;
		}
	};
	const addEntry = (entry: SessionEntry): void => {
		switch (entry.type) {
			case "message":
				addMessage(entry.message);
				return;
			case "compaction":
				add(entry.summary);
				add(entry.shortSummary);
				return;
			case "branch_summary":
				add(entry.summary);
				return;
			case "custom_message":
				addContent(entry.content);
				return;
			case "session_init":
				add(entry.systemPrompt);
				add(entry.task);
				return;
			case "label":
				add(entry.label);
				return;
			case TITLE_CHANGE_ENTRY_TYPE:
				add(entry.title);
				add(entry.previousTitle);
				add(entry.trigger);
				return;
			default:
				return;
		}
	};
	const addHeader = (header: SessionHeader | null): void => {
		if (!header) return;
		add(header.title);
		add(header.cwd);
		for (const previousSessionFile of header.previousSessionFiles ?? []) add(previousSessionFile);
	};

	addHeader(data.header);
	add(data.systemPrompt);
	for (const tool of data.tools ?? []) add(tool.description);
	for (const entry of data.entries) addEntry(entry);
	for (const sub of Object.values(data.subSessions ?? {})) {
		addHeader(sub.header);
		for (const entry of sub.entries) addEntry(entry);
	}
	return values;
}

function redactShareHeader(
	o: SecretObfuscator,
	header: SessionHeader | null,
	sharedRegexSecretValues: ReadonlySet<string>,
): SessionHeader | null {
	if (!header) return header;
	return {
		...header,
		title: header.title === undefined ? undefined : o.obfuscate(header.title, sharedRegexSecretValues),
		cwd: o.obfuscate(header.cwd, sharedRegexSecretValues),
		previousSessionFiles: header.previousSessionFiles?.map(previousSessionFile =>
			o.obfuscate(previousSessionFile, sharedRegexSecretValues),
		),
	};
}

function redactSessionDataForShare(o: SecretObfuscator, data: SessionData): SessionData {
	const sharedRegexSecretValues = collectShareRegexSecretValues(o, data);
	return {
		...data,
		header: redactShareHeader(o, data.header, sharedRegexSecretValues),
		systemPrompt:
			data.systemPrompt === undefined ? undefined : o.obfuscate(data.systemPrompt, sharedRegexSecretValues),
		tools: data.tools?.map(tool => ({
			...tool,
			description: o.obfuscate(tool.description, sharedRegexSecretValues),
		})),
		entries: data.entries.map(entry => redactShareEntry(o, entry, sharedRegexSecretValues)),
		subSessions: data.subSessions
			? Object.fromEntries(
					Object.entries(data.subSessions).map(([key, sub]) => [
						key,
						redactShareSubSession(o, sub, sharedRegexSecretValues),
					]),
				)
			: data.subSessions,
	};
}

function redactShareSubSession(
	o: SecretObfuscator,
	sub: SubSession,
	sharedRegexSecretValues: ReadonlySet<string>,
): SubSession {
	return {
		...sub,
		header: redactShareHeader(o, sub.header, sharedRegexSecretValues),
		entries: sub.entries.map(entry => redactShareEntry(o, entry, sharedRegexSecretValues)),
	};
}

function redactShareEntry(
	o: SecretObfuscator,
	entry: SessionEntry,
	sharedRegexSecretValues: ReadonlySet<string>,
): SessionEntry {
	switch (entry.type) {
		case "message":
			return { ...entry, message: redactShareMessage(o, entry.message, sharedRegexSecretValues) };
		case "compaction":
			return {
				...entry,
				summary: o.obfuscate(entry.summary, sharedRegexSecretValues),
				shortSummary:
					entry.shortSummary === undefined ? undefined : o.obfuscate(entry.shortSummary, sharedRegexSecretValues),
				details: undefined,
				preserveData: undefined,
			};
		case "branch_summary":
			return { ...entry, summary: o.obfuscate(entry.summary, sharedRegexSecretValues), details: undefined };
		case "custom_message":
			return {
				...entry,
				// Custom messages keep the text/image contract; the shared redactor
				// accepts the wider tool-result union.
				content: redactShareContent(o, entry.content, sharedRegexSecretValues) as
					| string
					| (TextContent | ImageContent)[],
				details: undefined,
			};
		case "custom":
			return { ...entry, data: undefined };
		case "mode_change":
			return { ...entry, data: undefined };
		case "session_init":
			return {
				...entry,
				systemPrompt: o.obfuscate(entry.systemPrompt, sharedRegexSecretValues),
				task: o.obfuscate(entry.task, sharedRegexSecretValues),
				outputSchema: undefined,
			};
		case "label":
			return {
				...entry,
				label: entry.label === undefined ? undefined : o.obfuscate(entry.label, sharedRegexSecretValues),
			};
		case TITLE_CHANGE_ENTRY_TYPE:
			return {
				...entry,
				title: o.obfuscate(entry.title, sharedRegexSecretValues),
				previousTitle:
					entry.previousTitle === undefined
						? undefined
						: o.obfuscate(entry.previousTitle, sharedRegexSecretValues),
				trigger: entry.trigger === undefined ? undefined : o.obfuscate(entry.trigger, sharedRegexSecretValues),
			};
		default:
			return entry;
	}
}

function redactShareContent(
	o: SecretObfuscator,
	content: string | (TextContent | ImageContent | VideoContent)[],
	sharedRegexSecretValues: ReadonlySet<string>,
): string | (TextContent | ImageContent | VideoContent)[] {
	if (typeof content === "string") return o.obfuscate(content, sharedRegexSecretValues);
	return content.map(block =>
		block.type === "text" ? { ...block, text: o.obfuscate(block.text, sharedRegexSecretValues) } : block,
	);
}

/** Redact freeform strings in tool output metadata (source path/URL, diagnostics); numeric truncation info is preserved. */
function redactShareOutputMeta(
	o: SecretObfuscator,
	meta: OutputMeta | undefined,
	sharedRegexSecretValues: ReadonlySet<string>,
): OutputMeta | undefined {
	if (!meta) return meta;
	return {
		...meta,
		source: meta.source
			? { ...meta.source, value: o.obfuscate(meta.source.value, sharedRegexSecretValues) }
			: meta.source,
		diagnostics: meta.diagnostics
			? {
					summary: o.obfuscate(meta.diagnostics.summary, sharedRegexSecretValues),
					messages: meta.diagnostics.messages.map(message => o.obfuscate(message, sharedRegexSecretValues)),
				}
			: meta.diagnostics,
	};
}

function redactShareMessage(
	o: SecretObfuscator,
	message: AgentMessage,
	sharedRegexSecretValues: ReadonlySet<string>,
): AgentMessage {
	switch (message.role) {
		case "user":
		case "developer":
			return {
				...message,
				providerPayload: undefined,
				content: redactShareContent(o, message.content, sharedRegexSecretValues),
			} as AgentMessage;
		case "custom":
		case "hookMessage":
			return {
				...message,
				details: undefined,
				content: redactShareContent(o, message.content, sharedRegexSecretValues),
			} as AgentMessage;
		case "toolResult":
			return {
				...message,
				details: undefined,
				content: redactShareContent(o, message.content, sharedRegexSecretValues) as (
					| TextContent
					| ImageContent
					| VideoContent
				)[],
			};
		case "assistant":
			// Drop opaque provider-replay state (encrypted reasoning / native history) the viewer
			// never reads and we cannot redact field-by-field: `providerPayload`, any
			// `redactedThinking` blocks, and native Anthropic server-tool blocks
			// (`server_tool_use` input / `web_search_tool_result` encrypted_content).
			return {
				...message,
				providerPayload: undefined,
				errorMessage:
					message.errorMessage === undefined
						? undefined
						: o.obfuscate(message.errorMessage, sharedRegexSecretValues),
				content: message.content.flatMap((block): AssistantMessage["content"] => {
					if (block.type === "redactedThinking" || block.type === "anthropicServerTool") return [];
					if (block.type === "text") return [{ ...block, text: o.obfuscate(block.text, sharedRegexSecretValues) }];
					if (block.type === "thinking") {
						return [{ ...block, thinking: o.obfuscate(block.thinking, sharedRegexSecretValues) }];
					}
					if (block.type === "toolCall") {
						return [
							{
								...block,
								arguments: obfuscateToolArguments(o, block.arguments, sharedRegexSecretValues),
								intent:
									block.intent === undefined ? undefined : o.obfuscate(block.intent, sharedRegexSecretValues),
								rawBlock:
									block.rawBlock === undefined
										? undefined
										: o.obfuscate(block.rawBlock, sharedRegexSecretValues),
							},
						];
					}
					return [block];
				}),
			};
		case "bashExecution":
			return {
				...message,
				command: o.obfuscate(message.command, sharedRegexSecretValues),
				output: o.obfuscate(message.output, sharedRegexSecretValues),
				meta: redactShareOutputMeta(o, message.meta, sharedRegexSecretValues),
			};
		case "pythonExecution":
			return {
				...message,
				code: o.obfuscate(message.code, sharedRegexSecretValues),
				output: o.obfuscate(message.output, sharedRegexSecretValues),
				meta: redactShareOutputMeta(o, message.meta, sharedRegexSecretValues),
			};
		case "branchSummary":
			return { ...message, summary: o.obfuscate(message.summary, sharedRegexSecretValues) };
		case "compactionSummary":
			return {
				...message,
				providerPayload: undefined,
				summary: o.obfuscate(message.summary, sharedRegexSecretValues),
				shortSummary:
					message.shortSummary === undefined
						? undefined
						: o.obfuscate(message.shortSummary, sharedRegexSecretValues),
				blocks:
					message.blocks === undefined
						? undefined
						: (redactShareContent(o, message.blocks, sharedRegexSecretValues) as (TextContent | ImageContent)[]),
			};
		case "fileMention":
			return {
				...message,
				files: message.files.map(file => ({
					...file,
					path: o.obfuscate(file.path, sharedRegexSecretValues),
					content: o.obfuscate(file.content, sharedRegexSecretValues),
				})),
			};
		default:
			return message;
	}
}

/** Share the session; uploads to the share server unless `options.store` is `"gist"`. */
export async function shareSession(sm: SessionManager, options?: ShareSessionOptions): Promise<ShareSessionResult> {
	const data = buildShareSnapshot(sm, options);

	// Pre-publish attachment interception: an oversized share must fail loudly with a structured,
	// retryable reason — never silently truncate attachment bytes. The caller (TUI command) catches
	// `ShareTooLargeError` and may retry with `stripAttachments: true`, which routes the stripping
	// into the explicit `sealToFit` degradation step below and reports how many were removed.
	if (!options?.stripAttachments) {
		const stats = computeAttachmentStats(data);
		if (stats.totalBytes > MAX_SHARE_ATTACHMENT_BYTES) {
			const total = stats.fileMentions + stats.inlineImages;
			throw new ShareTooLargeError(
				`Session attachments too large to share: ${stats.totalBytes} bytes across ${total} attachment(s) ` +
					`exceeds the ${MAX_SHARE_ATTACHMENT_BYTES}-byte limit. Strip attachments and retry to share the rest of the conversation.`,
				{
					sealedBytes: stats.totalBytes,
					maxBytes: MAX_SHARE_ATTACHMENT_BYTES,
					strippedAttachments: 0,
					canRetryWithStrippedAttachments: true,
				},
			);
		}
	}

	const keyBytes = new Uint8Array(SHARE_KEY_BYTES);
	crypto.getRandomValues(keyBytes);
	const key = await crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["encrypt"]);
	const keyText = Buffer.from(keyBytes).toString("base64url");
	const base = normalizeShareServerUrl(options?.serverUrl);
	// No server configured and no gist to fall back on: say so instead of
	// composing a URL against an empty base and failing at the request.
	if (!base && options?.store !== "gist") {
		throw new Error(
			"No share server configured: set share.serverUrl, pass a server URL, or use the gist store (share.store)",
		);
	}

	if (options?.store === "gist") {
		const forGist = await sealToFit(key, data, GIST_MAX_SEALED_BYTES);
		const outcome = await tryCreateGist(forGist.sealed);
		if ("gist" in outcome) {
			return {
				url: `${base}/${outcome.gist.id}#${keyText}`,
				method: "gist",
				gistUrl: outcome.gist.url,
				truncated: forGist.truncated,
				sealedBytes: forGist.sealed.byteLength,
				strippedAttachments: forGist.strippedAttachments,
			};
		}
		const failure = outcome.error;
		logger.warn("share: gist creation failed; falling back to share server", { reason: failure });
		if (!base) throw new Error(failure);
		// gh unusable or gist creation failed — fall back to the share server.
		return shareViaServer(key, data, base, keyText, forGist);
	}

	return shareViaServer(key, data, base, keyText);
}

/** Strip trailing slashes so `<base>/<id>` composes cleanly. */
export function normalizeShareServerUrl(serverUrl?: string): string {
	return (serverUrl ?? DEFAULT_SHARE_URL).trim().replace(/\/+$/, "");
}

interface SealedSession {
	sealed: Uint8Array<ArrayBuffer>;
	truncated: boolean;
	strippedAttachments: number;
}

/** Seal `data`, trimming content until the sealed blob fits `maxBytes`. Exported for tests. */
export async function sealToFit(key: CryptoKey, data: SessionData, maxBytes: number): Promise<SealedSession> {
	let sealed = await sealSessionData(key, data);
	if (sealed.byteLength <= maxBytes) return { sealed, truncated: false, strippedAttachments: 0 };

	// Work on a deep copy; the caller may re-fit the original at another budget.
	const working = structuredClone(data);
	// Explicit degradation step: strip attachments (file-mention contents + inline images) and report
	// how many were removed. Runs AFTER redaction (buildShareSnapshot already ran above), so the
	// obfuscation pre-scan still sees the full attachment bytes before they are replaced.
	const strippedAttachments = stripShareAttachments(working);
	sealed = await sealSessionData(key, working);
	if (sealed.byteLength <= maxBytes) return { sealed, truncated: true, strippedAttachments };

	for (const cap of TEXT_CAPS) {
		capLongStrings(working, cap);
		sealed = await sealSessionData(key, working);
		if (sealed.byteLength <= maxBytes) return { sealed, truncated: true, strippedAttachments };
	}

	// Last resort: drop oldest entries (orphaned children render as roots).
	while (working.entries.length > 4) {
		working.entries = working.entries.slice(Math.ceil(working.entries.length / 2));
		sealed = await sealSessionData(key, working);
		if (sealed.byteLength <= maxBytes) return { sealed, truncated: true, strippedAttachments };
	}

	throw new ShareTooLargeError(
		`Session too large to share: ${sealed.byteLength} bytes sealed exceeds the ${maxBytes}-byte limit ` +
			`even after stripping ${strippedAttachments} attachment(s).`,
		{
			sealedBytes: sealed.byteLength,
			maxBytes,
			strippedAttachments,
			canRetryWithStrippedAttachments: false,
		},
	);
}

/** `[12B IV][AES-256-GCM(gzip(JSON))]` — decrypted and gunzipped by share-loader.js. */
async function sealSessionData(key: CryptoKey, data: SessionData): Promise<Uint8Array<ArrayBuffer>> {
	const compressed = Bun.gzipSync(new TextEncoder().encode(JSON.stringify(data)));
	const iv = new Uint8Array(IV_LENGTH);
	crypto.getRandomValues(iv);
	const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, compressed));
	const out = new Uint8Array(IV_LENGTH + ciphertext.byteLength);
	out.set(iv, 0);
	out.set(ciphertext, IV_LENGTH);
	return out;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

/** Replace inline image payloads (image blocks + data: URLs) with tiny placeholders, in place; returns how many were removed. */
function stripImagePayloads(value: unknown): number {
	let count = 0;
	if (Array.isArray(value)) {
		for (let i = 0; i < value.length; i++) {
			const item: unknown = value[i];
			if (isRecord(item) && item.type === "image" && typeof item.data === "string" && item.data.length > 1024) {
				value[i] = { type: "text", text: IMAGE_OMITTED_TEXT };
				count++;
				continue;
			}
			count += stripImagePayloads(item);
		}
		return count;
	}
	if (!isRecord(value)) return count;
	for (const k in value) {
		const v = value[k];
		if (typeof v === "string") {
			if (v.length > 1024 && v.startsWith("data:")) {
				value[k] = BLANK_IMAGE_DATA_URL;
				count++;
			}
			continue;
		}
		count += stripImagePayloads(v);
	}
	return count;
}

/** Clear `fileMention.files[].content` (and large `file.image` payloads), in place; returns how many were removed. */
function stripFileMentionAttachments(data: SessionData): number {
	let count = 0;
	const stripEntries = (entries: SessionEntry[]): void => {
		for (const entry of entries) {
			if (entry.type !== "message") continue;
			const message = entry.message as { role?: string; files?: Array<{ content?: string; image?: unknown }> };
			if (message.role !== "fileMention" || !Array.isArray(message.files)) continue;
			for (const file of message.files) {
				if (typeof file.content === "string" && file.content.length > 0) {
					file.content = FILE_CONTENT_OMITTED_TEXT;
					count++;
				}
				if (
					isRecord(file.image) &&
					file.image.type === "image" &&
					typeof file.image.data === "string" &&
					file.image.data.length > 1024
				) {
					file.image = { type: "text", text: IMAGE_OMITTED_TEXT };
					count++;
				}
			}
		}
	};
	stripEntries(data.entries);
	if (data.subSessions) {
		for (const sub of Object.values(data.subSessions)) stripEntries(sub.entries);
	}
	return count;
}

/** Strip all attachment payloads (inline images + file-mention contents) in place; returns the total removed. */
function stripShareAttachments(data: SessionData): number {
	return stripImagePayloads(data) + stripFileMentionAttachments(data);
}

/** Truncate every string longer than `cap`, in place. */
function capLongStrings(value: unknown, cap: number): void {
	if (Array.isArray(value)) {
		for (let i = 0; i < value.length; i++) {
			const item: unknown = value[i];
			if (typeof item === "string" && item.length > cap) value[i] = `${item.slice(0, cap)}\n…[truncated for share]`;
			else capLongStrings(item, cap);
		}
		return;
	}
	if (!isRecord(value)) return;
	for (const k in value) {
		const v = value[k];
		if (typeof v === "string") {
			if (v.length > cap) value[k] = `${v.slice(0, cap)}\n…[truncated for share]`;
			continue;
		}
		capLongStrings(v, cap);
	}
}

type GistOutcome = { gist: { id: string; url: string } } | { error: string };

/** Create a secret gist holding base64 of the sealed blob. Uses the daemon's
 *  connected github.com account when present (so the explicit gist scope and
 *  re-auth path apply), otherwise the gh CLI login. */
async function tryCreateGist(sealed: Uint8Array): Promise<GistOutcome> {
	if (!$which("gh")) {
		return {
			error: "GitHub CLI (gh) is not installed. Install gh and sign in with the gist scope, or configure a share server.",
		};
	}
	let daemonAccount: ReturnType<typeof activeTokenForHost> = null;
	try {
		daemonAccount = activeTokenForHost("github.com");
	} catch {
		daemonAccount = null;
	}
	const useDaemonToken = Boolean(daemonAccount?.token && !daemonAccount.invalidReason);
	const env = useDaemonToken ? { ...process.env, GH_TOKEN: daemonAccount!.token } : undefined;
	const run = (command: ReturnType<typeof $>) => (env ? command.env(env) : command);
	const auth = await run($`gh auth status`.quiet().nothrow());
	const authText = `${auth.stderr.toString("utf-8")}\n${auth.stdout.toString("utf-8")}`;
	if (auth.exitCode !== 0) {
		logger.debug("share: gh present but not authenticated; falling back to share server");
		if (useDaemonToken) {
			return {
				error: 'The stored GitHub account was rejected by gh auth status. Reconnect GitHub in Settings → Git (secret gist sharing needs the "gist" scope) or run `gh auth refresh -s gist` for a GitHub CLI login.',
			};
		}
		return {
			error: 'GitHub CLI (gh) is not authenticated. Run `gh auth login` and authorize the "gist" scope, or reconnect GitHub in Settings → Git, then share again.',
		};
	}
	const scopes = parseGhAuthStatusScopes(authText) ?? daemonAccount?.scopes;
	if (scopes && missingGithubScopes(scopes, ["gist"])?.length) {
		return { error: formatGistScopeFailure({ granted: scopes }) };
	}

	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-share-"));
	try {
		const file = path.join(dir, GIST_FILENAME);
		await Bun.write(file, Buffer.from(sealed).toString("base64"));
		const result = await run($`gh gist create --public=false ${file}`.quiet().nothrow());
		if (result.exitCode !== 0) {
			const raw = `${result.stderr.toString("utf-8")}\n${result.stdout.toString("utf-8")}`.trim();
			if (isGistScopeFailure(raw, scopes)) {
				return { error: formatGistScopeFailure({ stderr: raw, granted: scopes }) };
			}
			return {
				error: `Creating a secret GitHub gist failed: ${raw.slice(0, 300) || "gh gist create failed"}. ${formatGistScopeFailure({})}`,
			};
		}
		const url = result.text().trim().split("\n").pop()?.trim() ?? "";
		const id = url.split("/").pop() ?? "";
		if (!GIST_ID_RE.test(id)) {
			return { error: `gh gist create returned an unexpected gist URL (${url.slice(0, 160) || "empty"}).` };
		}
		return { gist: { id, url } };
	} finally {
		await fs.rm(dir, { recursive: true, force: true });
	}
}

/** Seal to the server cap (reusing `preFit` when it already fits) and upload. */
async function shareViaServer(
	key: CryptoKey,
	data: SessionData,
	base: string,
	keyText: string,
	preFit?: SealedSession,
): Promise<ShareSessionResult> {
	const forServer =
		preFit && preFit.sealed.byteLength <= SERVER_MAX_SEALED_BYTES
			? preFit
			: await sealToFit(key, data, SERVER_MAX_SEALED_BYTES);
	const id = await uploadToServer(forServer.sealed, base);
	return {
		url: `${base}/${id}#${keyText}`,
		method: "server",
		truncated: forServer.truncated,
		sealedBytes: forServer.sealed.byteLength,
		strippedAttachments: forServer.strippedAttachments,
	};
}

/** POST the sealed blob to the share server; returns the assigned id. */
async function uploadToServer(sealed: Uint8Array, base: string): Promise<string> {
	let res: Response;
	try {
		res = await fetch(base, {
			method: "POST",
			headers: { "Content-Type": "application/octet-stream" },
			body: sealed,
		});
	} catch (err) {
		throw new Error(`Share upload to ${base} failed: ${err instanceof Error ? err.message : String(err)}`);
	}
	if (!res.ok) {
		const detail = (await res.text().catch(() => "")).trim().slice(0, 200);
		throw new Error(`Share upload to ${base} failed: HTTP ${res.status}${detail ? ` (${detail})` : ""}`);
	}
	const body = (await res.json().catch(() => null)) as { id?: unknown } | null;
	const id = body && typeof body.id === "string" ? body.id : "";
	if (!/^[A-Za-z0-9_-]{10,64}$/.test(id)) {
		throw new Error(`Share upload to ${base} failed: server returned no usable id`);
	}
	return id;
}
