/**
 * @musepi/library — the shared contract for MusePi's resource library.
 *
 * One normalized catalogue over everything a person or a bot makes:
 *   - workbench artifacts (`artifact.manifest.json` sidecars in a workspace),
 *   - apps promoted from those artifacts, with immutable revision snapshots
 *     (`library.app.*` RPCs),
 *   - boards (the daemon's board store),
 *   - files a bot keeps in its workspace and in its memory,
 *   - skills the bot learned.
 *
 * The types here are the single source of truth for the daemon RPCs, the
 * client hooks and the desktop surfaces. Runtime stores live beside this file
 * (`apps.ts`); this module itself is type-only and stays browser-safe.
 */

/** Left-rail categories, in display order. `all` is the unfiltered view. */
export const LIBRARY_CATEGORIES = [
	"all",
	"app",
	"board",
	"artifact",
	"doc",
	"image",
	"video",
	"audio",
	"file",
	"skill",
] as const;

export type LibraryCategory = (typeof LIBRARY_CATEGORIES)[number];
/** Categories an item can belong to (everything except the aggregate `all`). */
export type LibraryItemCategory = Exclude<LibraryCategory, "all">;

/** An app id: `la_` + 16 URL-safe characters (same family as the reference's saved apps). */
export const LIBRARY_APP_ID = /^la_[A-Za-z0-9_-]{16}$/;
export const LIBRARY_APP_NAME_MAX = 80;
/** Revisions kept per app; oldest dropped first, `rev` keeps increasing. */
export const LIBRARY_APP_VERSIONS_MAX = 20;
/** Entry text snapshot cap (same 512 KiB cap as the artifact viewer). */
export const LIBRARY_APP_DOCUMENT_MAX_BYTES = 512 * 1024;
/** Apps kept in one library before the oldest one is refused/evicted. */
export const LIBRARY_APPS_MAX = 200;

export type LibraryArtifactKind = "page" | "component" | "poster" | "deck";
export type LibraryArtifactRenderer = "html" | "markdown" | "react-component" | "deck-html";

/** Provenance of one revision snapshot: the workspace artifact it came from. */
export interface LibraryAppSource {
	cwd: string;
	dir: string;
	entry: string;
}

/** Metadata of one revision; the document text lives in its own stored file. */
export interface LibraryAppRevisionMeta {
	/** 0-based revision number; the human-facing label is `Version ${rev + 1}`. */
	rev: number;
	at: number;
	source?: LibraryAppSource;
	artifactKind: LibraryArtifactKind;
	renderer: LibraryArtifactRenderer;
	title?: string;
	description?: string;
	/** UTF-8 byte length of the snapshot document. */
	bytes: number;
}

/** Saved app, without revision document bodies. */
export interface LibraryApp {
	id: string;
	name: string;
	description?: string;
	/** The bot that made it; absent when saved from a project workspace with no bot owner. */
	ownerBotId?: string;
	createdAt: number;
	updatedAt: number;
	/** Newest revision number (0 for the first save). */
	rev: number;
	/** Chosen version; when unset the app opens the newest revision. */
	pinnedRev?: number;
	/** Oldest first, newest last. Pruned to LIBRARY_APP_VERSIONS_MAX. */
	revisions: LibraryAppRevisionMeta[];
	/** Last artifact snapshot used to create or update the app. */
	source?: LibraryAppSource;
	/** Conversation it was saved from, when known. */
	chat?: { sessionId?: string; messageId?: string };
	createdBy?: "user" | "bot";
}

/** One revision's document body as stored on disk. */
export interface LibraryAppDocument {
	rev: number;
	content: string;
	bytes: number;
	truncated?: boolean;
}

/** Who an item belongs to; used for scoping the bot panel and grouping "all bots". */
export type LibraryOwner =
	| { kind: "bot"; id: string; name?: string; color?: string }
	| { kind: "workspace"; path: string; name?: string }
	| { kind: "global" };

/** Where a workspace artifact lives and what its manifest says. */
export interface LibraryArtifactRef {
	cwd: string;
	/** `/`-separated path relative to `cwd`. */
	dir: string;
	entry: string;
	kind: LibraryArtifactKind | string;
	renderer: LibraryArtifactRenderer | string;
	exports?: string[];
	errors?: string[];
}

/** Summary of the app behind an `app` item. */
export interface LibraryAppRef {
	appId: string;
	/** Newest revision. */
	rev: number;
	pinnedRev?: number;
	/** The revision the viewer opens: `pinnedRev ?? rev`. */
	openRev: number;
	versionCount: number;
}

export interface LibraryBoardRef {
	boardId: string;
	widgetCount: number;
	builtin?: boolean;
}

export interface LibraryFileRef {
	/** Absolute workspace root, or the memory scope marker (`memory`). */
	root: string;
	/** `/`-separated relative path, or the bare memory file name. */
	rel: string;
	name: string;
	/** Absolute disk path when the file lives in a workspace. */
	path?: string;
	ext?: string;
	size?: number;
	mtimeMs?: number;
	mime?: string;
	scope: "workspace" | "memory";
}

