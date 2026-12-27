/**
 * Fake ACP agent fixture for P1 enhancement tests:
 * - `steering`: advertises `_meta.steering.supported = true` and `promptCapabilities.image = true`;
 *   waits mid-turn for `_session/steering`, echoes injected prompt blocks, and returns
 *   `{ outcome: "promptRequired" }` when idle.
 * - `image-capable`: advertises `promptCapabilities.image = true` and reports received blocks.
 * - `no-steering-no-image`: advertises `promptCapabilities.image = false`, no steering.
 * - `error-rate-limit` / `error-billing` / `error-auth-transient` / `error-auth-signed-out`:
 *   rejects `prompt` with structured JSON-RPC errors to exercise `AcpDriverError` classification.
 * - `session-notices`: emits `session_info_update` with `opencode/retry`, `retry_clear`, and
 *   `opencode/compaction` markers.
 */
import * as stream from "node:stream";
import {
	type Agent,
	AgentSideConnection,
	type McpServer,
	ndJsonStream,
	RequestError,
	type SessionNotification,
} from "@musepi/pi-utils/acp";

const scenario = process.env.FAKE_ACP_SCENARIO ?? "steering";

class FakeP1Agent implements Agent {
	#conn: AgentSideConnection | undefined;
	#sessionId = "p1-session-1";
	#steerWaiter: ((blocks: Array<{ type: string; text?: string; mimeType?: string }>) => void) | undefined;

	setConnection(connection: AgentSideConnection): void {
		this.#conn = connection;
	}

	async initialize() {
		const supportsSteering = scenario === "steering";
		const supportsImage = scenario === "steering" || scenario === "image-capable";
		return {
			protocolVersion: 1,
			agentCapabilities: {
				promptCapabilities: { image: supportsImage },
			},
			agentInfo: { name: "fake-acp-p1", version: "1.0.0" },
			...(supportsSteering ? { _meta: { steering: { supported: true } } } : {}),
		};
	}

	async newSession(_params: { cwd: string; mcpServers: McpServer[] }) {
		return { sessionId: this.#sessionId };
	}

	async extMethod(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
		if (method === "_session/steering") {
			if (!this.#steerWaiter) {
				return { outcome: "promptRequired" };
			}
			const blocks = Array.isArray(params.prompt)
				? (params.prompt as Array<{ type: string; text?: string; mimeType?: string }>)
				: [];
			const resolve = this.#steerWaiter;
			this.#steerWaiter = undefined;
			resolve(blocks);
			return { outcome: "injected" };
		}
		throw new RequestError(-32601, `Method not found: ${method}`);
	}

	async prompt(params: {
		sessionId: string;
		prompt: Array<{ type: string; text?: string; mimeType?: string | null; data?: string }>;
	}) {
		const conn = this.#conn!;
		const notify = (update: SessionNotification["update"]): Promise<void> =>
			conn.sessionUpdate({ sessionId: params.sessionId, update } as SessionNotification);

		if (scenario === "steering") {
			await notify({
				sessionUpdate: "agent_message_chunk",
				content: { type: "text", text: "waiting-for-steer|" },
			});
			const steered = await new Promise<Array<{ type: string; text?: string; mimeType?: string }>>(resolve => {
				this.#steerWaiter = resolve;
			});
			const text = steered
				.filter(b => b.type === "text")
				.map(b => b.text ?? "")
				.join("+");
			const images = steered.filter(b => b.type === "image").length;
			await notify({
				sessionUpdate: "agent_message_chunk",
				content: { type: "text", text: `steered:${text}|images:${images}` },
			});
			return { stopReason: "end_turn" as const };
		}

		if (scenario === "image-capable" || scenario === "no-steering-no-image") {
			const images = params.prompt.filter(b => b.type === "image");
			const texts = params.prompt.filter(b => b.type === "text");
			const first = images[0];
			await notify({
				sessionUpdate: "agent_message_chunk",
				content: {
					type: "text",
					text: `texts:${texts.length} images:${images.length}${first ? ` mime:${first.mimeType} len:${first.data?.length ?? 0}` : ""}`,
				},
			});
			return { stopReason: "end_turn" as const };
		}

		if (scenario === "error-rate-limit") {
			throw new RequestError(-32001, "Rate limited", {
				errorName: "provider.rate-limit",
				retryAfterMs: 12_000,
				resetsAt: 1_770_000_000_000,
			});
		}

		if (scenario === "error-billing") {
			throw new RequestError(-32001, "Payment required", {
				status: 402,
				errorName: "APIError",
			});
		}

		if (scenario === "error-auth-transient") {
			throw new RequestError(-32000, "OAuth token refresh failed: ECONNRESET");
		}

		if (scenario === "error-auth-signed-out") {
			throw new RequestError(-32000, "Not logged in");
		}

		if (scenario === "session-notices") {
			await notify({
				sessionUpdate: "session_info_update",
				_meta: {
					"opencode/retry": {
						attempt: 2,
						error: { status: 429, type: "provider.rate-limit", message: "Too many requests" },
					},
				},
			} as SessionNotification["update"]);
			await notify({
				sessionUpdate: "session_info_update",
				_meta: { "opencode/retry": null },
			} as SessionNotification["update"]);
			await notify({
				sessionUpdate: "session_info_update",
				_meta: {
					"opencode/compaction": {
						messageId: "cmp-1",
						reason: "manual",
						status: "started",
					},
				},
			} as SessionNotification["update"]);
			await notify({
				sessionUpdate: "session_info_update",
				_meta: {
					"opencode/compaction": {
						messageId: "cmp-1",
						reason: "manual",
						status: "completed",
					},
				},
			} as SessionNotification["update"]);
			await notify({
				sessionUpdate: "agent_message_chunk",
				content: { type: "text", text: "notices-done" },
			});
			return { stopReason: "end_turn" as const };
		}

		return { stopReason: "end_turn" as const };
	}

	async cancel() {
		this.#steerWaiter?.([]);
		this.#steerWaiter = undefined;
	}
}

const agent = new FakeP1Agent();
const webWritable = stream.Writable.toWeb(process.stdout) as unknown as WritableStream<Uint8Array>;
const webReadable = stream.Readable.toWeb(process.stdin) as unknown as ReadableStream<Uint8Array>;
const connection = new AgentSideConnection(() => agent, ndJsonStream(webWritable, webReadable));
agent.setConnection(connection);
await connection.closed;
