/**
 * `library` tool — one verb entry over the unified resource library.
 *
 * Lists saved apps, workspace artifacts, boards, bot files and skills; saves
 * or updates an app from an artifact under the session cwd; pins, renames and
 * removes apps. The daemon's `library.*` RPCs and this tool share
 * `LibraryService` and `@musepi/library/store`, so the GUI and a model never
 * read two different catalogues. Chat cards read the structured
 * {@link LibraryToolDetails} payload (`action`, `app`, `items`, `error`).
 */

import {
	LIBRARY_CATEGORIES,
	type LibraryApp,
	type LibraryArtifactKind,
	type LibraryArtifactRenderer,
	type LibraryCategory,
	type LibraryCounts,
	type LibraryItem,
} from "@musepi/library";
import { type } from "@musepi/musepi-type";
import type { AgentTool, AgentToolResult, AgentToolUpdateCallback } from "@musepi/pi-agent-core";
import type { ToolExample } from "@musepi/pi-ai";
import { getAgentDir, prompt } from "@musepi/pi-utils";
import {
	type LibraryMemoryFileRead,
	type LibraryMemoryWorkspace,
	LibraryService,
} from "../daemon/services/library-service";
import { MemoryService } from "../daemon/services/memory-service";
import libraryDescription from "../prompts/tools/library.md" with { type: "text" };
import type { ToolSession } from "./contract";

const librarySchema = type({
	action: type('"list" | "save" | "update" | "pin" | "rename" | "remove"').describe(
		"list | save | update | pin | rename | remove",
	),
	"query?": type("string").describe("list: case-insensitive filter over title, description, path and owner"),
	"category?": type("string").describe(`list: one of ${LIBRARY_CATEGORIES.join(" | ")}`),
	"dir?": type("string").describe(
		"save: artifact directory relative to the session cwd (holds artifact.manifest.json); update: optional new artifact dir",
	),
	"name?": type("string").describe("save/update/rename: app name (1-80 characters)"),
	"description?": type("string").describe(
		"save/update/rename: one-line description; empty string clears it on rename",
	),
	"id?": type("string").describe("update/pin/rename/remove: app id, with or without the `app:` prefix"),
	"rev?": type("number").describe("pin: revision to pin; omit to follow the newest revision"),
});

type LibraryParams = typeof librarySchema.infer;

/** Bounded page/document excerpt attached to app results for the chat card's
 *  16:10 thumbnail. The renderer shows it through the shared sandboxed
 *  `AppDocumentView`; without it the card falls back to its icon cover. */
export interface LibraryToolPreview {
	renderer: LibraryArtifactRenderer;
	content: string;
	/** Revision the excerpt came from (the pinned one when the app is pinned). */
	rev: number;
	artifactKind: LibraryArtifactKind;
}

/** What the GUI transcript renders for a `library` tool call. */
export interface LibraryToolDetails {
	action: string;
	app?: LibraryApp;
	items?: LibraryItem[];
	counts?: LibraryCounts;
	created?: boolean;
	error?: string;
	preview?: LibraryToolPreview;
}

/** Only renderers the shared document viewer paints as a real preview get an
 *  excerpt; source-only renderers keep the icon cover instead of a code dump. */
const LIBRARY_PREVIEW_RENDERERS: ReadonlySet<string> = new Set(["html", "deck-html", "markdown"]);
/** Keep tool payloads bounded: apps larger than this keep the icon cover. */
const LIBRARY_PREVIEW_MAX_CHARS = 64 * 1024;

/** Effective-revision preview excerpt for an app action, or undefined when it
 *  is unavailable, too large, truncated, or source-only. Never throws. */
async function previewFor(service: LibraryService, app: LibraryApp): Promise<LibraryToolPreview | undefined> {
	try {
		const read = await service.read({ id: `app:${app.id}` });
		if (read.kind !== "app" || read.truncated === true) return undefined;
		if (!LIBRARY_PREVIEW_RENDERERS.has(read.renderer)) return undefined;
		if (typeof read.content !== "string" || read.content.trim().length === 0) return undefined;
		if (read.content.length > LIBRARY_PREVIEW_MAX_CHARS) return undefined;
		return {
			renderer: read.renderer,
			content: read.content,
			rev: read.rev,
			artifactKind: read.artifactKind,
		};
	} catch {
		return undefined;
	}
}

