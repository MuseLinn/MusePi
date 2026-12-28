// Mock Claude Code stream-json app for driver contract tests (stdio ndjson).
// Wire shape follows claude 2.1.340 print mode: system/init, stream_event
// partials, assistant snapshots, control_request can_use_tool round-trips,
// result terminators. Behaviour knobs via env:
//   MOCK_CLAUDE_MODE=crash-on-turn | hang   (default: normal)
//   MOCK_CLAUDE_APPROVAL=1                  emit a can_use_tool request per turn
import { createInterface } from "node:readline";

const emit = value => process.stdout.write(`${JSON.stringify(value)}\n`);
const mode = process.env.MOCK_CLAUDE_MODE || "normal";
const sessionId = "session-mock-1";
let greeted = false;
let approvalWaiter = null;
let stopTaskWaiter = null;

// 真 claude 启动即发 system/init（不等首条输入）。
emit({ type: "system", subtype: "init", session_id: sessionId, tools: [] });
greeted = true;

async function runTurn() {
	if (mode === "crash-on-turn") {
		process.stderr.write("mock claude crash\n");
		process.exit(7);
	}
	if (mode === "hang") return;
	emit({ type: "stream_event", session_id: sessionId, event: { type: "content_block_start", index: 0 } });
	emit({
		type: "stream_event",
		session_id: sessionId,
		event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "mock " } },
	});
	emit({
		type: "stream_event",
		session_id: sessionId,
		event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "answer" } },
	});
	emit({
		type: "assistant",
		session_id: sessionId,
		message: {
			role: "assistant",
			model: "mock-model",
			content: [{ type: "text", text: "mock answer" }],
		},
	});
	if (process.env.MOCK_CLAUDE_APPROVAL === "1") {
		const behavior = await new Promise(resolve => {
			approvalWaiter = resolve;
			emit({
				type: "control_request",
				request_id: "req-1",
				request: {
					subtype: "can_use_tool",
					tool_name: "Bash",
					input: { command: "echo hi" },
					tool_use_id: "tool-1",
				},
			});
		});
		emit({
			type: "user",
			session_id: sessionId,
			message: {
				role: "user",
				content: [
					{
						type: "tool_result",
						tool_use_id: "tool-1",
						content: behavior === "allow" ? "hi" : "denied",
						is_error: behavior !== "allow",
					},
				],
			},
		});
	}
	if (process.env.MOCK_CLAUDE_SUBAGENT === "1") {
		emit({
			type: "assistant",
			session_id: sessionId,
			parent_tool_use_id: null,
			message: {
				role: "assistant",
				model: "mock-model",
				content: [
					{
						type: "tool_use",
						id: "task-call-1",
						name: "Task",
						input: {
							subagent_type: "Explore",
							description: "Inspect routing code",
							prompt: "Find all subagent routing files in local-agents",
						},
					},
				],
			},
		});
		emit({
			type: "stream_event",
			session_id: sessionId,
			parent_tool_use_id: "task-call-1",
			event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Scanning " } },
		});
		emit({
			type: "assistant",
			session_id: sessionId,
			parent_tool_use_id: "task-call-1",
			message: {
				role: "assistant",
				model: "mock-model",
				content: [
					{ type: "text", text: "Scanning local-agents" },
					{ type: "tool_use", id: "child-tool-1", name: "Grep", input: { pattern: "subagent" } },
				],
			},
		});
		emit({
			type: "user",
			session_id: sessionId,
			parent_tool_use_id: "task-call-1",
			message: {
				role: "user",
				content: [{ type: "tool_result", tool_use_id: "child-tool-1", content: "3 matches", is_error: false }],
			},
		});
		emit({
			type: "user",
			session_id: sessionId,
			parent_tool_use_id: null,
			message: {
				role: "user",
				content: [
					{
						type: "tool_result",
						tool_use_id: "task-call-1",
						content: [{ type: "text", text: "Found 3 subagent files." }],
						is_error: false,
					},
				],
			},
		});
	}
	if (process.env.MOCK_CLAUDE_SUBAGENT_HANG === "1") {
		emit({
			type: "assistant",
			session_id: sessionId,
			parent_tool_use_id: null,
			message: {
				role: "assistant",
				model: "mock-model",
				content: [
					{
						type: "tool_use",
						id: "task-call-hang",
						name: "Task",
						input: { subagent_type: "Explore", description: "Long scan", prompt: "Wait for stop_task" },
					},
				],
			},
		});
		const stoppedTaskId = await new Promise(resolve => {
			stopTaskWaiter = resolve;
		});
		emit({
			type: "user",
			session_id: sessionId,
			parent_tool_use_id: null,
			message: {
				role: "user",
				content: [
					{
						type: "tool_result",
						tool_use_id: "task-call-hang",
						content: `stopped:${stoppedTaskId}`,
						is_error: true,
					},
				],
			},
		});
	}
	const usageExtra =
		process.env.MOCK_CLAUDE_USAGE === "1"
			? {
					duration_ms: 950,
					total_cost_usd: 0.0234,
					usage: {
						input_tokens: 500,
						cache_read_input_tokens: 1200,
						cache_creation_input_tokens: 100,
						output_tokens: 180,
					},
					modelUsage: {
						"mock-model": {
							inputTokens: 500,
							outputTokens: 180,
							cacheReadInputTokens: 1200,
							cacheCreationInputTokens: 100,
							contextWindow: 200000,
						},
					},
				}
			: {};
	emit({
		type: "result",
		subtype: "success",
		session_id: sessionId,
		result: "mock answer",
		is_error: false,
		...usageExtra,
	});
}

createInterface({ input: process.stdin }).on("line", line => {
	let frame;
	try {
		frame = JSON.parse(line);
	} catch {
		return;
	}
	if (frame.type === "user") void runTurn();
	if (frame.type === "control_response") {
		const behavior = frame.response?.response?.behavior ?? "deny";
		approvalWaiter?.(behavior);
		approvalWaiter = null;
	}
	if (frame.type === "control_request" && frame.request?.subtype === "stop_task") {
		stopTaskWaiter?.(frame.request?.task_id ?? "");
		stopTaskWaiter = null;
	}
	if (frame.type === "control_request" && frame.request?.subtype === "interrupt") {
		emit({ type: "result", subtype: "error_during_execution", session_id: sessionId, result: "", is_error: true });
	}
});

setInterval(() => {}, 1000);
