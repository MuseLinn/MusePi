import { ToolAbortError, ToolError } from "../tool-errors";

/**
 * Cross-session computer holder registry (W337, explicit-display path).
 *
 * One daemon process hosts many agent sessions, each with its own
 * computer supervisor/worker — before this registry nothing stopped two
 * bots from driving the same desktop concurrently (measured baseline:
 * two supervisors' runs overlap freely; only the worker *inside* one
 * supervisor rejects a second concurrent run as busy). This registry is
 * the single explicit holder: at most one bot/session holds the desktop
 * at a time, later callers wait briefly and then refuse by name, and
 * `cua.holders` serves the row the identity bar renders.
 *
 * Semantics (定版 from the measured baseline):
 * - acquire waits up to {@link HOLDER_WAIT_MS} for the holder to finish
 *   (short runs serialize gracefully), then rejects naming the holder.
 * - same-bot re-acquire refreshes the same holder (identity continuity).
 * - activity (input events, frames) touches the holder; 60s without any
 *   activity lazily expires it (dsbot lease expiry caliber).
 * - release is token-scoped: a stale release never drops a newer holder.
 */

export const HOLDER_IDLE_EXPIRY_MS = 60_000;
export const HOLDER_WAIT_MS = 5_000;

export interface ComputerHolderRecord {
	botId: string;
	botName: string;
	appKey: string;
	appName: string;
	/** One-line task description for the identity bar (#W384), sanitized by
	 *  {@link sanitizeHolderTask} at registration. Absent = old payload
	 *  shape (the bar falls back to appName). */
	task?: string;
	sinceTs: number;
	lastActivityAt: number;
	level: string;
}

export interface ComputerHolderWaiter {
	botId: string;
	botName: string;
	forBotId: string;
	forName: string;
	appName: string;
	sinceTs: number;
}

export interface ComputerHolderAcquireInput {
	botId: string;
	botName?: string;
	level?: string;
	/** Raw task candidate (computer-code leading comment at the call site);
	 *  stored only after {@link sanitizeHolderTask}. */
	task?: string;
}

/** Max graphemes kept in a holder task line (ellipsis included). */
export const HOLDER_TASK_MAX_GRAPHEMES = 40;

/**
 * The leak-safe one-liner the identity bar may show (#W384): the bar is a
 * screen-shared surface, so the task text passes a strict funnel —
 * first line only, whitespace collapsed, ≤40 graphemes (ellipsis when
 * cut), and anything path/URL-shaped is dropped ENTIRELY (a task that
 * mentions a file path must not widen the leak; the bar falls back to
 * the app name instead). Slashes in prose ("登录/注册页") also drop —
 * the safe direction wins over recall.
 */