function appIdOf(value: unknown): string {
	if (typeof value !== "string" || value.trim().length === 0) {
		throw new Error("id is required (an app id, with or without the `app:` prefix)");
	}
	const trimmed = value.trim();
	return trimmed.startsWith("app:") ? trimmed.slice("app:".length) : trimmed;
}

function formatItemLine(item: LibraryItem): string {
	const parts = [`- ${item.id}`, `[${item.category}]`, `"${item.title}"`];
	if (item.app !== undefined) {
		const pin = item.app.pinnedRev !== undefined ? `, pinned rev ${item.app.pinnedRev}` : "";
		parts.push(`(rev ${item.app.rev}${pin}, ${item.app.versionCount} version(s))`);
	}
	if (item.owner.kind === "bot") parts.push(`owner bot:${item.owner.name ?? item.owner.id}`);
	else if (item.owner.kind === "workspace") parts.push(`owner workspace:${item.owner.path}`);
	if (item.errors !== undefined && item.errors.length > 0)
		parts.push(`invalid manifest: ${item.errors.length} error(s)`);
	return parts.join(" ");
}

function formatCounts(counts: LibraryCounts): string {
	return LIBRARY_CATEGORIES.map(category => `${category} ${counts[category]}`).join(" · ");
}

function versionLabel(app: LibraryApp, rev: number): string {
	return `Version ${rev + 1}`;
}

export class LibraryTool implements AgentTool<typeof librarySchema, LibraryToolDetails> {
	readonly name = "library";
	readonly label = "Library";
	readonly strict = true;
	readonly approval = "read" as const;
	readonly description = prompt.render(libraryDescription);
	readonly parameters = librarySchema;
	readonly examples: readonly ToolExample<LibraryParams>[] = [
		{ caption: "List the library", call: { action: "list" } },
		{ caption: "List apps matching a query", call: { action: "list", category: "app", query: "landing" } },
		{ caption: "Save an artifact as an app", call: { action: "save", dir: "proj/landing", name: "Landing page" } },
		{ caption: "Refresh an app from its source artifact", call: { action: "update", id: "la_0123456789abcdef" } },
		{ caption: "Pin an app to its first revision", call: { action: "pin", id: "app:la_0123456789abcdef", rev: 0 } },
		{ caption: "Rename an app", call: { action: "rename", id: "la_0123456789abcdef", name: "Home" } },
	];

	readonly #session: ToolSession;

	constructor(session: ToolSession) {
		this.#session = session;
	}

