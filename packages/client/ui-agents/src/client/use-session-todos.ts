import type { RpcClient } from "@musepi/client-core";
import { todoPhasesFromEntries } from "@musepi/client-ui-composer/src/composer/todo-from-transcript";
import type { TodoPhaseView } from "@musepi/client-ui-composer/src/composer/todo-panel";
import type { SessionEntry } from "@musepi/pi-wire";
import { useCallback, useMemo, useRef, useState } from "react";

/**
 * Session todo board: derived from the transcript, mutated through the daemon.
 *
 * The list is never polled — every `todo` tool result arrives as a pushed
 * transcript entry, while `session.todo` edits append a `user_todo_edit`
 * entry on the daemon (not pushed as a live `entry` frame) and return the
 * authoritative `{ todo }` phases. Keeping that response as an override keyed
 * to the current transcript snapshot makes island edits reflect immediately
 * without hiding newer transcript updates.
 */
export interface SessionTodoBoard {
	phases: TodoPhaseView[];
	total: number;
	done: number;
	/** Some task is neither completed nor abandoned. */
	hasActive: boolean;
	/** Current in-progress task text, else the first open task, else a phase name. */
	current: string;
	op(op: "append" | "start" | "done" | "drop" | "rm", content?: string, phase?: string): void;
}

interface TodoOverride {
	sessionId: string;
	basePhases: TodoPhaseView[];
	phases: TodoPhaseView[];
}

function sameTodoPhases(a: readonly TodoPhaseView[], b: readonly TodoPhaseView[]): boolean {
	if (a === b) return true;
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) {
		const pa = a[i]!;
		const pb = b[i]!;
		if (pa.name !== pb.name || pa.done !== pb.done || pa.total !== pb.total || pa.tasks.length !== pb.tasks.length) {
			return false;
		}
		for (let j = 0; j < pa.tasks.length; j++) {
			const ta = pa.tasks[j]!;
			const tb = pb.tasks[j]!;
			if (ta.content !== tb.content || ta.status !== tb.status) return false;
		}
	}
	return true;
}

export function useSessionTodos(
	rpc: RpcClient | null,
	sessionId: string | null,
	entries: readonly SessionEntry[],
): SessionTodoBoard {
	const derivedPhases = useMemo(() => todoPhasesFromEntries(entries), [entries]);
	const [override, setOverride] = useState<TodoOverride | null>(null);
	const sessionIdRef = useRef(sessionId);
	sessionIdRef.current = sessionId;
	const derivedPhasesRef = useRef(derivedPhases);
	derivedPhasesRef.current = derivedPhases;
	const mutationSeqRef = useRef(0);
	const appliedSeqRef = useRef(0);

	const phases =
		override && override.sessionId === sessionId && sameTodoPhases(override.basePhases, derivedPhases)
			? override.phases
			: derivedPhases;

	let total = 0;
	let done = 0;
	let current = "";
	let hasActive = false;
	for (const phase of phases) {
		total += phase.total;
		done += phase.done;
		for (const task of phase.tasks) {
			if (task.status !== "completed" && task.status !== "abandoned") {
				hasActive = true;
				if (current === "") current = task.content;
			}
		}
	}
	if (current === "") current = phases[0]?.name ?? "";

	const op = useCallback(
		(opName: "append" | "start" | "done" | "drop" | "rm", content?: string, phase?: string): void => {
			if (!rpc || !sessionId) return;
			const targetSessionId = sessionId;
			const basePhases = derivedPhasesRef.current;
			const seq = ++mutationSeqRef.current;
			void rpc
				.request<{ todo?: TodoPhaseView[] }>("session.todo", {
					sessionId: targetSessionId,
					op: opName,
					content,
					phase,
				})
				.then(res => {
					if (sessionIdRef.current !== targetSessionId) return;
					if (!sameTodoPhases(derivedPhasesRef.current, basePhases)) return;
					if (seq < appliedSeqRef.current) return;
					if (Array.isArray(res?.todo)) {
						appliedSeqRef.current = seq;
						setOverride({ sessionId: targetSessionId, basePhases, phases: res.todo });
					}
				})
				.catch(() => {});
		},
		[rpc, sessionId],
	);

	return { phases, total, done, hasActive, current, op };
}
