/**
 * The after-idle memory review's timing.
 *
 * This is the piece most likely to misbehave in a way nobody notices: a review
 * that runs five times for five turns still "works", it just reads and rewrites
 * the memory files five times in the middle of a conversation. So the assertions
 * are about COUNTS and ORDER, not about the review's output.
 */
import { describe, expect, test } from "bun:test";
import { MemoryReviewScheduler } from "../../src/memories/review-scheduler";

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function waitFor(predicate: () => boolean, label: string): Promise<void> {
	const deadline = Date.now() + 2000;
	while (!predicate()) {
		if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
		await sleep(2);
	}
}

/** A gate that records how many times it ran. */
function counter(key = "ws") {
	const runs: number[] = [];
	return {
		runs,
		gate: {
			key,
			run: async () => {
				runs.push(Date.now());
			},
		},
	};
}

describe("MemoryReviewScheduler", () => {
	test("a turn arms one review", async () => {
		const scheduler = new MemoryReviewScheduler({ delayMs: 10 });
		const { runs, gate } = counter();
		scheduler.schedule(gate);
		expect(runs).toHaveLength(0);
		await sleep(40);
		expect(runs).toHaveLength(1);
		scheduler.dispose();
	});

	test("five turns in a row produce ONE review — the coalescing this exists for", async () => {
		const scheduler = new MemoryReviewScheduler({ delayMs: 20 });
		const { runs, gate } = counter();
		for (let turn = 0; turn < 5; turn++) {
			scheduler.schedule(gate);
			await sleep(2);
		}
		await sleep(60);
		expect(runs).toHaveLength(1);
		scheduler.dispose();
	});

	test("each turn pushes the review later — the delay measures quiet, not the first turn", async () => {
		const scheduler = new MemoryReviewScheduler({ delayMs: 30 });
		const { runs, gate } = counter();
		scheduler.schedule(gate);
		await sleep(20);
		// Re-arming before the deadline must restart the window, or a chatty
		// conversation would be reviewed mid-sentence.
		scheduler.schedule(gate);
		await sleep(20);
		expect(runs).toHaveLength(0);
		await sleep(40);
		expect(runs).toHaveLength(1);
		scheduler.dispose();
	});

	test("a review in flight absorbs the next turn instead of stacking", async () => {
		const scheduler = new MemoryReviewScheduler({ delayMs: 10 });
		let running = 0;
		let release: () => void = () => {};
		const gate = {
			key: "ws",
			run: async () => {
				running++;
				await new Promise<void>(resolve => {
					release = resolve;
				});
				running--;
			},
		};
		scheduler.schedule(gate);
		await waitFor(() => running === 1, "the first review to start");
		// A turn lands while the review is still going.
		scheduler.schedule(gate);
		await sleep(30);
		// Still one: a second would fold the same window twice.
		expect(running).toBe(1);
		release();
		await waitFor(() => running === 1, "the follow-up review for writes that landed mid-run");
		release();
		scheduler.dispose();
	});

	test("a review that outlives timeoutMs is reported and releases its key", async () => {
		const errors: string[] = [];
		const scheduler = new MemoryReviewScheduler({
			delayMs: 5,
			timeoutMs: 30,
			onError: (key, error) => errors.push(`${key}:${String(error)}`),
		});
		let release: () => void = () => {};
		scheduler.schedule({
			key: "ws",
			run: () => new Promise<void>(resolve => (release = resolve)),
		});
		await waitFor(() => errors.length === 1, "the timeout error");
		expect(errors[0]).toContain("ws:");
		expect(errors[0]).toContain("timed out");
		// The key is no longer marked running: a later review for it still runs.
		const { runs, gate } = counter();
		scheduler.schedule(gate);
		await waitFor(() => runs.length === 1, "the review after the timeout");
		release();
		scheduler.dispose();
	});

	test("two workspaces do not share a timer", async () => {
		const scheduler = new MemoryReviewScheduler({ delayMs: 10 });
		const a = counter("ws-a");
		const b = counter("ws-b");
		scheduler.schedule(a.gate);
		scheduler.schedule(b.gate);
		await sleep(40);
		expect(a.runs).toHaveLength(1);
		expect(b.runs).toHaveLength(1);
		scheduler.dispose();
	});

	test("cancel drops a pending review", async () => {
		const scheduler = new MemoryReviewScheduler({ delayMs: 20 });
		const { runs, gate } = counter();
		scheduler.schedule(gate);
		scheduler.cancel("ws");
		await sleep(50);
		expect(runs).toHaveLength(0);
		scheduler.dispose();
	});

	test("a throwing review is reported, not rethrown into the turn", async () => {
		const errors: string[] = [];
		const scheduler = new MemoryReviewScheduler({
			delayMs: 5,
			onError: (key, error) => errors.push(`${key}:${String(error)}`),
		});
		scheduler.schedule({
			key: "ws",
			run: async () => {
				throw new Error("boom");
			},
		});
		await sleep(40);
		expect(errors).toEqual(["ws:Error: boom"]);
		scheduler.dispose();
	});

	test("dispose stops a pending review", async () => {
		const scheduler = new MemoryReviewScheduler({ delayMs: 20 });
		const { runs, gate } = counter();
		scheduler.schedule(gate);
		scheduler.dispose();
		await sleep(50);
		expect(runs).toHaveLength(0);
	});
});
