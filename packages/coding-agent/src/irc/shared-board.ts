/**
 * Persistent append-only Shared Coordination Board for multi-agent swarms.
 *
 * Layered alongside `IrcBus` to fill the gap left by in-memory point-to-point
 * mailboxes: agents can post tasks with optional dependencies, atomically claim
 * open work without double-claiming, publish findings/decisions/blockers, and
 * recover the full board state from its JSONL log across process restarts.
 */

import * as fs from "node:fs/promises";
import * as path from "node:path";
import { isEnoent, logger, Snowflake } from "@musepi/pi-utils";

export type BoardTaskStatus = "open" | "claimed" | "done" | "blocked" | "cancelled";

export type BoardNoteKind = "broadcast" | "finding" | "decision" | "blocker";

export interface BoardTask {
	readonly id: string;
	readonly title: string;
	readonly description?: string;
	readonly status: BoardTaskStatus;
	readonly owner?: string;
	readonly createdBy: string;
	readonly createdAt: number;
	readonly updatedAt: number;
	readonly tags?: readonly string[];
	readonly dependsOn?: readonly string[];
	readonly result?: string;
	readonly version: number;
}

export interface BoardNote {
	readonly id: string;
	readonly author: string;
	readonly kind: BoardNoteKind;
	readonly body: string;
	readonly ts: number;
	readonly taskId?: string;
}

export type BoardEvent =
	| {
			readonly seq: number;
			readonly ts: number;
			readonly type: "task.create";
			readonly task: BoardTask;
	  }
	| {
			readonly seq: number;
			readonly ts: number;
			readonly type: "task.claim";
			readonly taskId: string;
			readonly owner: string;
			readonly version: number;
	  }
	| {
			readonly seq: number;
			readonly ts: number;
			readonly type: "task.release";
			readonly taskId: string;
			readonly actor: string;
			readonly version: number;
	  }
	| {
			readonly seq: number;
			readonly ts: number;
			readonly type: "task.update";
			readonly taskId: string;
			readonly actor: string;
			readonly patch: {
				readonly status?: BoardTaskStatus;
				readonly result?: string;
				readonly description?: string;
				readonly tags?: readonly string[];
			};
			readonly version: number;
	  }
	| {
			readonly seq: number;
			readonly ts: number;
			readonly type: "note.post";
			readonly note: BoardNote;
	  };

export interface BoardSnapshot {
	readonly boardId: string;
	readonly tasks: readonly BoardTask[];
	readonly notes: readonly BoardNote[];
	readonly eventCount: number;
}

export interface CreateBoardTaskInput {
	readonly id?: string;
	readonly title: string;
	readonly description?: string;
	readonly createdBy: string;
	readonly tags?: readonly string[];
	readonly dependsOn?: readonly string[];
}

export type ClaimTaskResult =
	| { readonly ok: true; readonly task: BoardTask }
	| { readonly ok: false; readonly reason: string; readonly task?: BoardTask };

export interface UpdateBoardTaskPatch {
	readonly status?: BoardTaskStatus;
	readonly result?: string;
	readonly description?: string;
	readonly tags?: readonly string[];
	readonly expectedVersion?: number;
}

export type UpdateTaskResult =
	| { readonly ok: true; readonly task: BoardTask }
	| { readonly ok: false; readonly reason: string; readonly task?: BoardTask };

export type BoardEventListener = (event: BoardEvent) => void;

export interface SharedBoardOptions {
	readonly boardId?: string;
	/** Optional append-only JSONL file backing this board. Omit for pure in-memory use. */
	readonly filePath?: string;
}

export class SharedBoard {
	readonly boardId: string;
	readonly filePath?: string;

	readonly #tasks = new Map<string, BoardTask>();
	readonly #notes: BoardNote[] = [];
	readonly #listeners = new Set<BoardEventListener>();
	#seq = 0;
	#writeQueue: Promise<void> = Promise.resolve();
	#dirEnsured = false;

	constructor(options: SharedBoardOptions = {}) {
		this.boardId = options.boardId?.trim() || "default";
		this.filePath = options.filePath ? path.resolve(options.filePath) : undefined;
	}

	/**
	 * Open a persistent JSONL-backed board and replay its append-only log.
	 * Missing files start empty; truncated trailing lines are skipped safely.
	 */
	static async open(filePath: string, boardId?: string): Promise<SharedBoard> {
		const board = new SharedBoard({ boardId, filePath });
		await board.#loadFromDisk();
		return board;
	}

	/** Subscribe to live board mutations; returns an unsubscribe callback. */
	subscribe(listener: BoardEventListener): () => void {
		this.#listeners.add(listener);
		return () => {
			this.#listeners.delete(listener);
		};
	}

