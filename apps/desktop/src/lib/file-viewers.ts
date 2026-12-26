/**
 * File preview viewers, as a registry rather than a branch chain.
 *
 * Reading a file used to be one `if` ladder in `FilePane`: classify by mime
 * and extension, decode, maybe render, then write the result into a state
 * object with a field per format. Adding a format meant editing that ladder,
 * which put every new viewer inside a component that already knew about nine
 * others — and left a third-party plugin with no seam at all, since a plugin
 * cannot reach into a component's state machine.
 *
 * A viewer here answers two questions for one file: does it handle it, and what
 * should be shown. Loading the bytes stays with the caller, because every viewer
 * needs them and only some need them decoded.
 *
 * The order matters and is the table's order, not the registration order: a
 * plugin registering a viewer for `*.md` must not be able to displace the
 * Markdown renderer it did not know about, and a viewer that declines a file
 * must leave the next one a chance rather than claiming it.
 *
 * @module desktop-app/lib/file-viewers
 */

import type { OfficeDraft } from "@musepi/client-core/src/lib/office-documents";

/** The bytes as they came off disk, plus what the host knows about them. */
export interface ViewerInput {
	readonly name: string;
	readonly path: string;
	readonly size: number;
	/**
	 * The file's bytes.
	 *
	 * Backed by a plain `ArrayBuffer` rather than the general
	 * `ArrayBufferLike`, because every consumer here either decodes it or hands
	 * it to a browser API — and the DOM's `BlobPart` admits only the former.
	 * A view onto a shared buffer would type-check nowhere it is actually used.
	 */
	readonly bytes: Uint8Array<ArrayBuffer>;
	/** MIME the host resolved, when it could. */
	readonly mime?: string;
	/** Lower-case extension without the dot, or `""`. */
	readonly ext: string;
}

/**
 * What a viewer produced. Mirrors the fields `FilePane` renders, so a built-in
 * viewer can be lifted out of the component without changing the component's
 * rendering.
 */
export type ViewerResult =
	| { readonly kind: "text"; readonly text: string; readonly raw?: string }
	| { readonly kind: "markdown"; readonly text: string; readonly raw?: string }
	| { readonly kind: "html"; readonly text: string; readonly raw?: string }
	| { readonly kind: "highlighted"; readonly html: string; readonly raw?: string }
	| { readonly kind: "image"; readonly blobUrl: string }
	| { readonly kind: "pdf"; readonly bytes: ArrayBuffer }
	| { readonly kind: "docx"; readonly bytes: ArrayBuffer }
	| { readonly kind: "office"; readonly bytes: Uint8Array<ArrayBuffer>; readonly draft: OfficeDraft }
	| { readonly kind: "sheets"; readonly sheets: readonly { name: string; html: string; truncated: boolean }[] }
	/**
	 * An audio or video file, handed to the browser's own media element.
	 *
	 * The bytes are not decoded here: what plays depends on the codecs the
	 * runtime has, and a file it cannot decode surfaces as the element's own
	 * error event — which the pane reports, rather than a dead player.
	 */
	| { readonly kind: "media"; readonly media: "audio" | "video"; readonly blobUrl: string }
	/**
	 * A font file, shown as a type specimen.
	 *
	 * The URL is the font's own bytes; the pane registers them under a
	 * throwaway family name for as long as the preview is open.
	 */
	| { readonly kind: "font"; readonly blobUrl: string; readonly mime: string }
	/** A Mermaid diagram source, rendered by the transcript's diagram renderer. */
	| { readonly kind: "mermaid"; readonly source: string }
	/** An interactive SEP-1865 MCP App file viewer mounted with the JSON-RPC host bridge. */
	| {
			readonly kind: "mcp-app";
			readonly html: string;
			readonly serverName: string;
			readonly toolName: string;
			readonly title?: string;
			readonly filePath: string;
			readonly fileName: string;
	  }
	/** A native Cordis plugin right-panel viewer associated with this file extension. */
	| {
			readonly kind: "plugin-panel";
			readonly label: string;
			readonly panelSlot: string;
			readonly pluginName: string;
			readonly filePath: string;
			readonly fileName: string;
	  };

