/**
 * Shared ResizeObserver scheduler.
 *
 * Replaces dozens of independent per-component `new ResizeObserver(...)`
 * instances with at most one native observer per box model (`content-box` and
 * `border-box`). Non-sync subscribers are coalesced through one shared
 * `requestAnimationFrame` batch per frame, so a single window or panel resize
 * triggers at most one callback per element per frame instead of scattering
 * independent microtasks and interleaved layout reads/writes.
 */

export type SharedResizeCallback = (entry: ResizeObserverEntry) => void;

export interface ObserveResizeOptions {
	/** Box model passed to the underlying native `ResizeObserver`. */
	box?: ResizeObserverBoxOptions;
	/** Run inside the ResizeObserver callback instead of deferring to rAF.
	 *  Reserve for absolute overlays that must stay locked with 0-frame lag. */
	sync?: boolean;
}

interface ListenerEntry {
	callback: SharedResizeCallback;
	sync: boolean;
}

interface ObserverPool {
	ctor: typeof ResizeObserver;
	observer: ResizeObserver;
	listeners: Map<Element, Set<ListenerEntry>>;
	pending: Map<Element, ResizeObserverEntry>;
	rafId: number;
}

const pools = new Map<ResizeObserverBoxOptions, ObserverPool>();

function getPool(box: ResizeObserverBoxOptions): ObserverPool | null {
	if (typeof globalThis.ResizeObserver !== "function") return null;
	const currentCtor = globalThis.ResizeObserver;
	const existing = pools.get(box);
	if (existing && existing.ctor === currentCtor) return existing;
	if (existing) {
		if (existing.rafId && typeof cancelAnimationFrame === "function") {
			cancelAnimationFrame(existing.rafId);
		}
		try {
			existing.observer.disconnect();
		} catch {
			// Test teardown may have already swapped or closed the DOM window.
		}
		pools.delete(box);
	}

	const listeners = new Map<Element, Set<ListenerEntry>>();
	const pending = new Map<Element, ResizeObserverEntry>();

	const pool: ObserverPool = {
		ctor: currentCtor,
		observer: null as unknown as ResizeObserver,
		listeners,
		pending,
		rafId: 0,
	};

	const flush = (): void => {
		pool.rafId = 0;
		if (pending.size === 0) return;
		const batch = Array.from(pending.entries());
		pending.clear();
		for (const [target, entry] of batch) {
			const set = listeners.get(target);
			if (!set || set.size === 0) continue;
			for (const listener of Array.from(set)) {
				if (!listener.sync) listener.callback(entry);
			}
		}
	};

	pool.observer = new currentCtor(entries => {
		let needsRaf = false;
		for (const entry of entries) {
			const set = listeners.get(entry.target);
			if (!set || set.size === 0) continue;
			let hasAsync = false;
			for (const listener of Array.from(set)) {
				if (listener.sync) {
					listener.callback(entry);
				} else {
					hasAsync = true;
				}
			}
			if (hasAsync) {
				pending.set(entry.target, entry);
				needsRaf = true;
			}
		}
		if (!needsRaf || pool.rafId) return;
		if (typeof requestAnimationFrame === "function") {
			pool.rafId = requestAnimationFrame(flush);
		} else {
			flush();
		}
	});

	pools.set(box, pool);
	return pool;
}

/**
 * Subscribe to resize notifications for `element` via the shared pool.
 * Returns an idempotent unsubscribe function that automatically calls
 * `unobserve` once the last listener for that element detaches.
 */
export function observeResize(
	element: Element,
	callback: SharedResizeCallback,
	options: ObserveResizeOptions = {},
): () => void {
	const box = options.box ?? "content-box";
	const pool = getPool(box);
	if (!pool) return () => {};
	let set = pool.listeners.get(element);
	if (!set) {
		set = new Set();
		pool.listeners.set(element, set);
		pool.observer.observe(element, box === "content-box" ? undefined : { box });
	}
	const entry: ListenerEntry = { callback, sync: options.sync === true };
	set.add(entry);

	let active = true;
	return () => {
		if (!active) return;
		active = false;
		const currentSet = pool.listeners.get(element);
		if (!currentSet) return;
		currentSet.delete(entry);
		if (currentSet.size === 0) {
			pool.listeners.delete(element);
			pool.pending.delete(element);
			try {
				pool.observer.unobserve(element);
			} catch {
				// Ignore detached/torn-down elements.
			}
		}
	};
}

/** Current live native ResizeObserver count across all box modes (diagnostics/tests). */
export function sharedResizeObserverCount(): number {
	return pools.size;
}
