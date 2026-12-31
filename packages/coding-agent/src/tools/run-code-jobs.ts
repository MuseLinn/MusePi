/**
 * Per-session background script registry for `run_code` + `wait_for_script`.
 *
 * Scoped via WeakMap<ToolSession, RunCodeJobRegistry> so sessions never leak
 * jobs across each other and dead sessions garbage-collect automatically.
 */

import { registerEvalOwnerDisposer } from "../eval/js/context-manager";
import type { EvalStatusEvent } from "../eval/types";
import type { ToolSession } from "./contract";
import type { RunCodeSubCallRecord } from "./run-code";
import { ToolAbortError, ToolError } from "./tool-errors";

export type RunCodeJobStatus = "running" | "done" | "error" | "killed";

export interface RunCodeJobProgressPatch {
	statusEvents?: EvalStatusEvent[];
	totalStatusEvents?: number;
	subCalls?: RunCodeSubCallRecord[];
	totalSubCalls?: number;
	droppedSubCalls?: number;
	outputLogPath?: string;
}

export interface RunCodeJobSettleInput extends RunCodeJobProgressPatch {
	status: Exclude<RunCodeJobStatus, "running">;
	output: string;
	exitCode?: number;
	error?: string;
	truncated?: boolean;
	totalCodePoints?: number;
}

export interface RunCodeJobSnapshot {
	scriptId: string;
	status: RunCodeJobStatus;
	durationMs: number;
	output: string;
	outputLogPath?: string;
	exitCode?: number;
	error?: string;
	title?: string;
	truncated?: boolean;
	totalCodePoints?: number;
	statusEvents?: EvalStatusEvent[];
	totalStatusEvents?: number;
	subCalls?: RunCodeSubCallRecord[];
	totalSubCalls?: number;
	droppedSubCalls?: number;
}

interface RunCodeJobRecord {
	scriptId: string;
	title?: string;
	status: RunCodeJobStatus;
	startedAt: number;
	finishedAt?: number;
	controller: AbortController;
	output: string;
	outputLogPath?: string;
	exitCode?: number;
	error?: string;
	truncated?: boolean;
	totalCodePoints?: number;
	statusEvents?: EvalStatusEvent[];
	totalStatusEvents?: number;
	subCalls?: RunCodeSubCallRecord[];
	totalSubCalls?: number;
	droppedSubCalls?: number;
	donePromise: Promise<RunCodeJobSnapshot>;
	resolveDone: (snapshot: RunCodeJobSnapshot) => void;
	settled: boolean;
}

export interface RunCodeJobHandle {
	readonly scriptId: string;
	readonly signal: AbortSignal;
	readonly startedAt: number;
	update(patch: RunCodeJobProgressPatch): void;
	settle(input: RunCodeJobSettleInput): RunCodeJobSnapshot;
	isKilled(): boolean;
}

const MAX_FINISHED_JOBS = 64;
const MAX_SET_TIMEOUT_MS = 2_147_483_647;

function snapshotOf(job: RunCodeJobRecord): RunCodeJobSnapshot {
	const durationMs = Math.max(0, (job.finishedAt ?? Date.now()) - job.startedAt);
	return {
		scriptId: job.scriptId,
		status: job.status,
		durationMs,
		output: job.output,
		...(job.outputLogPath ? { outputLogPath: job.outputLogPath } : {}),
		...(job.exitCode !== undefined ? { exitCode: job.exitCode } : {}),
		...(job.error !== undefined ? { error: job.error } : {}),
		...(job.title !== undefined ? { title: job.title } : {}),
		...(job.truncated ? { truncated: job.truncated } : {}),
		...(job.totalCodePoints !== undefined ? { totalCodePoints: job.totalCodePoints } : {}),
		...(job.statusEvents && job.statusEvents.length > 0 ? { statusEvents: job.statusEvents } : {}),
		...(job.totalStatusEvents !== undefined ? { totalStatusEvents: job.totalStatusEvents } : {}),
		...(job.subCalls && job.subCalls.length > 0 ? { subCalls: job.subCalls } : {}),
		...(job.totalSubCalls !== undefined ? { totalSubCalls: job.totalSubCalls } : {}),
		...(job.droppedSubCalls !== undefined && job.droppedSubCalls > 0 ? { droppedSubCalls: job.droppedSubCalls } : {}),
	};
}

