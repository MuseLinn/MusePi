/**
 * Single origin for right-panel file preview (`musepi-open-file`) and change
 * review (`musepi-open-review`) requests.
 *
 * The desktop GUI answers both events in ChatView by opening the right-hand
 * panel; in a plain browser or an HTML export there is no listener, so callers
 * can guard controls or surface a real failure instead of faking success.
 */

const NON_FILE_SCHEME_RE = /^(?:https?|xd|data|blob|mailto):/i;

/**
 * True when `path` looks like a local workspace/filesystem path rather than a
 * placeholder, remote URL, or virtual `xd://` device call.
 */
export function isOpenableLocalPath(path: string | null | undefined): path is string {
	if (typeof path !== "string") return false;
	const trimmed = path.trim();
	return trimmed.length > 0 && trimmed !== "…" && trimmed !== "?" && !NON_FILE_SCHEME_RE.test(trimmed);
}

/**
 * True when some host could answer the preview event. Renderers use it to
 * decide whether to show an "open" action at all: a server render has no
 * `window.dispatchEvent`, so the action would be a dead control there.
 */
export function canOpenFileInPanel(): boolean {
	return typeof window !== "undefined" && typeof window.dispatchEvent === "function";
}

export interface OpenFileInPanelOptions {
	line?: number;
	endLine?: number;
	column?: number;
	pin?: boolean;
	quote?: string;
	imageAnnotationId?: string;
	pdf?: unknown;
	office?: unknown;
}

/**
 * Ask the host to preview `path`. Resolves with the outcome so callers can show
 * progress and surface a failure instead of swallowing it. The shape matches
 * `ToolRenderHost.openFile`, so either can drive the same action.
 */
export function openFileInPanel(
	path: string,
	options?: OpenFileInPanelOptions,
): Promise<{ ok: boolean; error?: string }> {
	if (!canOpenFileInPanel()) return Promise.resolve({ ok: false, error: "no host" });
	try {
		window.dispatchEvent(
			new CustomEvent("musepi-open-file", {
				detail: {
					path,
					...(options?.line !== undefined ? { line: options.line } : {}),
					...(options?.endLine !== undefined ? { endLine: options.endLine } : {}),
					...(options?.column !== undefined ? { column: options.column } : {}),
					...(options?.pin === true ? { pin: true } : {}),
					...(options?.quote ? { quote: options.quote } : {}),
					...(options?.imageAnnotationId ? { imageAnnotationId: options.imageAnnotationId } : {}),
					...(options?.pdf !== undefined ? { pdf: options.pdf } : {}),
					...(options?.office !== undefined ? { office: options.office } : {}),
				},
			}),
		);
		return Promise.resolve({ ok: true });
	} catch (error) {
		return Promise.resolve({ ok: false, error: error instanceof Error ? error.message : String(error) });
	}
}

export interface OpenReviewRequest {
	path: string;
	/** Unified diff for one tool call (opens ReviewPane in single-edit mode). */
	diff?: string;
	/** First changed line (1-based) for file reveal from the single-edit view. */
	line?: number;
	/** Optional short label describing the single edit. */
	label?: string;
}

/**
 * Turn- and single-edit review capability: the desktop host sets
 * `__musepiReviewHost` while mounted so hosts without the review surface keep
 * opening files directly and HTML exports render inert rows.
 */
export function canOpenReviewFromChat(): boolean {
	return (
		typeof window !== "undefined" &&
		(window as unknown as { __musepiReviewHost?: boolean }).__musepiReviewHost === true
	);
}

/** Open the host's review surface for a turn file or a single tool-call diff. */
export function openReviewFromChat(path: string, options?: Omit<OpenReviewRequest, "path">): void {
	if (!canOpenFileInPanel()) return;
	window.dispatchEvent(
		new CustomEvent("musepi-open-review", {
			detail: {
				path,
				...(options?.diff ? { diff: options.diff } : {}),
				...(options?.line !== undefined ? { line: options.line } : {}),
				...(options?.label ? { label: options.label } : {}),
			},
		}),
	);
}