export interface FileViewer {
	/** Stable id, for diagnostics and for a plugin to claim a slot by name. */
	readonly id: string;
	/** Optional human-readable label (shown in file-tree "Open with" menus). */
	readonly label?: string;
	/** Optional right-panel slot launched when opening the file in the plugin panel. */
	readonly panelSlot?: string;
	/** Optional owning plugin package/module name. */
	readonly pluginName?: string;
	/**
	 * Lowerest first: a viewer runs before any viewer with a higher priority.
	 *
	 * Built-ins sit in the middle of the range so a plugin can take precedence
	 * over a format it knows better without having to displace the ones it does
	 * not.
	 */
	readonly priority?: number;
	/**
	 * Whether this viewer handles the file.
	 *
	 * Must not throw and must not do expensive work: it runs once per registered
	 * viewer per file, and a viewer that panics here takes the whole preview with
	 * it. Reading the bytes is allowed where deciding requires it — telling a
	 * binary that happens to be named like source apart from real source means
	 * looking at the first few bytes — but decoding them is not.
	 */
	matches(input: ViewerInput): boolean;
	/**
	 * Produce what to show, or `undefined` to decline and let the next viewer
	 * try.
	 *
	 * Declining after matching is the normal path for a format that can fail to
	 * decode — an encrypted workbook, a corrupt PDF — where the host's answer is
	 * to fall through to the system app rather than show an error.
	 */
	render(input: ViewerInput): Promise<ViewerResult | undefined>;
}

/** Priority for the built-in viewers; the default when a viewer omits one. */
export const VIEWER_PRIORITY = {
	/** A plugin that fully replaces a built-in format. */
	override: 0,
	/** The host's own viewers. */
	builtin: 100,
	/** Anything that wants the file after every built-in declined it. */
	fallback: 200,
} as const;

const registry: FileViewer[] = [];
const listeners = new Set<() => void>();

function notifyFileViewers(): void {
	for (const listener of listeners) {
		try {
			listener();
		} catch {
			// A misbehaving subscriber must not block other panes.
		}
	}
}

/** Subscribe to global viewer registry mutations (plugin/MCP App sync). */
export function subscribeFileViewers(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

/**
 * Register a viewer.
 *
 * A later registration of the same id replaces the earlier one, so a plugin that
 * reloads does not accumulate duplicates — the same reason `register*` calls on
 * the extension API are idempotent per source.
 */
export function registerFileViewer(viewer: FileViewer): () => void {
	const existing = registry.findIndex(v => v.id === viewer.id);
	if (existing === -1) registry.push(viewer);
	else registry[existing] = viewer;
	notifyFileViewers();
	return () => {
		const index = registry.findIndex(v => v.id === viewer.id);
		if (index !== -1) {
			registry.splice(index, 1);
			notifyFileViewers();
		}
	};
}

/**
 * Registered viewers, in the order they will be tried.
 *
 * Exported because the pane has to merge this global table with the viewers it
 * builds itself: a component-scoped list alone would make
 * {@link registerFileViewer} decorative — a plugin could register a viewer and
 * nothing would ever consult it. This is the read side of that contract.
 */
export function listFileViewers(): readonly FileViewer[] {
	return orderViewers(registry);
}

/** Drop every registration. Tests only — a real unload goes through the returned disposer. */
export function resetFileViewers(): void {
	registry.length = 0;
	notifyFileViewers();
}

/**
 * The first viewer that handles this file, or `undefined`.
 *
 * Matching and rendering are separate because they answer different questions:
 * whether a file is this viewer's business is a fact about the name and the
 * first few bytes, while whether it renders is a fact about the whole file, and
 * a format that fails to decode must not consume it.
 */
export function selectFileViewer(input: ViewerInput): FileViewer | undefined {
	return listFileViewers().find(viewer => viewer.matches(input));
}

/**
 * Order a viewer list by declared priority. Exposed so a host that keeps its
 * own set — a component whose viewers are built per-instance from component-
 * scoped services — runs the same ordering the global registry uses, rather
 * than relying on the order it happened to assemble them in.
 */
export function orderViewers(viewers: readonly FileViewer[]): readonly FileViewer[] {
	return [...viewers].sort(
		(a, b) => (a.priority ?? VIEWER_PRIORITY.builtin) - (b.priority ?? VIEWER_PRIORITY.builtin),
	);
}

/**
 * Render a file against an explicit viewer list, first match that renders wins.
 *
 * The same decline-then-try-the-next rule as {@link renderWithViewers}, over a
 * caller's own viewers rather than the global table — for the case where the
 * services a viewer needs are component-scoped and a process-wide registry
 * would have one instance's services answer another's file.
 */
export async function renderWithViewerList(
	viewers: readonly FileViewer[],
	input: ViewerInput,
): Promise<ViewerResult | undefined> {
	for (const viewer of orderViewers(viewers)) {
		if (!viewer.matches(input)) continue;
		const result = await viewer.render(input);
		if (result !== undefined) return result;
	}
	return undefined;
}

/**
 * Render a file with the first viewer that both handles and can render it.
 *
 * @returns what to show, or `undefined` when no viewer took the file — the
 * caller's cue to open it externally rather than to report a failure.
 */
export async function renderWithViewers(input: ViewerInput): Promise<ViewerResult | undefined> {
	for (const viewer of listFileViewers()) {
		if (!viewer.matches(input)) continue;
		const result = await viewer.render(input);
		if (result !== undefined) return result;
	}
	return undefined;
}
