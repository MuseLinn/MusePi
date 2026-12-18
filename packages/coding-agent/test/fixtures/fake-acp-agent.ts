/**
 * Fake ACP agent for driver contract tests: an AgentSideConnection over
 * stdio that plays a scripted turn —
 *   initialize → session/new → prompt:
 *     agent_message_chunk ×2, one permission request, one tool_call update,
 *     then end_turn.
 * Scenario is selected by env FAKE_ACP_SCENARIO:
 *   "ok" (default)        full happy path
 *   "crash"               exits mid-prompt after one chunk
 *   "hang"                never answers initialize
 *   "no-permission-bridge" not a server mode; the test drives the
 *                         no-bridge path client-side, the server just
 *                         behaves like "ok".
 * Run directly: `bun run fake-acp-agent.ts` (ndjson on stdio).
 */
import * as stream from "node:stream";
import { type Agent, AgentSideConnection, ndJsonStream, type SessionNotification } from "@musepi/pi-utils/acp";

const scenario = process.env.FAKE_ACP_SCENARIO ?? "ok";

class FakeAgent implements Agent {
	#conn: AgentSideConnection | undefined;
	#sessionId = "fake-session-1";
	#selectedModel: string | undefined;
	#selectedEffort: string | undefined;
	#waitResolve: (() => void) | undefined;
	#waitCancelled = false;

	setConnection(connection: AgentSideConnection): void {
		this.#conn = connection;
	}

	async initialize() {
		if (scenario === "hang") {
			await new Promise(() => {});
		}
		return {
			protocolVersion: 1,
			agentCapabilities: { loadSession: false },
			agentInfo: { name: "fake-acp", version: "9.9.9" },
		};
	}