export class RunCodeJobRegistry {
	#jobs = new Map<string, RunCodeJobRecord>();

	register(options: { scriptId?: string; title?: string } = {}): RunCodeJobHandle {
		const scriptId = options.scriptId ?? `sc-${crypto.randomUUID().slice(0, 12)}`;
		const { promise: donePromise, resolve: resolveDone } = Promise.withResolvers<RunCodeJobSnapshot>();
		const job: RunCodeJobRecord = {
			scriptId,
			title: options.title,
			status: "running",
			startedAt: Date.now(),
			controller: new AbortController(),
			output: "",
			donePromise,
			resolveDone,
			settled: false,
		};
		this.#jobs.set(scriptId, job);
		this.#pruneFinished();

		return {
			scriptId,
			signal: job.controller.signal,
			startedAt: job.startedAt,
			update: patch => {
				if (job.settled) return;
				this.#applyPatch(job, patch);
			},
			settle: input => {
				if (job.settled) {
					if (job.status === "killed" && input.output && !job.output) {
						this.#applyPatch(job, input);
						job.output = input.output;
						if (input.outputLogPath) job.outputLogPath = input.outputLogPath;
					}
					return snapshotOf(job);
				}
				this.#applyPatch(job, input);
				job.status = input.status;
				job.output = input.output;
				job.exitCode = input.exitCode;
				job.error = input.error;
				job.truncated = input.truncated;
				job.totalCodePoints = input.totalCodePoints;
				job.finishedAt = Date.now();
				job.settled = true;
				const snap = snapshotOf(job);
				job.resolveDone(snap);
				this.#pruneFinished();
				return snap;
			},
			isKilled: () => job.status === "killed",
		};
	}

	resolve(scriptIdOrPrefix: string): RunCodeJobRecord {
		const needle = scriptIdOrPrefix.trim();
		if (!needle) {
			throw new ToolError("scriptId must not be empty.");
		}
		const exact = this.#jobs.get(needle);
		if (exact) return exact;
		const matches: RunCodeJobRecord[] = [];
		for (const job of this.#jobs.values()) {
			if (job.scriptId.startsWith(needle)) matches.push(job);
		}
		if (matches.length === 0) {
			throw new ToolError(`No background script found matching "${needle}".`);
		}
		if (matches.length > 1) {
			const ids = matches.map(item => item.scriptId).join(", ");
			throw new ToolError(`Ambiguous scriptId prefix "${needle}" matches multiple scripts: ${ids}.`);
		}
		return matches[0]!;
	}

	status(scriptIdOrPrefix: string): RunCodeJobSnapshot {
		return snapshotOf(this.resolve(scriptIdOrPrefix));
	}

	async wait(scriptIdOrPrefix: string, timeoutMs: number, signal?: AbortSignal): Promise<RunCodeJobSnapshot> {
		const job = this.resolve(scriptIdOrPrefix);
		if (job.settled) return snapshotOf(job);
		if (signal?.aborted) throw new ToolAbortError();

		const { promise: waiter, resolve, reject } = Promise.withResolvers<RunCodeJobSnapshot>();
		let settled = false;
		let timer: NodeJS.Timeout | undefined;
		const cleanup = (): void => {
			if (timer) {
				clearTimeout(timer);
				timer = undefined;
			}
			signal?.removeEventListener("abort", onAbort);
		};
		const onAbort = (): void => {
			if (settled) return;
			settled = true;
			cleanup();
			reject(new ToolAbortError());
		};
		signal?.addEventListener("abort", onAbort, { once: true });
		if (timeoutMs > 0) {
			const safeTimeoutMs = Math.min(timeoutMs, MAX_SET_TIMEOUT_MS);
			timer = setTimeout(() => {
				if (settled) return;
				settled = true;
				cleanup();
				resolve(snapshotOf(job));
			}, safeTimeoutMs);
			timer.unref?.();
		}
		void job.donePromise.then(snap => {
			if (settled) return;
			settled = true;
			cleanup();
			resolve(snap);
		});
		return await waiter;
	}

