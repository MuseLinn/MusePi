/**
 * Regression: a peer that received `agent_start` over the wire but missed
 * the matching `agent_end` across a reconnect must close its UI state when
 * the next host `state` frame reports the session idle. Without this, the
 * per-session `time_spent` meter (`#activeStartedAt`) and the `Working…`
 * loader linger after the host has yielded, so `time_spent` ticks forever
 * and the spinner never stops.
 *
 * The `state`-frame reconciler runs inside `CollabPeerLink.#applyFrame`,
 * which is private — exercising it through the full host/relay/welcome
 * train is heavyweight. The host-idle close logic is therefore extracted
 * as {@link reconcilePeerIdleHostState}; this test drives it directly.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, type Mock, mock, vi } from "bun:test";
import {
	clearPeerTransientStatus,
	type PeerIdleReconcilerCtx,
	type PeerSnapshotActivityReconcilerCtx,
	reconcilePeerIdleHostState,
	reconcilePeerSnapshotHostState,
} from "@musepi/pi-coding-agent/collab/peer";
import { resetSettingsForTest, Settings } from "@musepi/pi-coding-agent/config/settings";
import { StatusLineComponent } from "@musepi/pi-coding-agent/modes/components/status-line";

beforeAll(async () => {
	resetSettingsForTest();
	await Settings.init({ inMemory: true });
});

afterAll(() => {
	resetSettingsForTest();
});

afterEach(() => {
	vi.restoreAllMocks();
});

interface Fixture {
	ctx: PeerIdleReconcilerCtx;
	markActivityEnd: Mock<() => void>;
	loaderStop: Mock<() => void>;
	visibleChildren: object[];
}

function makeCtx(hasLoader: boolean): Fixture {
	const markActivityEnd: Mock<() => void> = mock(() => {});
	const loaderStop: Mock<() => void> = mock(() => {});
	const loader = { stop: loaderStop };
	const visibleChildren: object[] = hasLoader ? [loader] : [];
	const ctx: PeerIdleReconcilerCtx = {
		statusLine: { markActivityEnd },
		statusContainer: { disposeChildren: () => visibleChildren.splice(0) },
		loadingAnimation: hasLoader ? loader : undefined,
	};
	return { ctx, markActivityEnd, loaderStop, visibleChildren };
}

function makeSession(): ConstructorParameters<typeof StatusLineComponent>[0] {
	return {
		state: { messages: [], model: undefined },
		messages: [],
		systemPrompt: [],
		agent: { state: { tools: [] } },
		skills: [],
		isStreaming: false,
		isAutoThinking: false,
		autoResolvedThinkingLevel: () => undefined,
		isFastModeActive: () => false,
		isFastModeEnabled: () => false,
		getGoalModeState: () => null,
		getAsyncJobSnapshot: () => ({ running: [] }),
		modelRegistry: { isUsingOAuth: () => false },
		sessionFile: "/tmp/collab-peer-idle.jsonl",
		sessionManager: {
			getSessionName: () => "collab peer idle test",
			getUsageStatistics: () => ({
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 0,
				orchestrationInput: 0,
				orchestrationOutput: 0,
				orchestrationCacheRead: 0,
				premiumRequests: 0,
				cost: 0,
			}),
		},
	} as unknown as ConstructorParameters<typeof StatusLineComponent>[0];
}

describe("reconcilePeerIdleHostState", () => {
	it("closes the active-time window and stops the loader when the host reports idle", () => {
		const { ctx, markActivityEnd, loaderStop, visibleChildren } = makeCtx(true);
		reconcilePeerIdleHostState(ctx, false);
		expect(markActivityEnd).toHaveBeenCalledTimes(1);
		expect(loaderStop).toHaveBeenCalledTimes(1);
		// Loader is cleared so a second reconciliation does not re-stop it.
		expect(ctx.loadingAnimation).toBeUndefined();
		expect(visibleChildren).toEqual([]);
	});

	it("is a no-op while the host is still streaming so live turns keep the meter open", () => {
		const { ctx, markActivityEnd, loaderStop } = makeCtx(true);
		reconcilePeerIdleHostState(ctx, true);
		expect(markActivityEnd).not.toHaveBeenCalled();
		expect(loaderStop).not.toHaveBeenCalled();
		expect(ctx.loadingAnimation).toBeDefined();
	});

	it("still closes the active window when no loader is present so the meter stops independently", () => {
		// The `time_spent` leak (#3681 review follow-up) does not require a
		// live loader: a state frame can arrive after the loader is already
		// stopped while the meter is still open.
		const { ctx, markActivityEnd } = makeCtx(false);
		reconcilePeerIdleHostState(ctx, false);
		expect(markActivityEnd).toHaveBeenCalledTimes(1);
	});

	it("can run twice in a row without double-stopping the loader", () => {
		// markActivityEnd is idempotent on the StatusLineComponent side, but
		// the loader is cleared after the first close so a stale state frame
		// arriving later does not call `.stop()` on a disposed loader.
		const { ctx, loaderStop } = makeCtx(true);
		reconcilePeerIdleHostState(ctx, false);
		reconcilePeerIdleHostState(ctx, false);
		expect(loaderStop).toHaveBeenCalledTimes(1);
	});
});

describe("reconcilePeerSnapshotHostState", () => {
	it("stops the active meter when an idle welcome snapshot finalizes after reconnect", () => {
		const statusLine = new StatusLineComponent(makeSession());
		let now = 10_000_000;
		vi.spyOn(Date, "now").mockImplementation(() => now);
		statusLine.markActivityStart();
		now += 5_000;
		expect(statusLine.getActiveMs()).toBe(5_000);

		const ensureLoadingAnimation = mock(() => {});
		const ctx: PeerSnapshotActivityReconcilerCtx = {
			statusLine,
			statusContainer: { disposeChildren: () => {} },
			loadingAnimation: undefined,
			ensureLoadingAnimation,
			autoCompactionLoader: undefined,
			retryLoader: undefined,
		};
		reconcilePeerSnapshotHostState(ctx, false);
		const stoppedAt = statusLine.getActiveMs();
		now += 60_000;
		expect(statusLine.getActiveMs()).toBe(stoppedAt);
		expect(ensureLoadingAnimation).not.toHaveBeenCalled();
	});

	it("starts the working loader for a streaming snapshot when no maintenance loader is active", () => {
		// Regression (F4): a peer that missed the earlier `agent_start` — most
		// often a reconnect dropped it mid-stream — showed no spinner while the
		// host kept working, so the loader vanished mid-turn. The host builds
		// its `state` frame at fire time, so `isStreaming` is never stale here.
		const statusLine = new StatusLineComponent(makeSession());
		const markActivityStart = vi.spyOn(statusLine, "markActivityStart");
		const ensureLoadingAnimation = mock(() => {});
		const ctx: PeerSnapshotActivityReconcilerCtx = {
			statusLine,
			statusContainer: { disposeChildren: () => {} },
			loadingAnimation: undefined,
			ensureLoadingAnimation,
			autoCompactionLoader: undefined,
			retryLoader: undefined,
		};
		reconcilePeerSnapshotHostState(ctx, true);
		expect(markActivityStart).toHaveBeenCalledTimes(1);
		expect(ensureLoadingAnimation).toHaveBeenCalledTimes(1);
	});

	it("restores an owned working loader when a streaming resync clears a maintenance loader", () => {
		const staleStop = mock(() => {});
		const visibleChildren: object[] = [];
		const staleMaintenanceLoader = { stop: staleStop };
		visibleChildren.push(staleMaintenanceLoader);
		const workingLoader = { stop: mock(() => {}) };
		const ensureLoadingAnimation = mock(() => {
			ctx.loadingAnimation = workingLoader;
			visibleChildren.push(workingLoader);
		});
		const ctx: PeerSnapshotActivityReconcilerCtx & { statusContainer: { clear: () => void } } = {
			statusLine: new StatusLineComponent(makeSession()),
			statusContainer: {
				clear: () => visibleChildren.splice(0),
				disposeChildren: () => visibleChildren.splice(0),
			},
			loadingAnimation: undefined,
			ensureLoadingAnimation,
			autoCompactionLoader:
				staleMaintenanceLoader as unknown as PeerSnapshotActivityReconcilerCtx["autoCompactionLoader"],
			retryLoader: undefined,
		};

		clearPeerTransientStatus(ctx);
		reconcilePeerSnapshotHostState(ctx, true);

		expect(staleStop).toHaveBeenCalledTimes(1);
		expect(ctx.autoCompactionLoader).toBeUndefined();
		expect(ctx.retryLoader).toBeUndefined();
		expect(ensureLoadingAnimation).toHaveBeenCalledTimes(1);
		expect(visibleChildren).toEqual([workingLoader]);
	});

	it("does not start the working loader while a retry loader owns the status area", () => {
		const ensureLoadingAnimation = mock(() => {});
		const ctx: PeerSnapshotActivityReconcilerCtx = {
			statusLine: new StatusLineComponent(makeSession()),
			statusContainer: { disposeChildren: () => {} },
			loadingAnimation: undefined,
			ensureLoadingAnimation,
			autoCompactionLoader: undefined,
			retryLoader: {} as PeerSnapshotActivityReconcilerCtx["retryLoader"],
		};
		reconcilePeerSnapshotHostState(ctx, true);
		expect(ensureLoadingAnimation).not.toHaveBeenCalled();
	});

	it("does not start the working loader while an auto-compaction loader owns the status area", () => {
		const ensureLoadingAnimation = mock(() => {});
		const ctx: PeerSnapshotActivityReconcilerCtx = {
			statusLine: new StatusLineComponent(makeSession()),
			statusContainer: { disposeChildren: () => {} },
			loadingAnimation: undefined,
			ensureLoadingAnimation,
			autoCompactionLoader: {} as PeerSnapshotActivityReconcilerCtx["autoCompactionLoader"],
			retryLoader: undefined,
		};
		reconcilePeerSnapshotHostState(ctx, true);
		expect(ensureLoadingAnimation).not.toHaveBeenCalled();
	});
});