	#modelEffortConfigOptions() {
		const model = this.#selectedModel ?? "m-default";
		const efforts = model === "m-fast" ? ["low", "medium", "high", "max"] : ["low", "high"];
		return [
			{
				id: "model",
				name: "Model",
				category: "model",
				type: "select" as const,
				currentValue: model,
				options: [
					{ value: "m-default", name: "Default" },
					{ value: "m-fast", name: "Fast" },
				],
			},
			{
				id: "effort",
				name: "Effort",
				category: "thought_level",
				type: "select" as const,
				currentValue: this.#selectedEffort ?? "default",
				options: [...efforts, "default"].map(value => ({
					value,
					name: value === "default" ? "Default" : value,
				})),
			},
		];
	}

	async newSession(_params: { cwd?: string; mcpServers?: unknown }) {
		if (scenario === "model-effort") {
			return { sessionId: this.#sessionId, configOptions: this.#modelEffortConfigOptions() };
		}
		if (scenario === "model-select") {
			return {
				sessionId: this.#sessionId,
				configOptions: [
					{
						id: "model",
						name: "Model",
						type: "select" as const,
						currentValue: "m-default",
						options: [
							{ value: "m-default", name: "Default" },
							{ value: "m-fast", name: "Fast" },
						],
					},
				],
			};
		}
		return { sessionId: this.#sessionId };
	}

	async setSessionConfigOption(params: { configId: string; value: string | boolean }) {
		if (scenario === "model-effort") {
			if (params.configId === "model" && typeof params.value === "string") {
				this.#selectedModel = params.value;
				// A model switch resets the effort to that model's default.
				this.#selectedEffort = undefined;
			} else if (params.configId === "effort" && typeof params.value === "string") {
				this.#selectedEffort = params.value;
			}
			return { configOptions: this.#modelEffortConfigOptions() };
		}
		if (params.configId === "model" && typeof params.value === "string") {
			this.#selectedModel = params.value;
		}
		return {
			configOptions: [
				{
					id: "model",
					name: "Model",
					type: "select" as const,
					currentValue: this.#selectedModel ?? "m-default",
					options: [
						{ value: "m-default", name: "Default" },
						{ value: "m-fast", name: "Fast" },
					],
				},
			],
		};
	}

	async prompt(params: { sessionId: string; prompt: Array<{ type: string; text?: string }> }) {
		const conn = this.#conn!;
		const notify = (update: SessionNotification["update"]): Promise<void> =>
			conn.sessionUpdate({ sessionId: this.#sessionId, update } as SessionNotification);
		const userText = params.prompt.map(part => part.text ?? "").join("");
		// Optional test labels (default empty → existing `echo:<text>` contract).
		const label = process.env.FAKE_ACP_LABEL ? `${process.env.FAKE_ACP_LABEL}:` : "";
		const pidNote = process.env.FAKE_ACP_REPORT_PID === "1" ? ` pid:${process.pid}` : "";
		// Usage scenarios (W533): "usage" reports both a usage_update notification
		// and PromptResponse.usage; "usage-update-only" reports only the notification.
		if (scenario === "usage" || scenario === "usage-update-only") {
			await Bun.sleep(25);
		}
		await notify({
			sessionUpdate: "agent_message_chunk",
			content: { type: "text", text: `echo:${label}${userText}${pidNote} ` },
		} as never);
		if (scenario === "crash") {
			process.exit(7);
		}
		if (scenario === "wait") {
			// Hold the turn open until the client sends session/cancel (helper stop).
			const started = process.env.FAKE_ACP_WAIT_STARTED_FILE;
			if (started) await Bun.write(started, "started\n");
			await new Promise<void>(resolve => {
				this.#waitResolve = resolve;
				if (this.#waitCancelled) resolve();
			});
			return { stopReason: this.#waitCancelled ? ("cancelled" as const) : ("end_turn" as const) };
		}
		// Permission request: the driver must route it through the bridge.
		const permission = await conn.requestPermission({
			sessionId: this.#sessionId,
			toolCall: {
				toolCallId: "tc-1",
				title: "run the thing",
				kind: "execute",
				status: "pending",
				rawInput: { command: "ls" },
			},
			options: [
				{ optionId: "allow-once", name: "Allow once", kind: "allow_once" },
				{ optionId: "reject-once", name: "Reject", kind: "reject_once" },
			],
		});
		const outcomeId = permission.outcome.outcome === "selected" ? permission.outcome.optionId : "cancelled";
		await notify({
			sessionUpdate: "tool_call",
			toolCallId: "tc-1",
			title: "run the thing",
			status: outcomeId === "allow-once" ? "completed" : "failed",
			rawOutput: { outcome: outcomeId },
		} as never);
		await notify({
			sessionUpdate: "agent_message_chunk",
			content: { type: "text", text: `perm:${outcomeId}` },
		} as never);
		if (this.#selectedModel) {
			await notify({
				sessionUpdate: "agent_message_chunk",
				content: { type: "text", text: `model:${this.#selectedModel}` },
			} as never);
		}
		if (scenario === "model-effort") {
			await notify({
				sessionUpdate: "agent_message_chunk",
				content: { type: "text", text: `effort:${this.#selectedEffort ?? "default"}` },
			} as never);
		}
		if (scenario === "usage" || scenario === "usage-update-only") {
			await notify({
				sessionUpdate: "usage_update",
				size: 128000,
				used: 9000,
				cost: { amount: 0.0123, currency: "USD" },
			} as never);
			await Bun.sleep(25);
		}
		if (scenario === "usage") {
			return {
				stopReason: "end_turn" as const,
				usage: {
					inputTokens: 1000,
					outputTokens: 300,
					cachedReadTokens: 200,
					cachedWriteTokens: 50,
					thoughtTokens: 40,
					totalTokens: 1550,
				},
			};
		}
		return { stopReason: "end_turn" as const };
	}

	async cancel() {
		this.#waitCancelled = true;
		this.#waitResolve?.();
		const marker = process.env.FAKE_ACP_CANCEL_FILE;
		if (marker) await Bun.write(marker, "cancelled\n");
	}
	async authenticate() {
		return {};
	}
	async loadSession() {
		return {};
	}
	async listSessions() {
		return { sessions: [] };
	}
	async resumeSession() {
		return {};
	}
	async closeSession() {
		return {};
	}
	async setSessionMode() {
		return {};
	}
	async unstable_forkSession() {
		return { sessionId: this.#sessionId };
	}
}

const agent = new FakeAgent();
const transport = ndJsonStream(stream.Writable.toWeb(process.stdout), stream.Readable.toWeb(process.stdin));
new AgentSideConnection(connection => {
	agent.setConnection(connection);
	return agent;
}, transport);