	#service(): LibraryService {
		const session = this.#session;
		const memory = new MemoryService({
			cwd: () => session.cwd,
			settings: () => session.settings,
			allSessions: () => [][Symbol.iterator](),
		});
		return new LibraryService({
			agentDir: () => getAgentDir(),
			cwd: () => session.cwd,
			memoryWorkspace: async params =>
				(await memory.workspace({ botId: params.botId })) as LibraryMemoryWorkspace | null,
			memoryRead: async params =>
				(await memory.workspaceRead({ botId: params.botId, name: params.name })) as LibraryMemoryFileRead | null,
		});
	}

	#category(value: unknown): LibraryCategory | undefined {
		return typeof value === "string" && (LIBRARY_CATEGORIES as readonly string[]).includes(value)
			? (value as LibraryCategory)
			: undefined;
	}

	async execute(
		toolCallId: string,
		params: LibraryParams,
		_signal?: AbortSignal,
		_onUpdate?: AgentToolUpdateCallback<LibraryToolDetails>,
	): Promise<AgentToolResult<LibraryToolDetails>> {
		const action = params.action;
		try {
			const service = this.#service();
			const session = this.#session;
			const botId =
				typeof session.botId === "string" && session.botId.trim().length > 0 ? session.botId.trim() : undefined;
			const sessionId = session.getSessionId?.() ?? undefined;

			if (action === "list") {
				const category = this.#category(params.category);
				const result = await service.list({
					cwd: session.cwd,
					...(botId !== undefined ? { botId } : {}),
					...(params.query !== undefined ? { query: params.query } : {}),
					...(category !== undefined ? { category } : {}),
				});
				const shown = result.items.slice(0, 50);
				const header = `Library (${result.items.length} item(s); ${formatCounts(result.counts)})`;
				const lines = shown.map(formatItemLine);
				if (result.items.length > shown.length) lines.push(`… and ${result.items.length - shown.length} more`);
				const text = [header, ...(lines.length > 0 ? lines : ["- nothing here yet"])].join("\n");
				return {
					content: [{ type: "text", text }],
					details: { action: "list", items: result.items, counts: result.counts },
				};
			}

			if (action === "save") {
				if (typeof params.dir !== "string") {
					throw new Error("save needs dir (the artifact directory relative to the session cwd)");
				}
				const saved = await service.appSave({
					cwd: session.cwd,
					dir: params.dir,
					...(params.name !== undefined ? { name: params.name } : {}),
					...(params.description !== undefined ? { description: params.description } : {}),
					...(botId !== undefined ? { botId } : {}),
					...(sessionId !== undefined ? { sessionId } : {}),
					messageId: toolCallId,
					createdBy: botId !== undefined || session.botLane === true ? "bot" : "user",
				});
				const text = `${saved.created ? "Saved new app" : "Updated app"} "${saved.app.name}" (${saved.app.id}) — ${versionLabel(saved.app, saved.app.rev)} (${saved.app.revisions.length} version(s))`;
				const preview = await previewFor(service, saved.app);
				return {
					content: [{ type: "text", text }],
					details: { action: "save", app: saved.app, created: saved.created, ...(preview ? { preview } : {}) },
				};
			}

			if (action === "update") {
				const id = appIdOf(params.id);
				const updated = await service.appUpdate({
					id,
					...(params.dir !== undefined ? { dir: params.dir, cwd: session.cwd } : {}),
					...(params.name !== undefined ? { name: params.name } : {}),
					...(params.description !== undefined ? { description: params.description } : {}),
				});
				const pin =
					updated.app.pinnedRev !== undefined
						? ` (pinned to ${versionLabel(updated.app, updated.app.pinnedRev)})`
						: "";
				const text = `Updated app "${updated.app.name}" (${updated.app.id}) — ${versionLabel(updated.app, updated.app.rev)} (${updated.app.revisions.length} version(s))${pin}`;
				const preview = await previewFor(service, updated.app);
				return {
					content: [{ type: "text", text }],
					details: { action: "update", app: updated.app, ...(preview ? { preview } : {}) },
				};
			}

			if (action === "pin") {
				const id = appIdOf(params.id);
				if (params.rev !== undefined && (!Number.isInteger(params.rev) || params.rev < 0)) {
					throw new Error("rev must be a non-negative integer revision number");
				}
				const pinned = await service.appSetPinnedRev({ id, rev: params.rev ?? null });
				const text =
					pinned.app.pinnedRev !== undefined
						? `Pinned app "${pinned.app.name}" (${pinned.app.id}) to ${versionLabel(pinned.app, pinned.app.pinnedRev)}`
						: `App "${pinned.app.name}" (${pinned.app.id}) now follows the newest revision (${versionLabel(pinned.app, pinned.app.rev)})`;
				const preview = await previewFor(service, pinned.app);
				return {
					content: [{ type: "text", text }],
					details: { action: "pin", app: pinned.app, ...(preview ? { preview } : {}) },
				};
			}

			if (action === "rename") {
				const id = appIdOf(params.id);
				const renamed = await service.appRename({
					id,
					...(params.name !== undefined ? { name: params.name } : {}),
					...(params.description !== undefined ? { description: params.description } : {}),
				});
				const preview = await previewFor(service, renamed.app);
				return {
					content: [{ type: "text", text: `Renamed app (${renamed.app.id}) to "${renamed.app.name}"` }],
					details: { action: "rename", app: renamed.app, ...(preview ? { preview } : {}) },
				};
			}

			if (action === "remove") {
				const id = appIdOf(params.id);
				await service.appRemove({ id });
				return {
					content: [{ type: "text", text: `Removed app ${id} and all of its revisions` }],
					details: { action: "remove" },
				};
			}

			throw new Error(`unknown action "${String(action)}" — list | save | update | pin | rename | remove`);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			return {
				content: [{ type: "text", text: `library: ${message}` }],
				details: { action, error: message },
				isError: true,
			};
		}
	}
}