export function sanitizeHolderTask(raw: unknown): string | undefined {
	if (typeof raw !== "string") return undefined;
	const firstLine = raw
		.split(/\r?\n/, 1)[0]
		.replace(/^\s*(?:\/\/|#|--)\s*/, "")
		.trim()
		.replace(/\s+/g, " ");
	if (!firstLine) return undefined;
	// Path/URL-shaped text never reaches the shared screen.
	if (/[\\/]/.test(firstLine) || /^[a-zA-Z]:/.test(firstLine) || firstLine.includes("://")) return undefined;
	if (/[.\w-]+\.(?:png|jpe?g|gif|webp|json|md|txt|html?|log|zip|dmg|exe|apk)$/i.test(firstLine)) return undefined;
	const graphemes =
		typeof Intl !== "undefined" && "Segmenter" in Intl
			? [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(firstLine)].map(s => s.segment)
			: [...firstLine];
	if (graphemes.length <= HOLDER_TASK_MAX_GRAPHEMES) return firstLine;
	return `${graphemes.slice(0, HOLDER_TASK_MAX_GRAPHEMES - 1).join("")}…`;
}

/**
 * The task candidate a computer run carries (#W384): the first comment
 * line of the tool code (models conventionally open a run with a
 * one-line intent comment), or undefined when the code has none. The
 * sanitizer above still has the final word at registration.
 */
export function taskFromComputerCode(code: string): string | undefined {
	for (const line of code.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		if (trimmed.startsWith("//") || trimmed.startsWith("#")) return trimmed;
		return undefined;
	}
	return undefined;
}

interface HolderEntry extends ComputerHolderRecord {
	token: object;
}

export class ComputerHolderRegistry {
	readonly #now: () => number;
	#holder: HolderEntry | null = null;
	readonly #waiters = new Map<string, ComputerHolderWaiter>();
	#notify: Array<() => void> = [];

	constructor(now: () => number = Date.now) {
		this.#now = now;
	}

	#expireStale(): void {
		if (this.#holder && this.#now() - this.#holder.lastActivityAt > HOLDER_IDLE_EXPIRY_MS) {
			this.#holder = null;
			this.#wakeAll();
		}
	}

	#wakeAll(): void {
		const pending = this.#notify;
		this.#notify = [];
		for (const resolve of pending) resolve();
	}

	/** The current holder row, or null. Idle-expired holders read as free. */
	current(): ComputerHolderRecord | null {
		this.#expireStale();
		if (!this.#holder) return null;
		const { token: _token, ...record } = this.#holder;
		return record;
	}

	/** The waiter row for a bot currently queued behind the holder. */
	waiterFor(botId: string): ComputerHolderWaiter | null {
		this.#expireStale();
		const waiter = this.#waiters.get(botId);
		if (!waiter) return null;
		return this.#holder ? { ...waiter, appName: this.#holder.appName || waiter.appName } : waiter;
	}

	/** Refresh activity (and optionally the targeted app) for a live token. */
	touch(token: object, appName?: string): boolean {
		this.#expireStale();
		if (!this.#holder || this.#holder.token !== token) return false;
		this.#holder.lastActivityAt = this.#now();
		if (appName?.trim()) {
			this.#holder.appName = appName.trim();
			this.#holder.appKey = appName.trim().toLowerCase().replace(/\s+/g, "-");
		}
		return true;
	}

	/** Release a held token; stale tokens are no-ops. */
	release(token: object): boolean {
		if (!this.#holder || this.#holder.token !== token) return false;
		this.#holder = null;
		this.#wakeAll();
		return true;
	}

	/**
	 * Acquire the desktop for one bot/session. Resolves with the lease
	 * (release + the token activity touches present). Waits up to `waitMs`
	 * for a busy holder, then rejects naming the holder
	 * (`{name} is operating {app}`). Same-bot re-acquire refreshes the
	 * existing holder instead of queueing.
	 */
	async acquire(
		input: ComputerHolderAcquireInput,
		opts: { waitMs?: number; signal?: AbortSignal } = {},
	): Promise<{ token: object; release(): void }> {
		const waitMs = opts.waitMs ?? HOLDER_WAIT_MS;
		const deadline = this.#now() + waitMs;
		for (;;) {
			this.#expireStale();
			const holder = this.#holder;
			if (!holder || holder.botId === input.botId) {
				// Same-bot re-acquire rotates the token: the older lease's
				// release becomes a stale no-op instead of dropping the
				// holder out from under the newer run.
				const token = {};
				if (holder?.botId === input.botId) {
					holder.token = token;
					holder.lastActivityAt = this.#now();
					if (input.botName && holder.botName === holder.botId) holder.botName = input.botName;
					const task = sanitizeHolderTask(input.task);
					if (task) holder.task = task;
				} else {
					this.#holder = {
						botId: input.botId,
						botName: input.botName?.trim() || input.botId,
						appKey: "desktop",
						appName: "",
						task: sanitizeHolderTask(input.task),
						sinceTs: this.#now(),
						lastActivityAt: this.#now(),
						level: input.level ?? "",
						token,
					};
				}
				this.#waiters.delete(input.botId);
				return { token, release: () => this.release(token) };
			}
			if (opts.signal?.aborted) {
				this.#waiters.delete(input.botId);
				throw new ToolAbortError();
			}
			if (this.#now() >= deadline) {
				this.#waiters.delete(input.botId);
				const name = holder.botName || holder.botId;
				const app = holder.appName || "the desktop";
				throw new ToolError(`${name} is operating ${app} — computer is busy; retry in a moment`);
			}
			this.#waiters.set(input.botId, {
				botId: input.botId,
				botName: input.botName?.trim() || input.botId,
				forBotId: holder.botId,
				forName: holder.botName || holder.botId,
				appName: holder.appName,
				sinceTs: this.#now(),
			});
			await new Promise<void>(resolve => {
				const timer = setTimeout(resolve, 250);
				timer.unref?.();
				this.#notify.push(() => {
					clearTimeout(timer);
					resolve();
				});
				opts.signal?.addEventListener(
					"abort",
					() => {
						clearTimeout(timer);
						resolve();
					},
					{ once: true },
				);
			});
		}
	}
}

/** Process-wide holder registry shared by every computer supervisor. */
export const computerHolders = new ComputerHolderRegistry();
