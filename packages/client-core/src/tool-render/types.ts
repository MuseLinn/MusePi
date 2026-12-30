/**
 * Tool renderer contract.
 *
 * Every tool gets a renderer with two React components:
 * - `Summary` — one-line inline header content (dense, truncated by the chrome).
 * - `Body` — expanded detail view (args, outputs, diffs, images).
 *
 * Renderers are host-agnostic: they run inside the peer-client React app and
 * inside the `<omp-tool-view>` web component bundled into HTML session exports.
 * They must never import host-specific modules (wire types, coding-agent
 * runtime, node builtins) and must tolerate partial/malformed `args` and
 * `details` — these arrive as plain JSON over the wire.
 */
import type { AttachmentGetResult, AttachmentStatResult } from "@musepi/pi-wire";
import type { ComponentType } from "react";

export interface ToolResultText {
	type: "text";
	text: string;
}

export interface ToolResultImage {
	type: "image";
	/** Base64-encoded image data. */
	data: string;
	/** e.g. "image/png". */
	mimeType: string;
}

/** A video result: usually a URL (generated clips), base64 only for tiny ones. */
export interface ToolResultVideo {
	type: "video";
	/** e.g. "video/mp4". */
	mimeType: string;
	data?: string;
	url?: string;
}

export type ToolResultBlock = ToolResultText | ToolResultImage | ToolResultVideo | { type: string };

export interface ToolResultLike {
	content: readonly ToolResultBlock[];
	details?: unknown;
	isError?: boolean;
}

/**
 * Capabilities the embedding host exposes to renderers. Functions are live
 * objects (passed via property assignment or the payload store) — they cannot
 * ride the JSON `payload` attribute.
 */
export interface ToolRenderHost {
	/** True when the host can show a transcript for this agent id. */
	hasAgent?(id: string): boolean;
	/** Open the sub-session/transcript view for an agent id. */
	openAgent?(id: string): void;
	/** This conversation's own bot id, when the host knows it (bot lane).
	 *  The message_bot marker needs the sender end of the pair to open the
	 *  two bots' private chat; absent, the marker renders static. */
	selfBotId?: string;
	/** Face facts for a bot id (avatar preset seed + tint), for markers that
	 *  draw a bot beside its name. Absent = name-only rendering. */
	botFaceInfo?(id: string): { name?: string; avatar?: string; color?: string } | undefined;
	/** Find or create the two bots' private chat and open it, resolving to
	 *  the session id once it is on screen. Hosts without a bot lane omit
	 *  it and the marker stays inert text. */
	openBotDm?(fromBotId: string, toBotId: string): Promise<string | undefined>;
	/** Move a running foreground subagent to the background without
	 *  restarting it; its result arrives later through the host's background
	 *  task channel. Hosts without the capability omit it and the task card
	 *  hides the "to background" action. */
	detachAgent?(id: string): void;
	/** Submit a message to the conversation as if the user typed it
	 *  (kimi sendPrompt parity — inline widgets hand results back to the
	 *  agent). Absent in board-only hosts. */
	sendPrompt?(text: string): void;
	/** Rasterize a card element to an image file ("下载为图片" — the widget
	 *  card's menu). Hosts that own a rasterizer (the desktop renderer, which
	 *  already ships a rasterizer) provide it; plain-browser and HTML-export
	 *  hosts omit it and the card hides that action. */
	saveImage?(element: HTMLElement, filename: string): void | Promise<void>;
	/** Rasterize a card element straight onto the clipboard as a PNG
	 *  ("复制为图片" — the widget card's menu). Same rasterizer contract as
	 *  saveImage; hosts without it hide the item. */
	copyImage?(element: HTMLElement): void | Promise<void>;
	/** Rasterize a card element to a PNG blob (the annotation tool's capture
	 *  step — the overlay draws on top and the compositor merges the two).
	 *  Hosts that own a rasterizer provide it; hosts without one hide the
	 *  card's annotate action. Same element contract as saveImage. */
	rasterizeCard?(element: HTMLElement): Promise<Blob | null>;
	/** Open the host's settings UI at a section (e.g. "providers"). Hosts
	 *  without a settings surface omit it and contextual "fix this in
	 *  settings" actions hide themselves. */
	openSettings?(section?: string): void;
	/** Open a session artifact in a read-only host preview. */
	openArtifact?(id: string): void;
	/** Open a local file with the OS default application (desktop host). */
	openFile?(path: string): Promise<{ ok: boolean; error?: string }>;
	/** Open the file's containing folder in the OS file manager (desktop host). */
	revealFile?(path: string): Promise<{ ok: boolean; error?: string }>;
	/**
	 * Put a project plan in front of the user (the `knowledge` tool's `show`).
	 *
	 * `show` is not "return the text to the model" — it is "open this plan where
	 * the user can read it". A host without a plans surface omits the
	 * capability, and the renderer then reports that the plan could not be
	 * shown instead of pretending it was. The desktop panel implements it by
	 * opening the project-knowledge surface on that plan.
	 */
	showPlan?(request: { directory: string; id: string; title: string }): void;
	/**
	 * Stored attachment blobs (`[Attachment] blob://<hash>` in a user message).
	 * The members mirror the daemon's `attachment.stat` / `attachment.get`
	 * pair, so a host wires them without a second protocol: `stat` answers
	 * existence and full size, `read` returns one base64 page (the daemon caps
	 * each page at 8 MiB) and `save` opens the host's save/open flow for blobs
	 * the text preview cannot decode.
	 *
	 * Hosts without it (peers, HTML exports) omit the capability entirely;
	 * attachment cards still render, with no size and no preview action.
	 */
	/** Answer a `widget` page that is holding the turn (`awaitAnswer`).
	 *  Absent in hosts with no daemon RPC surface (exports, board previews). */
	answerWidget?(toolCallId: string, text: string, data?: unknown): Promise<void>;
	/**
	 * Fetch the full un-trimmed entry for a payload-omitted row (the daemon
	 * ships heavy text/image blocks as empty shells with an `omitted`
	 * marker; see entryHasOmittedPayload). The transcript calls this once
	 * when such a row first mounts in the window; the host dedupes and
	 * folds the restored entry back into its store. Absent in hosts without
	 * a daemon RPC surface — omitted rows simply render empty there.
	 */
	restoreEntryPayload?(entryId: string): void;
	attachment?: {
		stat?(hash: string): Promise<AttachmentStatResult>;
		read?(hash: string, offset?: number, limit?: number): Promise<AttachmentGetResult | { error: string }>;
		save?(hash: string, name: string): void;
	};
}