export interface LibrarySkillRef {
	name: string;
	state: "approved" | "pending";
}

/**
 * One catalogue row. `id` is opaque and stable within a scan:
 *   `app:<appId>`, `artifact:<cwd>::<dir>`, `board:<boardId>`,
 *   `file:<root>::<rel>`, `skill:<botId>:<name>`.
 * Callers pass the exact item back to `library.read`.
 */
export interface LibraryItem {
	id: string;
	kind: "app" | "board" | "artifact" | "file" | "skill";
	category: LibraryItemCategory;
	title: string;
	description?: string;
	owner: LibraryOwner;
	createdAt?: number;
	updatedAt?: number;
	/** Workbench artifact source (present on `artifact` items and on apps that came from one). */
	artifact?: LibraryArtifactRef;
	app?: LibraryAppRef;
	board?: LibraryBoardRef;
	file?: LibraryFileRef;
	skill?: LibrarySkillRef;
	/** Manifest validation errors; invalid artifacts are listed, never silently dropped. */
	errors?: string[];
}

export type LibraryCounts = Record<LibraryCategory, number>;

export interface LibraryListResult {
	items: LibraryItem[];
	counts: LibraryCounts;
}

/** `library.list` params. `botId` restricts the catalogue to one bot's own things. */
export interface LibraryListParams {
	/** Active workspace, when the caller has one (the library page passes the host cwd). */
	cwd?: string;
	/** Restrict to one bot: its workspace files/artifacts, its memory files, its skills and its apps. */
	botId?: string;
	category?: LibraryCategory;
	query?: string;
}

export interface LibraryReadParams {
	id: string;
	/** App revision override; without it the app's pinned/newest revision is read. */
	rev?: number;
}

export interface LibraryReadAppResult {
	kind: "app";
	item: LibraryItem;
	app: LibraryApp;
	/** The revision actually read. */
	rev: number;
	content: string;
	renderer: LibraryArtifactRenderer;
	artifactKind: LibraryArtifactKind;
	title?: string;
	description?: string;
	truncated?: boolean;
}

export interface LibraryReadArtifactResult {
	kind: "artifact";
	item: LibraryItem;
	content?: string;
	renderer?: string;
	artifactKind?: string;
	truncated?: boolean;
	error?: string;
}

export interface LibraryReadFileResult {
	kind: "file";
	item: LibraryItem;
	text?: string;
	/** data: URL for small images / audio / video previews. */
	dataUrl?: string;
	mime?: string;
	tooLarge?: boolean;
	error?: string;
}

export type LibraryReadResult =
	| LibraryReadAppResult
	| LibraryReadArtifactResult
	| LibraryReadFileResult
	| { kind: "unsupported"; item: LibraryItem };

/** `library.app.save` params: promote (or re-snapshot) a workspace artifact as an app. */
export interface LibraryAppSaveParams {
	/** Workspace holding the artifact. */
	cwd: string;
	/** Artifact directory, relative to `cwd` (the manifest dir from `artifact.list`). */
	dir: string;
	name?: string;
	description?: string;
	/** Bot that made it, when known (bot panel / bot session / bot workspace). */
	botId?: string;
	sessionId?: string;
	messageId?: string;
	createdBy?: "user" | "bot";
}

export interface LibraryAppSaveResult {
	app: LibraryApp;
	/** False when an app for the same source + owner already existed and got a new revision. */
	created: boolean;
}

export interface LibraryAppUpdateParams {
	id: string;
	/** Artifact to snapshot; defaults to the app's last source. */
	cwd?: string;
	dir?: string;
	name?: string;
	description?: string;
}

export interface LibraryAppRenameParams {
	id: string;
	name?: string;
	description?: string;
}

export interface LibraryAppPinParams {
	id: string;
	/** Revision to open, or null to follow the newest. */
	rev: number | null;
}

export interface LibraryAppMutationResult {
	app: LibraryApp;
}

/**
 * Normalize an arbitrary item category into its list bucket. Helper lives here
 * so client and daemon never disagree about "is a video a doc?".
 */
export function libraryCategoryOf(kind: LibraryItem["kind"], file?: LibraryFileRef): LibraryItemCategory {
	if (kind === "file") {
		const ext = (file?.ext ?? file?.name.split(".").pop() ?? "").toLowerCase();
		if (["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif", "ico"].includes(ext)) return "image";
		if (["mp4", "mov", "webm", "mkv", "avi", "m4v"].includes(ext)) return "video";
		if (["mp3", "wav", "ogg", "flac", "m4a", "aac", "opus"].includes(ext)) return "audio";
		if (
			[
				"md",
				"markdown",
				"txt",
				"pdf",
				"doc",
				"docx",
				"ppt",
				"pptx",
				"xls",
				"xlsx",
				"csv",
				"json",
				"yaml",
				"yml",
				"toml",
			].includes(ext)
		)
			return "doc";
		return "file";
	}
	return kind;
}
