/**
 * The single origin of the `musepi-open-file` event — "show this local file in
 * the host's read-only preview panel".
 *
 * The desktop GUI answers it in ChatView by opening the right-hand panel; in a
 * plain browser or an export there is no listener, so the dispatcher reports
 * that nothing could be opened instead of pretending it worked.
 */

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
	column?: number;
	pin?: boolean;
	quote?: string;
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
					...(options?.column !== undefined ? { column: options.column } : {}),
					...(options?.pin === true ? { pin: true } : {}),
					...(options?.quote ? { quote: options.quote } : {}),
				},
			}),
		);
		return Promise.resolve({ ok: true });
	} catch (error) {
		return Promise.resolve({ ok: false, error: error instanceof Error ? error.message : String(error) });
	}
}
