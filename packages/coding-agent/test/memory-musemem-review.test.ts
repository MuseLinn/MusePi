import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { AssistantMessage, Model } from "@musepi/pi-ai";
import * as ai from "@musepi/pi-ai";
import { removeWithRetries } from "@musepi/pi-utils";
import { Settings } from "../src/config/settings";
import * as memories from "../src/memories";
import { enqueueMemoryConsolidation, getMemoryRoot } from "../src/memories";
import { readMemoryReviewState } from "../src/memories/review-state";
import { musememBackend } from "../src/memory-backend/musemem-backend";
import {
	createMusememReview,
	type MusememReview,
	type MusememReviewOptions,
	type MusememReviewSession,
} from "../src/memory-backend/musemem-review";
import type { AgentSession } from "../src/session/agent-session";

/**
 * Contract of the model-backed lesson review behind `enqueue()`:
 * change gating, single-flight, bounded model calls, snapshot validation,
 * merge safety, and tidy-before-model ordering. The model is the only thing
 * stubbed; the files, tidy, ledger, and state are the real implementations.
 */

const MODEL: Model = {
	provider: "openai",
	id: "test-model",
	name: "test-model",
	contextWindow: 32_000,
} as Model;

function reply(value: unknown): AssistantMessage {
	return {
		stopReason: "end_turn",
		content: [{ type: "text", text: JSON.stringify(value) }],
	} as unknown as AssistantMessage;
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function systemPromptOf(call: unknown[]): string {
	const context = call[1] as { systemPrompt?: string[] } | undefined;
	return context?.systemPrompt?.[0] ?? "";
}

function userListingOf(call: unknown[]): string {
	const context = call[1] as { messages?: Array<{ content?: unknown }> } | undefined;
	const content = context?.messages?.[0]?.content;
	return typeof content === "string" ? content : "";
}

async function waitFor(predicate: () => boolean, label: string): Promise<void> {
	const deadline = Date.now() + 2000;
	while (!predicate()) {
		if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
		await sleep(2);
	}
}

describe("musemem review pipeline", () => {
	let tmp: string;
	let agentDir: string;
	let cwd: string;
	let root: string;
	let learnedFile: string;

	beforeEach(async () => {
		tmp = await fs.mkdtemp(path.join(os.tmpdir(), "musemem-review-"));
		agentDir = path.join(tmp, "agent");
		cwd = path.join(tmp, "project");
		root = getMemoryRoot(agentDir, cwd);
		learnedFile = path.join(root, "learned.md");
	});

	afterEach(async () => {
		vi.restoreAllMocks();
		await removeWithRetries(tmp);
	});

	function makeSession(): MusememReviewSession {
		const settings = Settings.isolated({
			"memory.backend": "musemem",
			modelRoles: { tiny: "openai/test-model", smol: "openai/test-model" },
		} as never);
		return {
			settings,
			modelRegistry: {
				getAvailable: () => [MODEL],
				getApiKey: async () => "test-key",
				resolver: () => async () => "test-key",
			},
			sessionId: "test-session",
		} as unknown as MusememReviewSession;
	}

	function makeReview(options: MusememReviewOptions = {}): MusememReview {
		return createMusememReview(options);
	}

	async function seed(lines: string[]): Promise<void> {
		await fs.mkdir(root, { recursive: true });
		await fs.writeFile(learnedFile, `${lines.join("\n")}\n`, "utf8");
	}

	async function readLearned(): Promise<string> {
		return fs.readFile(learnedFile, "utf8");
	}

	/** Answer each pass with an empty verdict, recording the prompt per call. */
	function mockEmptyVerdicts() {
		const calls: unknown[][] = [];
		vi.spyOn(ai, "completeSimple").mockImplementation(async (...args: unknown[]) => {
			calls.push(args);
			const system = systemPromptOf(args);
			if (system.includes("Find pairs that contradict")) return reply({ drop: [] });
			if (system.includes("near-duplicates")) return reply({ merges: [] });
			return reply({ promote: [] });
		});
		return calls;
	}

	it("skips the three model passes when learned.md is unchanged since the last review", async () => {
		await seed(["- Lesson one", "- Lesson two", "- Lesson three", "- Lesson four"]);
		const session = makeSession();
		const calls = mockEmptyVerdicts();

		// Through the real backend seam, not only the factory: the default
		// pipeline must keep its state across separate enqueue calls.
		await musememBackend.enqueue(agentDir, cwd, session as unknown as AgentSession);
		expect(calls).toHaveLength(3);

		await musememBackend.enqueue(agentDir, cwd, session as unknown as AgentSession);
		expect(calls).toHaveLength(3);

		const state = await readMemoryReviewState(root);
		expect(state?.lastResult).toBe("skipped-unchanged");
		expect(state?.learnedHash).toBeTruthy();

		const status = await musememBackend.status?.({
			agentDir,
			cwd,
			session: { settings: session.settings } as unknown as AgentSession,
		});
		expect(status?.lastReview?.result).toBe("skipped-unchanged");
		expect(status?.lastReview?.reviewedAt).toBeGreaterThan(0);
	});

	it("does not record a reviewed fingerprint when enqueue has no session to run the model", async () => {
		await seed(["- Lesson one", "- Lesson two", "- Lesson three", "- Lesson four"]);
		const calls = mockEmptyVerdicts();

		// `/memory enqueue` / the RPC call the backend without a session.
		await musememBackend.enqueue(agentDir, cwd);
		expect(calls).toHaveLength(0);
		expect(await readMemoryReviewState(root)).toBeUndefined();

		// The next session-backed review still has work to do.
		await musememBackend.enqueue(agentDir, cwd, makeSession() as unknown as AgentSession);
		expect(calls).toHaveLength(3);
	});

	it("runs the model again after learned.md changes", async () => {
		await seed(["- Lesson one", "- Lesson two", "- Lesson three", "- Lesson four"]);
		const review = makeReview();
		const session = makeSession();
		const calls = mockEmptyVerdicts();

		await review.enqueue(agentDir, cwd, session);
		expect(calls).toHaveLength(3);

		const current = await readLearned();
		await fs.writeFile(learnedFile, `- A fresh lesson\n${current}`, "utf8");
		await review.enqueue(agentDir, cwd, session);
		expect(calls).toHaveLength(6);

		const state = await readMemoryReviewState(root);
		expect(state?.lastResult).toBe("ok");
	});

	it("runs one pipeline when two enqueues race for the same memory root", async () => {
		await seed(["- Lesson one", "- Lesson two", "- Lesson three", "- Lesson four"]);
		const session = makeSession();
		let releaseModel: () => void = () => {};
		const modelGate = new Promise<void>(resolve => {
			releaseModel = resolve;
		});
		let tidyCalls = 0;
		const review = makeReview({
			tidy: async (dir, project) => {
				tidyCalls++;
				return enqueueMemoryConsolidation(dir, project);
			},
		});
		const calls: unknown[][] = [];
		vi.spyOn(ai, "completeSimple").mockImplementation(async (...args: unknown[]) => {
			calls.push(args);
			await modelGate;
			const system = systemPromptOf(args);
			if (system.includes("Find pairs that contradict")) return reply({ drop: [] });
			if (system.includes("near-duplicates")) return reply({ merges: [] });
			return reply({ promote: [] });
		});

		const first = review.enqueue(agentDir, cwd, session);
		await waitFor(() => calls.length === 1, "the first model call");
		const second = review.enqueue(agentDir, cwd, session);
		releaseModel();
		await Promise.all([first, second]);

		expect(tidyCalls).toBe(1);
		expect(calls).toHaveLength(3);
	});

	it("abandons a timed-out model call without writing, then retries after the backoff", async () => {
		await seed(["- Lesson one", "- Lesson two", "- Lesson three", "- Lesson four"]);
		const session = makeSession();
		let clock = 1_000_000;
		const review = makeReview({ modelTimeoutMs: 30, failureBackoffMs: 500, now: () => clock });
		let calls = 0;
		const spy = vi.spyOn(ai, "completeSimple").mockImplementation(() => {
			calls++;
			if (calls === 1) return new Promise<AssistantMessage>(() => {});
			const system = systemPromptOf(spy.mock.calls[calls - 1]!);
			if (system.includes("Find pairs that contradict")) return Promise.resolve(reply({ drop: [] }));
			if (system.includes("near-duplicates")) return Promise.resolve(reply({ merges: [] }));
			return Promise.resolve(reply({ promote: [] }));
		});

		const before = await readLearned();
		await review.enqueue(agentDir, cwd, session);
		expect(calls).toBe(1);
		expect(await readLearned()).toBe(before);
		const timedOut = await readMemoryReviewState(root);
		expect(timedOut?.lastResult).toBe("timeout");
		expect(timedOut?.lastError).toContain("timed out");
		expect(timedOut?.retryAt).toBe(clock + 500);

		// Still inside the backoff window: no model call, not even a tidy-triggered one.
		clock += 100;
		await review.enqueue(agentDir, cwd, session);
		expect(calls).toBe(1);

		// Backoff elapsed: the whole pipeline runs again and succeeds.
		clock += 401;
		await review.enqueue(agentDir, cwd, session);
		expect(calls).toBe(4);
		const recovered = await readMemoryReviewState(root);
		expect(recovered?.lastResult).toBe("ok");
		expect(recovered?.retryAt).toBeUndefined();
	});

	it("keeps the dropped rows when the merge keeper rewrite fails", async () => {
		// Ten lines keep the merge parser's 20% touch cap at two rows so the
		// keep+drop group is admissible.
		await seed([
			"- Deploy on Fridays is banned",
			"- Never deploy on Fridays",
			"- Keep the staging URL pinned",
			...Array.from({ length: 7 }, (_, i) => `- Distinct lesson ${i}`),
		]);
		const session = makeSession();
		const review = makeReview();
		vi.spyOn(ai, "completeSimple").mockImplementation(async (...args: unknown[]) => {
			const system = systemPromptOf(args);
			if (system.includes("Find pairs that contradict")) return reply({ drop: [] });
			if (system.includes("near-duplicates")) {
				return reply({ merges: [{ keep: 0, drop: [1], merged: "Deploying on Fridays is banned" }] });
			}
			return reply({ promote: [] });
		});
		const replaceSpy = vi.spyOn(memories, "replaceLearnedLine").mockResolvedValue(false);

		await review.enqueue(agentDir, cwd, session);
		expect(replaceSpy).toHaveBeenCalledTimes(1);
		const text = await readLearned();
		expect(text).toContain("- Deploy on Fridays is banned");
		expect(text).toContain("- Never deploy on Fridays");
		expect(text).not.toContain("Deploying on Fridays is banned");
	});

	it("applies a merge when the keeper rewrite succeeds", async () => {
		await seed([
			"- Deploy on Fridays is banned",
			"- Never deploy on Fridays",
			"- Keep the staging URL pinned",
			...Array.from({ length: 7 }, (_, i) => `- Distinct lesson ${i}`),
		]);
		const session = makeSession();
		const review = makeReview();
		vi.spyOn(ai, "completeSimple").mockImplementation(async (...args: unknown[]) => {
			const system = systemPromptOf(args);
			if (system.includes("Find pairs that contradict")) return reply({ drop: [] });
			if (system.includes("near-duplicates")) {
				return reply({ merges: [{ keep: 0, drop: [1], merged: "Deploying on Fridays is banned" }] });
			}
			return reply({ promote: [] });
		});

		await review.enqueue(agentDir, cwd, session);
		const text = await readLearned();
		expect(text).toContain("- Deploying on Fridays is banned");
		expect(text).not.toContain("- Never deploy on Fridays");
		expect(text).toContain("- Keep the staging URL pinned");
	});

	it("waits for the mechanical tidy before the model passes read learned.md", async () => {
		await seed(["- Deploy on Fridays.", "- deploy on fridays", "- Use bun for tests", "- Prefer small PRs"]);
		const session = makeSession();
		const review = makeReview();
		const listings: string[] = [];
		const seenAtModel: string[] = [];
		vi.spyOn(ai, "completeSimple").mockImplementation(async (...args: unknown[]) => {
			listings.push(userListingOf(args));
			seenAtModel.push(await readLearned());
			const system = systemPromptOf(args);
			if (system.includes("Find pairs that contradict")) return reply({ drop: [] });
			if (system.includes("near-duplicates")) return reply({ merges: [] });
			return reply({ promote: [] });
		});

		await review.enqueue(agentDir, cwd, session);
		// The duplicate was removed by tidy before the first judge saw the file.
		expect(listings[0]).not.toContain("deploy on fridays");
		expect(listings[0]).toContain("[2] - Prefer small PRs");
		expect(listings[0]).not.toContain("[3]");
		expect(seenAtModel[0]).toBe(await readLearned());
	});

	it("discards a verdict when learned.md changes while the model is running", async () => {
		await seed(["- Lesson one", "- Lesson two"]);
		const session = makeSession();
		let clock = 2_000_000;
		const review = makeReview({ failureBackoffMs: 100, now: () => clock });
		let calls = 0;
		vi.spyOn(ai, "completeSimple").mockImplementation(async () => {
			calls++;
			if (calls === 1) {
				// A concurrent learn lands mid-review; the stale verdict would drop
				// the older row of the two lessons the model actually saw.
				const current = await readLearned();
				await fs.writeFile(learnedFile, `- A concurrent lesson\n${current}`, "utf8");
				return reply({ drop: [1] });
			}
			return reply({ drop: [], merges: [], promote: [] });
		});

		await review.enqueue(agentDir, cwd, session);
		expect(calls).toBe(1);
		const afterRace = await readLearned();
		expect(afterRace).toContain("- Lesson one");
		expect(afterRace).toContain("- Lesson two");
		expect(afterRace).toContain("- A concurrent lesson");
		const failed = await readMemoryReviewState(root);
		expect(failed?.lastResult).toBe("error");
		expect(failed?.lastError).toContain("changed");

		clock += 101;
		await review.enqueue(agentDir, cwd, session);
		expect(calls).toBeGreaterThan(1);
		expect((await readMemoryReviewState(root))?.lastResult).toBe("ok");
	});
});