	/** Create a new open task on the board. */
	createTask(input: CreateBoardTaskInput): BoardTask {
		const title = input.title.trim();
		if (!title) {
			throw new Error("Board task requires a non-empty title.");
		}
		const id = input.id?.trim() || `task-${Snowflake.next()}`;
		if (this.#tasks.has(id)) {
			throw new Error(`Board task "${id}" already exists.`);
		}
		const now = Date.now();
		const task: BoardTask = {
			id,
			title,
			...(input.description !== undefined ? { description: input.description } : {}),
			status: "open",
			createdBy: input.createdBy,
			createdAt: now,
			updatedAt: now,
			...(input.tags && input.tags.length > 0 ? { tags: [...input.tags] } : {}),
			...(input.dependsOn && input.dependsOn.length > 0 ? { dependsOn: [...input.dependsOn] } : {}),
			version: 1,
		};
		const event: BoardEvent = {
			seq: ++this.#seq,
			ts: now,
			type: "task.create",
			task,
		};
		this.#applyEvent(event);
		this.#persist(event);
		this.#emit(event);
		return task;
	}

	/**
	 * Atomically claim an open task for `agentId`.
	 * Rejects if the task does not exist, is not open, or has unmet dependencies.
	 */
	claimTask(taskId: string, agentId: string): ClaimTaskResult {
		const current = this.#tasks.get(taskId);
		if (!current) {
			return { ok: false, reason: `Unknown board task "${taskId}".` };
		}
		if (current.status !== "open") {
			const ownerNote = current.owner ? ` by "${current.owner}"` : "";
			return {
				ok: false,
				reason: `Task "${taskId}" is not open (status: ${current.status}${ownerNote}).`,
				task: current,
			};
		}
		const unmet = this.#unmetDependencies(current);
		if (unmet.length > 0) {
			return {
				ok: false,
				reason: `Task "${taskId}" is waiting on dependencies: ${unmet.join(", ")}.`,
				task: current,
			};
		}

		const now = Date.now();
		const event: BoardEvent = {
			seq: ++this.#seq,
			ts: now,
			type: "task.claim",
			taskId,
			owner: agentId,
			version: current.version + 1,
		};
		this.#applyEvent(event);
		this.#persist(event);
		this.#emit(event);
		return { ok: true, task: this.#tasks.get(taskId)! };
	}

	/** Release a claimed task back to `"open"` so another agent can pick it up. */
	releaseTask(taskId: string, actor: string, opts?: { force?: boolean }): UpdateTaskResult {
		const current = this.#tasks.get(taskId);
		if (!current) {
			return { ok: false, reason: `Unknown board task "${taskId}".` };
		}
		if (current.status !== "claimed") {
			return {
				ok: false,
				reason: `Task "${taskId}" is not claimed (status: ${current.status}).`,
				task: current,
			};
		}
		if (!opts?.force && current.owner !== actor) {
			return {
				ok: false,
				reason: `Task "${taskId}" is owned by "${current.owner}", not "${actor}".`,
				task: current,
			};
		}
		const now = Date.now();
		const event: BoardEvent = {
			seq: ++this.#seq,
			ts: now,
			type: "task.release",
			taskId,
			actor,
			version: current.version + 1,
		};
		this.#applyEvent(event);
		this.#persist(event);
		this.#emit(event);
		return { ok: true, task: this.#tasks.get(taskId)! };
	}

	/** Update a task's status, result, description, or tags with optional optimistic concurrency check. */
	updateTask(taskId: string, actor: string, patch: UpdateBoardTaskPatch): UpdateTaskResult {
		const current = this.#tasks.get(taskId);
		if (!current) {
			return { ok: false, reason: `Unknown board task "${taskId}".` };
		}
		if (patch.expectedVersion !== undefined && current.version !== patch.expectedVersion) {
			return {
				ok: false,
				reason: `Version conflict on task "${taskId}": expected v${patch.expectedVersion}, actual v${current.version}.`,
				task: current,
			};
		}
		const now = Date.now();
		const event: BoardEvent = {
			seq: ++this.#seq,
			ts: now,
			type: "task.update",
			taskId,
			actor,
			patch: {
				...(patch.status !== undefined ? { status: patch.status } : {}),
				...(patch.result !== undefined ? { result: patch.result } : {}),
				...(patch.description !== undefined ? { description: patch.description } : {}),
				...(patch.tags !== undefined ? { tags: [...patch.tags] } : {}),
			},
			version: current.version + 1,
		};
		this.#applyEvent(event);
		this.#persist(event);
		this.#emit(event);
		return { ok: true, task: this.#tasks.get(taskId)! };
	}

	/** Post a shared broadcast, finding, decision, or blocker note to the board. */
	postNote(input: { author: string; kind: BoardNoteKind; body: string; taskId?: string }): BoardNote {
		const body = input.body.trim();
		if (!body) {
			throw new Error("Board note requires a non-empty body.");
		}
		const now = Date.now();
		const note: BoardNote = {
			id: `note-${Snowflake.next()}`,
			author: input.author,
			kind: input.kind,
			body,
			ts: now,
			...(input.taskId ? { taskId: input.taskId } : {}),
		};
		const event: BoardEvent = {
			seq: ++this.#seq,
			ts: now,
			type: "note.post",
			note,
		};
		this.#applyEvent(event);
		this.#persist(event);
		this.#emit(event);
		return note;
	}

	getTask(taskId: string): BoardTask | undefined {
		return this.#tasks.get(taskId);
	}

	/** List all open tasks whose `dependsOn` prerequisites are all `"done"`. */
	listClaimableTasks(): BoardTask[] {
		const out: BoardTask[] = [];
		for (const task of this.#tasks.values()) {
			if (task.status === "open" && this.#unmetDependencies(task).length === 0) {
				out.push(task);
			}
		}
		return out;
	}

	snapshot(): BoardSnapshot {
		return {
			boardId: this.boardId,
			tasks: [...this.#tasks.values()],
			notes: [...this.#notes],
			eventCount: this.#seq,
		};
	}

	/** Await completion of all queued JSONL appends. */
	async flush(): Promise<void> {
		await this.#writeQueue;
	}

	#unmetDependencies(task: BoardTask): string[] {
		if (!task.dependsOn || task.dependsOn.length === 0) return [];
		return task.dependsOn.filter(depId => this.#tasks.get(depId)?.status !== "done");
	}

	#applyEvent(event: BoardEvent): void {
		if (event.seq > this.#seq) {
			this.#seq = event.seq;
		}
		switch (event.type) {
			case "task.create":
				this.#tasks.set(event.task.id, event.task);
				return;
			case "task.claim": {
				const prev = this.#tasks.get(event.taskId);
				if (!prev) return;
				this.#tasks.set(event.taskId, {
					...prev,
					status: "claimed",
					owner: event.owner,
					updatedAt: event.ts,
					version: event.version,
				});
				return;
			}
			case "task.release": {
				const prev = this.#tasks.get(event.taskId);
				if (!prev) return;
				const { owner: _removed, ...rest } = prev;
				this.#tasks.set(event.taskId, {
					...rest,
					status: "open",
					updatedAt: event.ts,
					version: event.version,
				});
				return;
			}
			case "task.update": {
				const prev = this.#tasks.get(event.taskId);
				if (!prev) return;
				this.#tasks.set(event.taskId, {
					...prev,
					...(event.patch.status !== undefined ? { status: event.patch.status } : {}),
					...(event.patch.result !== undefined ? { result: event.patch.result } : {}),
					...(event.patch.description !== undefined ? { description: event.patch.description } : {}),
					...(event.patch.tags !== undefined ? { tags: [...event.patch.tags] } : {}),
					updatedAt: event.ts,
					version: event.version,
				});
				return;
			}
			case "note.post":
				this.#notes.push(event.note);
				return;
		}
	}

	#emit(event: BoardEvent): void {
		for (const listener of this.#listeners) {
			try {
				listener(event);
			} catch (error) {
				logger.debug("SharedBoard: listener threw", {
					boardId: this.boardId,
					eventType: event.type,
					error: error instanceof Error ? error.message : String(error),
				});
			}
		}
	}

	#persist(event: BoardEvent): void {
		if (!this.filePath) return;
		const target = this.filePath;
		const line = `${JSON.stringify(event)}\n`;
		this.#writeQueue = this.#writeQueue
			.then(async () => {
				if (!this.#dirEnsured) {
					await fs.mkdir(path.dirname(target), { recursive: true });
					this.#dirEnsured = true;
				}
				await fs.appendFile(target, line, "utf8");
			})
			.catch(error => {
				logger.warn("SharedBoard: failed to append JSONL event", {
					boardId: this.boardId,
					filePath: target,
					error: error instanceof Error ? error.message : String(error),
				});
			});
	}

	async #loadFromDisk(): Promise<void> {
		if (!this.filePath) return;
		let raw: string;
		try {
			raw = await fs.readFile(this.filePath, "utf8");
		} catch (error) {
			if (isEnoent(error)) return;
			throw error;
		}
		const lines = raw.split(/\r?\n/);
		for (let i = 0; i < lines.length; i++) {
			const trimmed = lines[i]?.trim();
			if (!trimmed) continue;
			try {
				const parsed = JSON.parse(trimmed) as BoardEvent;
				if (parsed && typeof parsed === "object" && typeof parsed.type === "string") {
					this.#applyEvent(parsed);
				}
			} catch (error) {
				logger.debug("SharedBoard: skipping malformed JSONL line during replay", {
					boardId: this.boardId,
					lineNumber: i + 1,
					error: error instanceof Error ? error.message : String(error),
				});
			}
		}
	}
}