/**
 * aicss-style rendering kind derived from the tool name/intent by the
 * transcript's ToolCard. Dedicated renderers may branch on it; the generic
 * fallback uses it to pick a treatment instead of the raw JSON dump. Absent
 * for plain unknown tools (tolerant fallback) and HTML-export hosts.
 */
export type ToolKind = "diff" | "search" | "image";

export interface ToolRenderProps {
	/** Wire tool calls carry the id the daemon needs to settle a held turn
	 *  (`widget.answer`); exports, previews and old test harnesses omit it. */
	toolCallId?: string;
	/** Wire tool name (may be an alias of the registry key, e.g. `grep` → search). */
	name: string;
	/** Parsed tool-call arguments with the internal `i` intent already stripped. */
	args: Record<string, unknown>;
	result?: ToolResultLike;
	/** Tool is still executing (live collab view). */
	running?: boolean;
	/** Host capabilities (sub-session drill-down, …). */
	host?: ToolRenderHost;
	/** Transcript-derived rendering kind (see {@link ToolKind}). */
	kind?: ToolKind;
	/** Model-provided intent (`i` field) — already stripped from `args`. */
	intent?: string;
}

export interface ToolRenderer {
	/** Human-readable tool name in the shared card chrome. Defaults to the wire name. */
	label?: string;
	/**
	 * i18n key for the tool name ("tools.toolBash" …), resolved when the card
	 * renders. Built-in registrations get one per wire name; an explicit
	 * `label` still wins (extension override). Unknown tools have neither and
	 * keep their raw wire name.
	 */
	labelKey?: string;
	/** Optional tool glyph beside the label; the shared chrome owns status and layout. */
	Icon?: ComponentType;
	/** Inline single-line header summary. Must not render block elements. */
	Summary: ComponentType<ToolRenderProps>;
	/** Optional trailing hover/focus actions rendered as a sibling of `.tv-head` (never nested inside `<button>`). */
	HeadActions?: ComponentType<ToolRenderProps>;
	/** Expanded body. Omit when the summary already says everything. */
	Body?: ComponentType<ToolRenderProps>;
	/**
	 * Optional full-card chrome (e.g. the task swarm card). When present the
	 * generic tool-call card (`tv-head` with tool name + summary + intent
	 * line) is bypassed and this renderer owns the entire card — including
	 * its own open/collapse state. Summary/Body remain available for
	 * hosts that render the two-part contract directly.
	 */
	Card?: ComponentType<ToolRenderProps>;
	/**
	 * Marks a `Card` renderer as always-standalone: the full card replaces the
	 * generic fold chrome regardless of the host's `taskCardStyle`. Used by
	 * deliverables such as the library app card, which have no folded form.
	 */
	static?: boolean;
	/**
	 * Optional ADDITIVE card rendered BESIDE the native tool-call card
	 * (the swarm style extension): the tool's own Summary/Body chrome stays,
	 * and this component renders alongside it (e.g. the kimiwork-style
	 * member grid). Gated by the host's taskCardStyle setting.
	 */
	SwarmCard?: ComponentType<ToolRenderProps>;
}
