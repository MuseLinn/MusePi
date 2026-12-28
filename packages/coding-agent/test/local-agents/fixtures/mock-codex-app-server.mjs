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
let childInterruptWaiter = null;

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
		if (threadId !== "thread-mock-1") {
			const inputText = Array.isArray(params?.input) ? (params.input[0]?.text ?? "") : "";
			emit({ jsonrpc: "2.0", method: "turn/started", params: { threadId, turn: { id: turnId } } });
			emit({
				jsonrpc: "2.0",
				method: "item/completed",
				params: {
					threadId,
					turnId,
					item: {
						id: `child-followup-${turnSeq}`,
						type: "agentMessage",
						phase: "final_answer",
						text: `child-followup:${inputText}`,
					},
				},
			});
			emit({
				jsonrpc: "2.0",
				method: "turn/completed",
				params: { threadId, turn: { id: turnId, status: "completed" } },
			});
			return;
		}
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
		if (process.env.MOCK_CODEX_SUBAGENT_HANG === "1") {
			emit({
				jsonrpc: "2.0",
				method: "item/started",
				params: {
					threadId,
					turnId,
					item: {
						id: "collab-hang-1",
						type: "collabAgentToolCall",
						tool: "spawnAgent",
						status: "inProgress",
						prompt: "Wait for child interrupt",
						receiverThreadIds: ["thread-child-hang"],
					},
				},
			});
			emit({
				jsonrpc: "2.0",
				method: "turn/started",
				params: { threadId: "thread-child-hang", turn: { id: "child-turn-77" } },
			});
			childInterruptWaiter = interrupted => {
				emit({
					jsonrpc: "2.0",
					method: "item/completed",
					params: {
						threadId,
						turnId,
						item: {
							id: "msg-parent-ok",
							type: "agentMessage",
							phase: "final_answer",
							text: `parent-continued:${interrupted.threadId}:${interrupted.turnId}`,
						},
					},
				});
				emit({
					jsonrpc: "2.0",
					method: "turn/completed",
					params: { threadId, turn: { id: turnId, status: "completed" } },
				});
			};
			return;
		}
		setTimeout(() => {
			if (process.env.MOCK_CODEX_SUBAGENT === "1") {
				emit({
					jsonrpc: "2.0",
					method: "item/started",
					params: {
						threadId,
						turnId,
						item: {
							id: "collab-1",
							type: "collabAgentToolCall",
							tool: "spawnAgent",
							status: "inProgress",
							prompt: "Audit sidebar rendering in packages/client-core",
							model: "gpt-5.4-mini",
							receiverThreadIds: ["thread-child-99"],
						},
					},
				});
				// Child thread notifications must not pollute the parent stream or settle the parent turn.
				emit({
					jsonrpc: "2.0",
					method: "item/completed",
					params: {
						threadId: "thread-child-99",
						turnId: "child-turn-1",
						item: { id: "child-cmd-1", type: "commandExecution", command: ["rg", "sidebar"], status: "completed" },
					},
				});
				emit({
					jsonrpc: "2.0",
					method: "item/completed",
					params: {
						threadId: "thread-child-99",
						turnId: "child-turn-1",
						item: { id: "child-msg-1", type: "agentMessage", phase: "final_answer", text: "Child found 2 issues." },
					},
				});
				emit({
					jsonrpc: "2.0",
					method: "turn/completed",
					params: {
						threadId: "thread-child-99",
						turn: { id: "child-turn-1", status: "completed" },
					},
				});
				emit({
					jsonrpc: "2.0",
					method: "item/completed",
					params: {
						threadId,
						turnId,
						item: {
							id: "collab-wait-1",
							type: "collabAgentToolCall",
							tool: "wait",
							status: "completed",
							receiverThreadIds: ["thread-child-99"],
							agentsStates: {
								"thread-child-99": { status: "completed", message: "Child found 2 issues." },
							},
						},
					},
				});
			}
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
			const usageMode = process.env.MOCK_CODEX_USAGE;
			if (usageMode === "1" || usageMode === "total") {
				const last = {
					inputTokens: 1000,
					cachedInputTokens: 400,
					outputTokens: 120,
					reasoningOutputTokens: 60,
					totalTokens: 1120,
				};
				const total =
					usageMode === "total"
						? turnSeq === 1
							? last
							: {
									inputTokens: 1000 + 1000,
									cachedInputTokens: 400 + 500,
									outputTokens: 120 + 100,
									reasoningOutputTokens: 60 + 20,
									totalTokens: 1120 + 1100,
								}
						: { inputTokens: 2000, cachedInputTokens: 900, outputTokens: 220, totalTokens: 2220 };
				const tokenUsage =
					usageMode === "total"
						? { total, modelContextWindow: 128000 }
						: { total, last, modelContextWindow: 128000 };
				emit({
					jsonrpc: "2.0",
					method: "thread/tokenUsage/updated",
					params: { threadId, turnId, tokenUsage },
				});
			}
			const turnUsage =
				usageMode === "turn"
					? {
							inputTokens: 800,
							cachedInputTokens: 300,
							outputTokens: 90,
							reasoningOutputTokens: 20,
							totalTokens: 890,
						}
					: undefined;
			emit({
				jsonrpc: "2.0",
				method: "turn/completed",
				params: {
					threadId,
					turn: {
						id: turnId,
						status: mode === "cancel" ? "interrupted" : "completed",
						...(turnUsage ? { usage: turnUsage } : {}),
					},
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
		if (params?.threadId === "thread-child-hang" && childInterruptWaiter) {
			const resolve = childInterruptWaiter;
			childInterruptWaiter = null;
			resolve({ threadId: params.threadId, turnId: params.turnId });
		}
		return;
	}
	emit({ jsonrpc: "2.0", id, error: { code: -32601, message: `mock: unknown method ${method}` } });
});

setInterval(() => {}, 1000);
