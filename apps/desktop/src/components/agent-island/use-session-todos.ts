import type { RpcClient } from "@musepi/client-core";
import type { SessionEntry } from "@musepi/pi-wire";
import { useCallback, useMemo, useState } from "react";
import { todoPhasesFromEntries } from "@musepi/client-ui-composer/src/composer/todo-from-transcript";
import type { TodoPhaseView } from "@musepi/client-ui-composer/src/composer/todo-panel";

/**
 * Session todo board: derived from the transcript, mutated through the daemon.
 *
 * The list is never polled — every `todo` tool result and every panel edit
 * (`user_todo_edit`) is a pushed transcript entry, so deriving from the entries
 * keeps the board current as the agent works. Mutations round-trip through
 * `session.todo`; the resulting entry lands on the transcript and the
 * derivation picks it up, so this hook keeps no second copy of the list.
 *
 * It replaces the composer's own `useModes` todo plumbing: the board moved into
 * the agent island, where session status lives.
 */
export interface SessionTodoBoard {
	phases: TodoPhaseView[];
	total: number;
	done: number;
	/** Some task is neither completed nor abandoned. */
	hasActive: boolean;
	/** Current in-progress task text, else the first open task, else a phase name. */
	current: string;
	appendText: string;
	setAppendText(value: string): void;
	op(op: "append" | "start" | "done" | "drop" | "rm", content?: string, phase?: string): void;
}

export function useSessionTodos(
	rpc: RpcClient | null,
	sessionId: string | null,
	entries: readonly SessionEntry[],
): SessionTodoBoard {
	const phases = useMemo(() => todoPhasesFromEntries(entries), [entries]);
	const [appendText, setAppendText] = useState("");

	let total = 0;
	let done = 0;
	let current = "";
	let hasActive = false;
	for (const phase of phases) {
		total += phase.total;
		done += phase.done;
		for (const task of phase.tasks) {
			if (task.status === "in_progress") {
				hasActive = true;
				if (current === "") current = task.content;
			} else if (task.status !== "completed" && task.status !== "abandoned") {
				hasActive = true;
				if (current === "") current = task.content;
			}
		}
	}
	if (current === "") current = phases[0]?.name ?? "";

	const op = useCallback(
		(opName: "append" | "start" | "done" | "drop" | "rm", content?: string, phase?: string): void => {
			if (!rpc || !sessionId) return;
			void rpc.request("session.todo", { sessionId, op: opName, content, phase }).catch(() => {});
		},
		[rpc, sessionId],
	);

	return { phases, total, done, hasActive, current, appendText, setAppendText, op };
}
