/**
 * Fake ACP agent fixture for P0 enhancement tests:
 * - `load-resume`: advertises `loadSession: true`; accepts `session/load` for
 *   `saved-session-42` in the matching cwd (replaying a historical chunk that
 *   the client must suppress), refuses other-folder loads with OpenCode-style
 *   `-32602` `{ sessionId, cwd }`, and otherwise opens `fresh-session-1`.
 * - `elicitation`: sends a `form` elicitation request during `prompt` and
 *   echoes the returned action + JSON content back in an agent message chunk.
 * - `tool-and-plan`: emits `tool_call`, `tool_call_update` (with OpenCode-style
 *   `rawOutput.metadata.exit` / `output`), `plan`, and final text.
 */
import * as stream from "node:stream";
import {
	type Agent,
	AgentSideConnection,
	type LoadSessionRequest,
	type McpServer,
	ndJsonStream,
	RequestError,
	type SessionNotification,
} from "@musepi/pi-utils/acp";

const scenario = process.env.FAKE_ACP_SCENARIO ?? "load-resume";
const expectedCwd = process.env.FAKE_ACP_EXPECTED_CWD ?? "";

class FakeP0Agent implements Agent {
	#conn: AgentSideConnection | undefined;
	#sessionId = "fresh-session-1";
	#elicitationSupported = false;

	setConnection(connection: AgentSideConnection): void {
		this.#conn = connection;
	}

	async initialize(params: { clientCapabilities?: { elicitation?: unknown } }) {
		this.#elicitationSupported = Boolean(params.clientCapabilities?.elicitation);
		return {
			protocolVersion: 1,
			agentCapabilities: {
				loadSession: scenario === "load-resume",
			},
			agentInfo: { name: "fake-acp-p0", version: "1.0.0" },
		};
	}

	async newSession(_params: { cwd: string; mcpServers: McpServer[] }) {
		this.#sessionId = "fresh-session-1";
		return { sessionId: this.#sessionId };
	}

	async loadSession(params: LoadSessionRequest) {
		if (params.sessionId !== "saved-session-42") {
			throw new RequestError(-32602, "Session not found", { sessionId: params.sessionId, cwd: params.cwd });
		}
		if (expectedCwd && params.cwd !== expectedCwd) {
			throw new RequestError(-32602, "Session belongs to another folder", {
				sessionId: params.sessionId,
				cwd: params.cwd,
			});
		}
		this.#sessionId = params.sessionId;
		// Replay a historical message chunk during session/load; the driver must suppress it.
		await this.#conn?.sessionUpdate({
			sessionId: this.#sessionId,
			update: {
				sessionUpdate: "agent_message_chunk",
				content: { type: "text", text: "HISTORICAL_REPLAY_DO_NOT_LEAK" },
			},
		} as SessionNotification);
		return {};
	}

	async prompt(params: { sessionId: string; prompt: Array<{ type: string; text?: string }> }) {
		const conn = this.#conn!;
		const notify = (update: SessionNotification["update"]): Promise<void> =>
			conn.sessionUpdate({ sessionId: params.sessionId, update } as SessionNotification);

		if (scenario === "load-resume") {
			const allText = params.prompt.map(part => part.text ?? "").join("");
			const hasInstructions = allText.includes("<system-instructions>");
			await notify({
				sessionUpdate: "agent_message_chunk",
				content: { type: "text", text: `sid:${params.sessionId} instructions:${hasInstructions}` },
			});
			return { stopReason: "end_turn" as const };
		}

		if (scenario === "elicitation") {
			const reply = await conn.unstable_createElicitation({
				mode: "form",
				sessionId: params.sessionId,
				message: "Pick deployment target",
				requestedSchema: {
					type: "object",
					properties: {
						env: { type: "string", title: "Environment", enum: ["staging", "prod"] },
						confirm: { type: "boolean", title: "Confirm deploy" },
					},
					required: ["env", "confirm"],
				},
			});
			await notify({
				sessionUpdate: "agent_message_chunk",
				content: {
					type: "text",
					text: `cap:${this.#elicitationSupported} reply:${JSON.stringify(reply)}`,
				},
			});
			return { stopReason: "end_turn" as const };
		}

		if (scenario === "tool-and-plan") {
			await notify({
				sessionUpdate: "plan",
				entries: [
					{ content: "Inspect tests", priority: "high", status: "completed" },
					{ content: "Run build", priority: "medium", status: "in_progress" },
				],
			});
			await notify({
				sessionUpdate: "tool_call",
				toolCallId: "tc-1",
				title: "Run bun test",
				kind: "execute",
				status: "in_progress",
				rawInput: { command: "bun test" },
			});
			await notify({
				sessionUpdate: "tool_call_update",
				toolCallId: "tc-1",
				status: "completed",
				rawOutput: {
					metadata: { exit: 0, output: "29 pass, 0 fail" },
				},
			});
			await notify({
				sessionUpdate: "agent_message_chunk",
				content: { type: "text", text: "all green" },
			});
			return { stopReason: "end_turn" as const };
		}

		return { stopReason: "end_turn" as const };
	}

	async cancel() {}
}

const agent = new FakeP0Agent();
const webWritable = stream.Writable.toWeb(process.stdout) as unknown as WritableStream<Uint8Array>;
const webReadable = stream.Readable.toWeb(process.stdin) as unknown as ReadableStream<Uint8Array>;
const connection = new AgentSideConnection(() => agent, ndJsonStream(webWritable, webReadable));
agent.setConnection(connection);
await connection.closed;
