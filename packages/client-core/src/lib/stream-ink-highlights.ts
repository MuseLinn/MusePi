import { motionDisabled } from "@musepi/client-motion/client";

/**
 * Zero-DOM-mutation 5-step ink feathering for streaming text via the CSS
 * Custom Highlight API (`CSS.highlights`).
 *
 * Unlike wrapping each character or chunk in `<span>` nodes, Highlights paint
 * straight over existing `Text` ranges with zero DOM insertion and zero layout
 * reflow. Gracefully no-ops where `CSS.highlights` is unavailable or motion is
 * reduced. Clean-room Apache-2.0 implementation.
 */

export const STREAM_HIGHLIGHT_NAMES = [
	"musepi-stream-f0",
	"musepi-stream-f1",
	"musepi-stream-f2",
	"musepi-stream-f3",
	"musepi-stream-f4",
] as const;

export const STREAM_FADE_STEP_MS = 60;
export const STREAM_FADE_DURATION_MS = STREAM_HIGHLIGHT_NAMES.length * STREAM_FADE_STEP_MS;
const MAX_ACTIVE_RANGES = 48;
const STREAM_HIGHLIGHT_STYLE_ID = "musepi-stream-highlights";

/**
 * Inject `::highlight(...)` rules at runtime so CSS bundlers (lightningcss) do
 * not choke on the Custom Highlight pseudo-element at build time while Chromium
 * / Electron still paints all five feathering buckets natively.
 */
const STREAM_HIGHLIGHT_CSS = [
	"::highlight(musepi-stream-f0) { color: color-mix(in oklab, var(--color-text) 22%, transparent); }",
	"::highlight(musepi-stream-f1) { color: color-mix(in oklab, var(--color-text) 42%, transparent); }",
	"::highlight(musepi-stream-f2) { color: color-mix(in oklab, var(--color-text) 62%, transparent); }",
	"::highlight(musepi-stream-f3) { color: color-mix(in oklab, var(--color-text) 82%, transparent); }",
	"::highlight(musepi-stream-f4) { color: color-mix(in oklab, var(--color-text) 94%, transparent); }",
].join("\n");

export function ensureStreamHighlightStyles(): void {
	if (typeof document === "undefined") return;
	if (document.getElementById(STREAM_HIGHLIGHT_STYLE_ID)) return;
	const style = document.createElement("style");
	style.id = STREAM_HIGHLIGHT_STYLE_ID;
	style.textContent = STREAM_HIGHLIGHT_CSS;
	document.head?.appendChild(style);
}

export function streamHighlightBucket(elapsedMs: number): number {
	if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return 0;
	if (elapsedMs >= STREAM_FADE_DURATION_MS) return -1;
	return Math.min(STREAM_HIGHLIGHT_NAMES.length - 1, Math.floor(elapsedMs / STREAM_FADE_STEP_MS));
}

interface HighlightEntry {
	range: Range;
	bornAt: number;
	bucket: number;
}

interface CssHighlightRegistry {
	get(name: string): Highlight | undefined;
	set(name: string, value: Highlight): void;
}

function getHighlightRegistry(): { registry: CssHighlightRegistry; HighlightCtor: typeof Highlight } | null {
	if (typeof CSS === "undefined" || typeof Highlight !== "function" || typeof document === "undefined") {
		return null;
	}
	const registry = (CSS as unknown as { highlights?: CssHighlightRegistry }).highlights;
	if (!registry || typeof registry.set !== "function") return null;
	return { registry, HighlightCtor: Highlight };
}

export class StreamInkFeatherController {
	#items: HighlightEntry[] = [];
	#buckets: Highlight[] | null = null;
	#timerId = 0;

	isSupported(): boolean {
		return getHighlightRegistry() !== null;
	}

	#ensureBuckets(): Highlight[] | null {
		const env = getHighlightRegistry();
		if (!env) return null;
		ensureStreamHighlightStyles();
		if (!this.#buckets) {
			this.#buckets = STREAM_HIGHLIGHT_NAMES.map(name => {
				const existing = env.registry.get(name);
				if (existing) return existing;
				const created = new env.HighlightCtor();
				env.registry.set(name, created);
				return created;
			});
		}
		return this.#buckets;
	}

	pushTextDelta(node: Text, startOffset: number, endOffset: number, nowMs = performance.now()): boolean {
		if (motionDisabled() || (typeof document !== "undefined" && document.hidden)) return false;
		const len = node.data.length;
		const start = Math.max(0, Math.min(startOffset, len));
		const end = Math.max(start, Math.min(endOffset, len));
		if (end <= start) return false;
		const buckets = this.#ensureBuckets();
		if (!buckets) return false;

		if (this.#items.length >= MAX_ACTIVE_RANGES) {
			const dropped = this.#items.shift();
			if (dropped && dropped.bucket >= 0) {
				buckets[dropped.bucket]?.delete(dropped.range);
			}
		}

		const range = document.createRange();
		range.setStart(node, start);
		range.setEnd(node, end);
		buckets[0]?.add(range);
		this.#items.push({ range, bornAt: nowMs, bucket: 0 });
		this.#schedule();
		return true;
	}

	step(nowMs = performance.now()): void {
		this.#timerId = 0;
		const buckets = this.#buckets;
		if (!buckets || this.#items.length === 0) return;
		if (motionDisabled() || (typeof document !== "undefined" && document.hidden)) {
			this.clear();
			return;
		}
		const keep: HighlightEntry[] = [];
		for (const item of this.#items) {
			if (!item.range.startContainer.isConnected) {
				if (item.bucket >= 0) buckets[item.bucket]?.delete(item.range);
				continue;
			}
			const nextBucket = streamHighlightBucket(nowMs - item.bornAt);
			if (nextBucket === -1) {
				if (item.bucket >= 0) buckets[item.bucket]?.delete(item.range);
				continue;
			}
			if (nextBucket !== item.bucket) {
				if (item.bucket >= 0) buckets[item.bucket]?.delete(item.range);
				buckets[nextBucket]?.add(item.range);
				item.bucket = nextBucket;
			}
			keep.push(item);
		}
		this.#items = keep;
		if (keep.length > 0) this.#schedule();
	}

	#schedule(): void {
		if (this.#timerId || typeof window === "undefined") return;
		this.#timerId = window.setTimeout(() => this.step(), STREAM_FADE_STEP_MS);
	}

	clear(): void {
		if (this.#timerId && typeof window !== "undefined") {
			window.clearTimeout(this.#timerId);
			this.#timerId = 0;
		}
		if (this.#buckets) {
			for (const item of this.#items) {
				if (item.bucket >= 0) this.#buckets[item.bucket]?.delete(item.range);
			}
		}
		this.#items = [];
	}

	dispose(): void {
		this.clear();
		this.#buckets = null;
	}
}
