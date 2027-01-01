/**
 * F3 unification bridge: projects Bot team delegations (`BotWork`) onto the
 * shared L1 persistent `SharedBoard` (`irc/shared-board.ts`) so Bot-lane
 * delegations and Workbench-lane swarm tasks share one append-only JSONL
 * coordination log (`<agentDir>/works/board.jsonl`) and unified task schema.
 */
import * as path from "node:path";
import { type BoardNoteKind, type BoardTask, type BoardTaskStatus, SharedBoard } from "../irc/shared-board";
import type { BotWork } from "./work";

export interface BotWorkBoardNote {
	readonly author: string;
	readonly kind: BoardNoteKind;
	readonly body: string;
}

/** Map a Bot delegation lifecycle status onto the shared L1 `BoardTaskStatus`. */
export function mapBotWorkStatusToBoardStatus(status: BotWork["status"]): BoardTaskStatus {
	switch (status) {
		case "running":
			return "claimed";
		case "done":
			return "done";
		case "failed":
		case "abandoned":
			return "blocked";
		case "cancelled":
			return "cancelled";
	}
}

/**
 * Project a `BotWork` snapshot (create, claim, progress/terminal update,
 * resume, and optional question/answer note) onto a `SharedBoard`.
 */
export function syncBotWorkToBoard(board: SharedBoard, work: BotWork, note?: BotWorkBoardNote): BoardTask {
	let existing = board.getTask(work.id);
	if (!existing) {
		board.createTask({
			id: work.id,
			title: work.task.trim().slice(0, 160) || work.id,
			...(work.context ? { description: work.context } : {}),
			createdBy: work.fromBotId,
			tags: ["bot-work", `to:${work.toBotId}`],
		});
		const claimed = board.claimTask(work.id, work.toBotId);
		existing = claimed.task ?? board.getTask(work.id)!;
	}

	const targetStatus = mapBotWorkStatusToBoardStatus(work.status);
	const targetResult = work.reply ?? work.error;
	const needsStatusChange = existing.status !== targetStatus;
	const needsResultChange = targetResult !== undefined && existing.result !== targetResult;

	if (needsStatusChange || needsResultChange) {
		const updated = board.updateTask(work.id, work.toBotId, {
			...(needsStatusChange ? { status: targetStatus } : {}),
			...(needsResultChange ? { result: targetResult } : {}),
		});
		if (updated.task) existing = updated.task;
	}

	if (note?.body.trim()) {
		board.postNote({
			author: note.author,
			kind: note.kind,
			body: note.body,
			taskId: work.id,
		});
	}

	return existing;
}

const cachedBotBoards = new Map<string, Promise<SharedBoard>>();

/** Open (or reuse) the persistent bot-team `SharedBoard` at `<agentDir>/works/board.jsonl`. */
export function openBotTeamBoard(agentDir: string): Promise<SharedBoard> {
	const resolved = path.resolve(agentDir);
	let pending = cachedBotBoards.get(resolved);
	if (!pending) {
		pending = SharedBoard.open(path.join(resolved, "works", "board.jsonl"), "bot-team").catch(error => {
			cachedBotBoards.delete(resolved);
			throw error;
		});
		cachedBotBoards.set(resolved, pending);
	}
	return pending;
}

/**
 * Best-effort asynchronous projection of a `BotWork` transition onto
 * `<agentDir>/works/board.jsonl`. Never throws to the caller so primary
 * synchronous delegation persistence stays isolated from board I/O.
 */
export async function mirrorBotWorkToSharedBoard(
	agentDir: string,
	work: BotWork | null,
	note?: BotWorkBoardNote,
): Promise<void> {
	if (!work) return;
	try {
		const board = await openBotTeamBoard(agentDir);
		syncBotWorkToBoard(board, work, note);
		await board.flush();
	} catch {
		// Best-effort mirror; primary BotWork JSON remains authoritative.
	}
}
