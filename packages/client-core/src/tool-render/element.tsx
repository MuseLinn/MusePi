/**
 * `<omp-tool-view>` — web-component wrapper around ToolView for non-React
 * hosts (the exported-session HTML page).
 *
 * Payload sources, in priority order:
 * 1. `el.data = {...}` property assignment.
 * 2. `data-key` attribute → lookup in `globalThis.__MUSEPI_TOOL_VIEW_DATA`
 *    (a Map populated by the host before inserting markup via innerHTML;
 *    survives `cloneNode` since only the key attribute is copied).
 * 3. `payload` attribute → inline JSON.
 *
 * The boolean `open` attribute expands the card by default.
 */
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { ToolView, type ToolViewProps } from "./ToolView";

type PayloadStore = { get(key: string): ToolViewProps | undefined };

/**
 * HTMLElement evaluated at module load crashes pure-node importers (test
 * files whose module graph reaches this module before any DOM exists).
 * Fall back to an inert base there — the class then simply never defines;
 * real browser/embedded hosts always have HTMLElement at import time.
 */
const ToolViewElementBase: typeof HTMLElement =
	typeof HTMLElement !== "undefined" ? HTMLElement : (class {} as typeof HTMLElement);

export class OmpToolViewElement extends ToolViewElementBase {
	#root: Root | null = null;
	#data: ToolViewProps | null = null;

	set data(value: ToolViewProps) {
		this.#data = value;
		this.#render();
	}

	connectedCallback(): void {
		this.#render();
	}

	disconnectedCallback(): void {
		const root = this.#root;
		this.#root = null;
		// Defer: React forbids synchronous unmount during a concurrent render.
		if (root) queueMicrotask(() => root.unmount());
	}

	#resolveProps(): ToolViewProps | null {
		if (this.#data) return this.#data;
		const key = this.getAttribute("data-key");
		if (key) {
			const store = (globalThis as { __MUSEPI_TOOL_VIEW_DATA?: PayloadStore }).__MUSEPI_TOOL_VIEW_DATA;
			const props = store?.get(key);
			if (props) return props;
		}
		const payload = this.getAttribute("payload");
		if (payload) {
			try {
				const parsed: unknown = JSON.parse(payload);
				if (parsed && typeof parsed === "object") return parsed as ToolViewProps;
			} catch {
				// fall through to null — element renders nothing
			}
		}
		return null;
	}

	#render(): void {
		if (!this.isConnected) return;
		const props = this.#resolveProps();
		if (!props || typeof props.name !== "string") return;
		this.#root ??= createRoot(this);
		this.#root.render(<ToolView {...props} defaultOpen={props.defaultOpen ?? this.hasAttribute("open")} />);
	}
}

export function defineToolViewElement(tag = "omp-tool-view"): void {
	if (typeof customElements === "undefined") return;
	if (typeof HTMLElement === "undefined" || ToolViewElementBase !== HTMLElement) return; // inert-base fallback
	if (!customElements.get(tag)) customElements.define(tag, OmpToolViewElement);
}
