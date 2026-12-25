/**
 * Extended fake ACP agent fixture for Wave-7 parity tests:
 * - `mode-select`: advertises `modes` (`plan`, `code`) + `configOptions` (`model`)
 *   and echoes `mode:<id> model:<id>` on prompt.
 * - `ignore-cancel`: holds prompt forever and ignores `session/cancel` to verify
 *   bounded cancel grace + process reaping.
 * - `mcp-verify`: verifies `session/new` received spec-compliant HTTP `mcpServers`
 *   with `Authorization: Bearer ...` header and `MUSEPI_MCP_URL` / `MUSEPI_MCP_TOKEN`
 *   env, actually POSTs `tools/list` to the loopback MCP bridge, and echoes the result
 *   plus `_meta.systemPrompt` / `cwd`.
 * - `stderr-crash`: writes a diagnostic line to stderr and exits 9 during `initialize`
 *   or `prompt` (controlled by `FAKE_ACP_CRASH_PHASE=init|prompt`).
 */
import * as stream from "node:stream";
import {
	type Agent,
	AgentSideConnection,
	type McpServer,
	ndJsonStream,
	type SessionNotification,
} from "@musepi/pi-utils/acp";

const scenario = process.env.FAKE_ACP_SCENARIO ?? "mode-select";

class ExtendedFakeAgent implements Agent {
	#conn: AgentSideConnection | undefined;
	#sessionId = "ext-session-1";
	#modeId = "code";
	#modelId = "m-default";
	#cwd = "";
	#metaSystemPrompt = "";
	#mcpServers: McpServer[] = [];

	setConnection(connection: AgentSideConnection): void {
		this.#conn = connection;
	}

	async initialize() {
		if (scenario === "stderr-crash" && process.env.FAKE_ACP_CRASH_PHASE === "init") {
			process.stderr.write("FATAL_INIT_REASON: invalid credentials\n");
			await Bun.sleep(20);
			process.exit(9);
		}
		return {
			protocolVersion: 1,
			agentCapabilities: {
				loadSession: true,
				mcpCapabilities: { http: true, sse: false },
				promptCapabilities: { image: true, embeddedContext: true },
			},
			agentInfo: { name: "fake-acp-ext", title: "Fake ACP Extended", version: "2.1.0" },
		};
	}

	async newSession(params: { cwd: string; mcpServers: McpServer[]; _meta?: Record<string, unknown> | null }) {
		this.#cwd = params.cwd;
		this.#mcpServers = Array.isArray(params.mcpServers) ? params.mcpServers : [];
		const meta = params._meta;
		this.#metaSystemPrompt = typeof meta?.systemPrompt === "string" ? meta.systemPrompt : "";
		return {
			sessionId: this.#sessionId,
			modes: {
				currentModeId: this.#modeId,
				availableModes: [
					{ id: "code", name: "Code", description: "Edit and run tools" },
					{ id: "plan", name: "Plan", description: "Read-only planning" },
				],
			},
			configOptions: [
				{
					id: "model",
					name: "Model",
					category: "model",
					type: "select" as const,
					currentValue: this.#modelId,
					options: [
						{ value: "m-default", name: "Default" },
						{ value: "m-fast", name: "Fast" },
					],
				},
			],
		};
	}

	async setSessionMode(params: { sessionId: string; modeId: string }) {
		this.#modeId = params.modeId;
		await this.#conn?.sessionUpdate({
			sessionId: this.#sessionId,
			update: { sessionUpdate: "current_mode_update", currentModeId: this.#modeId },
		});
		return {};
	}

	async setSessionConfigOption(params: { configId: string; value: string | boolean }) {
		if (params.configId === "model" && typeof params.value === "string") {
			this.#modelId = params.value;
		}
		return {
			configOptions: [
				{
					id: "model",
					name: "Model",
					category: "model",
					type: "select" as const,
					currentValue: this.#modelId,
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
		const allText = params.prompt.map(part => part.text ?? "").join("");

		if (scenario === "ignore-cancel") {
			const started = process.env.FAKE_ACP_WAIT_STARTED_FILE;
			if (started) await Bun.write(started, String(process.pid));
			// Deliberately ignore session/cancel forever.
			await new Promise(() => {});
		}

		if (scenario === "stderr-crash") {
			process.stderr.write("FATAL_PROMPT_REASON: upstream model refused\n");
			await Bun.sleep(20);
			process.exit(9);
		}

		if (scenario === "mcp-verify") {
			const httpServer = this.#mcpServers.find(
				(s): s is Extract<McpServer, { type: "http" | "sse" | "acp" }> => s.type === "http",
			);
			const authHeader = httpServer?.headers.find(h => h.name.toLowerCase() === "authorization")?.value ?? "";
			let listedTools: string[] = [];
			let mcpStatus = 0;
			if (httpServer && authHeader) {
				const res = await fetch(httpServer.url, {
					method: "POST",
					headers: {
						"content-type": "application/json",
						authorization: authHeader,
					},
					body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
				});
				mcpStatus = res.status;
				if (res.ok) {
					const json = (await res.json()) as { result?: { tools?: Array<{ name: string }> } };
					listedTools = (json.result?.tools ?? []).map(t => t.name);
				}
			}
			const envHasToken = Boolean(process.env.MUSEPI_MCP_URL && process.env.MUSEPI_MCP_TOKEN);
			await notify({
				sessionUpdate: "agent_message_chunk",
				content: {
					type: "text",
					text: JSON.stringify({
						cwd: this.#cwd,
						hasMetaPrompt: this.#metaSystemPrompt.length > 0,
						metaPromptSample: this.#metaSystemPrompt.slice(-200),
						inlineHasInstructions: allText.includes("<system-instructions>"),
						mcpType: httpServer?.type ?? null,
						mcpStatus,
						mcpToolCount: listedTools.length,
						envHasToken,
					}),
				},
			} as never);
			return { stopReason: "end_turn" as const };
		}

		await notify({
			sessionUpdate: "agent_message_chunk",
			content: { type: "text", text: `echo:${allText} mode:${this.#modeId} model:${this.#modelId}` },
		} as never);
		return { stopReason: "end_turn" as const };
	}

	async cancel() {
		// ignore-cancel deliberately does not resolve prompt
	}
}

const agent = new ExtendedFakeAgent();
const transport = ndJsonStream(stream.Writable.toWeb(process.stdout), stream.Readable.toWeb(process.stdin));
new AgentSideConnection(connection => {
	agent.setConnection(connection);
	return agent;
}, transport);