	kill(scriptIdOrPrefix: string): RunCodeJobSnapshot {
		const job = this.resolve(scriptIdOrPrefix);
		if (job.settled) return snapshotOf(job);
		job.status = "killed";
		job.error = "Script killed by wait_for_script.";
		job.finishedAt = Date.now();
		job.settled = true;
		job.controller.abort(new ToolAbortError("Script killed by wait_for_script."));
		const snap = snapshotOf(job);
		job.resolveDone(snap);
		this.#pruneFinished();
		return snap;
	}

	hasRunning(): boolean {
		for (const job of this.#jobs.values()) {
			if (!job.settled) return true;
		}
		return false;
	}

	dispose(): void {
		for (const job of this.#jobs.values()) {
			if (!job.settled) {
				job.status = "killed";
				job.error = "Session disposed.";
				job.finishedAt = Date.now();
				job.settled = true;
				job.controller.abort(new ToolAbortError("Session disposed."));
				job.resolveDone(snapshotOf(job));
			}
		}
		this.#jobs.clear();
	}

	#applyPatch(job: RunCodeJobRecord, patch: RunCodeJobProgressPatch): void {
		if (patch.statusEvents !== undefined) job.statusEvents = patch.statusEvents;
		if (patch.totalStatusEvents !== undefined) job.totalStatusEvents = patch.totalStatusEvents;
		if (patch.subCalls !== undefined) job.subCalls = patch.subCalls;
		if (patch.totalSubCalls !== undefined) job.totalSubCalls = patch.totalSubCalls;
		if (patch.droppedSubCalls !== undefined) job.droppedSubCalls = patch.droppedSubCalls;
		if (patch.outputLogPath !== undefined) job.outputLogPath = patch.outputLogPath;
	}

	#pruneFinished(): void {
		const finished: RunCodeJobRecord[] = [];
		for (const job of this.#jobs.values()) {
			if (job.settled) finished.push(job);
		}
		if (finished.length <= MAX_FINISHED_JOBS) return;
		finished.sort((a, b) => (a.finishedAt ?? a.startedAt) - (b.finishedAt ?? b.startedAt));
		const removeCount = finished.length - MAX_FINISHED_JOBS;
		for (let i = 0; i < removeCount; i++) {
			this.#jobs.delete(finished[i]!.scriptId);
		}
	}
}

const sessionRegistries = new WeakMap<ToolSession, RunCodeJobRegistry>();
const sessionDisposers = new WeakMap<ToolSession, () => void>();

export function getRunCodeJobRegistry(session: ToolSession): RunCodeJobRegistry {
	let registry = sessionRegistries.get(session);
	if (!registry) {
		registry = new RunCodeJobRegistry();
		sessionRegistries.set(session, registry);
		const ownerId = session.getEvalKernelOwnerId?.();
		if (ownerId) {
			const weakRegistry = new WeakRef(registry);
			const unregister = registerEvalOwnerDisposer(ownerId, () => {
				weakRegistry.deref()?.dispose();
			});
			sessionDisposers.set(session, unregister);
		}
	}
	return registry;
}

export function sessionHasRunningRunCodeJobs(session: object): boolean {
	return sessionRegistries.get(session as ToolSession)?.hasRunning() ?? false;
}

export function disposeRunCodeJobs(session: ToolSession): void {
	const unregister = sessionDisposers.get(session);
	if (unregister) {
		unregister();
		sessionDisposers.delete(session);
	}
	const registry = sessionRegistries.get(session);
	if (!registry) return;
	registry.dispose();
	sessionRegistries.delete(session);
}
