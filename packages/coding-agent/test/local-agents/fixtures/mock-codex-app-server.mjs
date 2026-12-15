// Mock Codex app-server for driver contract tests (stdio JSON-RPC).
// Wire shape follows dsh subagent-codex wire.ts (app-server): initialize,
// thread/start, turn/start, streaming item/completed + turn/completed
// notifications, turn/interrupt. Behaviour knobs via env:
//   MOCK_CODEX_MODE=crash-on-turn | hang | cancel   (default: normal)
//   MOCK_APPROVAL=1    → emit a command approval request before answering
import { createInterface } from "node:readline";

const emit = value => process.stdout.write(`${JSON.stringify(value)}\n`);
const mode = process.env.MOCK_CODEX_MODE || "normal";
let turnSeq = 0;
let threadModel;

createInterface({ input: process.stdin }).on("line", line => {
	let request;
	try {
		request = JSON.parse(line);
	} catch {
		return;
	}
	const { id, method, params } = request;
	if (method === undefined) return;
	if (method === "initialize") {
		emit({ jsonrpc: "2.0", id, result: {} });
		return;
	}
	if (method === "initialized") return;
	if (method === "thread/start") {
		threadModel = params?.model;
		emit({ jsonrpc: "2.0", id, result: { thread: { id: "thread-mock-1", ephemeral: true } } });
		return;
	}
	if (method === "turn/start") {
		if (mode === "crash-on-turn") {
			process.stderr.write("mock codex crash\n");
			process.exit(7);
		}
		turnSeq += 1;
		const turnId = `turn-mock-${turnSeq}`;
		emit({ jsonrpc: "2.0", id, result: { turn: { id: turnId } } });
		const threadId = params?.threadId ?? "thread-mock-1";
		if (mode === "hang") return;
		emit({ jsonrpc: "2.0", method: "turn/started", params: { threadId, turn: { id: turnId } } });
		if (process.env.MOCK_APPROVAL === "1") {
			emit({
				jsonrpc: "2.0",
				id: 9001,
				method: "item/commandExecution/requestApproval",
				params: {
					threadId,
					turnId,
					itemId: "cmd-1",
					command: ["echo", "hello"],
					availableDecisions: ["accept", "decline"],
				},
			});
		}
		setTimeout(() => {
			emit({
				jsonrpc: "2.0",
				method: "item/completed",
				params: {
					threadId,
					turnId,
					item: { id: "msg-1", type: "agentMessage", phase: "commentary", text: "thinking out loud" },
				},
			});
			emit({
				jsonrpc: "2.0",
				method: "item/completed",
				params: {
					threadId,
					turnId,
					item: {
						id: "msg-2",
						type: "agentMessage",
						phase: "final_answer",
						text:
							process.env.MOCK_CODEX_ECHO_MODEL === "1"
								? `model:${threadModel ?? "<none>"}`
								: "mock answer",
					},
				},
			});
			emit({
				jsonrpc: "2.0",
				method: "turn/completed",
				params: {
					threadId,
					turn: { id: turnId, status: mode === "cancel" ? "interrupted" : "completed" },
				},
			});
		}, 30);
		return;
	}
	if (method === "turn/interrupt") {
		emit({ jsonrpc: "2.0", id, result: {} });
		emit({
			jsonrpc: "2.0",
			method: "turn/completed",
			params: { threadId: params?.threadId ?? "thread-mock-1", turn: { id: params?.turnId, status: "interrupted" } },
		});
		return;
	}
	emit({ jsonrpc: "2.0", id, error: { code: -32601, message: `mock: unknown method ${method}` } });
});

setInterval(() => {}, 1000);
