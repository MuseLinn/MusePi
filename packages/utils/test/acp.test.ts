import { describe, expect, it } from "bun:test";
import {
	type Agent,
	AgentSideConnection,
	type AnyMessage,
	type Client,
	ClientSideConnection,
	ndJsonStream,
	RequestError,
	RpcConnection,
	schema,
} from "../src/acp";

function transportPair() {
	const leftToRight = new TransformStream<Uint8Array, Uint8Array>();
	const rightToLeft = new TransformStream<Uint8Array, Uint8Array>();
	return {
		left: ndJsonStream(leftToRight.writable, rightToLeft.readable),
		right: ndJsonStream(rightToLeft.writable, leftToRight.readable),
	};
}

describe("ACP JSON-RPC transport", () => {
	it("round-trips requests, notifications, and errors", async () => {
		const pair = transportPair();
		const updates: unknown[] = [];
		const updateReceived = Promise.withResolvers<void>();
		const client: Client = {
			requestPermission: async () => ({ outcome: { outcome: "cancelled" } }),
			sessionUpdate: async update => {
				updates.push(update);
				updateReceived.resolve();
			},
		};
		const clientConnection = new ClientSideConnection(() => client, pair.left);
		let agentConnection: AgentSideConnection;
		const agent: Agent = {
			initialize: params => ({ protocolVersion: params.protocolVersion }),
			newSession: async () => ({ sessionId: "session-1" }),
			prompt: async params => {
				if (params.prompt.length === 0) throw RequestError.invalidParams({ field: "prompt" });
				await agentConnection.requestPermission({
					sessionId: params.sessionId,
					toolCall: { toolCallId: "tool-1" },
					options: [],
				});
				return { stopReason: "end_turn" };
			},
			cancel: async () => {},
		};
		agentConnection = new AgentSideConnection(() => agent, pair.right);

		await expect(clientConnection.initialize({ protocolVersion: 1, clientCapabilities: {} })).resolves.toEqual({
			protocolVersion: 1,
		});
		await agentConnection.sessionUpdate({ sessionId: "session-1", update: { sessionUpdate: "plan", entries: [] } });
		await updateReceived.promise;
		expect(updates).toHaveLength(1);
		await expect(
			clientConnection.prompt({
				sessionId: "session-1",
				prompt: [{ type: "text", text: "nested request" }],
			}),
		).resolves.toEqual({ stopReason: "end_turn" });
		await expect(clientConnection.prompt({ sessionId: "session-1", prompt: [] })).rejects.toMatchObject({
			code: -32602,
			data: { field: "prompt" },
		});
	});

	it("correlates out-of-order responses", async () => {
		const requests = new TransformStream<AnyMessage, AnyMessage>();
		const responses = new TransformStream<AnyMessage, AnyMessage>();
		const connection = new RpcConnection(
			{ writable: requests.writable, readable: responses.readable },
			() => undefined,
		);
		const reader = requests.readable.getReader();
		const writer = responses.writable.getWriter();
		const first = connection.request<string>("first");
		const second = connection.request<string>("second");
		const firstMessage = await reader.read();
		const secondMessage = await reader.read();
		if (firstMessage.done || secondMessage.done || !("id" in firstMessage.value) || !("id" in secondMessage.value))
			throw new Error("Expected requests");
		await writer.write({ jsonrpc: "2.0", id: secondMessage.value.id, result: "two" });
		await writer.write({ jsonrpc: "2.0", id: firstMessage.value.id, result: "one" });
		await expect(Promise.all([first, second])).resolves.toEqual(["one", "two"]);
		reader.releaseLock();
		writer.releaseLock();
	});

	it("decodes split and batched NDJSON frames", async () => {
		const bytes = new TransformStream<Uint8Array, Uint8Array>();
		const output = new TransformStream<Uint8Array, Uint8Array>();
		const stream = ndJsonStream(output.writable, bytes.readable);
		const writer = bytes.writable.getWriter();
		const reader = stream.readable.getReader();
		await writer.write(new TextEncoder().encode('{"jsonrpc":"2.0","method":"a","par'));
		await writer.write(new TextEncoder().encode('ams":{}}\n{"jsonrpc":"2.0","method":"b"}\n'));
		expect(await reader.read()).toMatchObject({ value: { method: "a", params: {} } });
		expect(await reader.read()).toMatchObject({ value: { method: "b" } });
		writer.releaseLock();
		reader.releaseLock();
	});

	it("skips stray non-JSON stdout lines when onInvalidLine is supplied", async () => {
		const bytes = new TransformStream<Uint8Array, Uint8Array>();
		const output = new TransformStream<Uint8Array, Uint8Array>();
		const invalidLines: string[] = [];
		const stream = ndJsonStream(output.writable, bytes.readable, {
			onInvalidLine: line => invalidLines.push(line),
		});
		const writer = bytes.writable.getWriter();
		const reader = stream.readable.getReader();
		await writer.write(
			new TextEncoder().encode(
				'banner line\n{"not":"jsonrpc"}\n{"jsonrpc":"2.0","method":"ok","params":{}}\ntrailing noise',
			),
		);
		await writer.close();
		expect(await reader.read()).toMatchObject({ value: { method: "ok", params: {} } });
		expect(await reader.read()).toEqual({ done: true, value: undefined });
		expect(invalidLines).toEqual(["banner line", '{"not":"jsonrpc"}', "trailing noise"]);
		reader.releaseLock();
	});

	it("delivers async notifications strictly FIFO while concurrent requests complete", async () => {
		const incoming = new TransformStream<AnyMessage, AnyMessage>();
		const outgoing = new TransformStream<AnyMessage, AnyMessage>();
		const firstStarted = Promise.withResolvers<void>();
		const releaseFirst = Promise.withResolvers<void>();
		const allDone = Promise.withResolvers<void>();
		const order: string[] = [];

		new RpcConnection({ writable: outgoing.writable, readable: incoming.readable }, async (method, params) => {
			if (method === "notify") {
				const tag = (params as { tag: string }).tag;
				order.push(`start:${tag}`);
				if (tag === "1") {
					firstStarted.resolve();
					await releaseFirst.promise;
				}
				order.push(`end:${tag}`);
				if (tag === "2") allDone.resolve();
				return;
			}
			return `req:${method}`;
		});

		const inWriter = incoming.writable.getWriter();
		const outReader = outgoing.readable.getReader();
		await inWriter.write({ jsonrpc: "2.0", method: "notify", params: { tag: "1" } });
		await firstStarted.promise;
		await inWriter.write({ jsonrpc: "2.0", method: "notify", params: { tag: "2" } });
		await inWriter.write({ jsonrpc: "2.0", id: 7, method: "ping" });

		const response = await outReader.read();
		expect(response.value).toEqual({ jsonrpc: "2.0", id: 7, result: "req:ping" });
		expect(order).toEqual(["start:1"]);

		releaseFirst.resolve();
		await allDone.promise;
		expect(order).toEqual(["start:1", "end:1", "start:2", "end:2"]);
		inWriter.releaseLock();
		outReader.releaseLock();
	});

	it("matches the SDK error-code fixtures", () => {
		expect([
			RequestError.parseError().toErrorResponse(),
			RequestError.invalidRequest().toErrorResponse(),
			RequestError.methodNotFound("missing").toErrorResponse(),
			RequestError.invalidParams().toErrorResponse(),
			RequestError.internalError().toErrorResponse(),
			RequestError.requestCancelled().toErrorResponse(),
			RequestError.authRequired().toErrorResponse(),
			RequestError.resourceNotFound("file:///missing").toErrorResponse(),
		]).toEqual([
			{ code: -32700, message: "Parse error" },
			{ code: -32600, message: "Invalid request" },
			{ code: -32601, message: '"Method not found": missing', data: { method: "missing" } },
			{ code: -32602, message: "Invalid params" },
			{ code: -32603, message: "Internal error" },
			{ code: -32800, message: "Request cancelled" },
			{ code: -32000, message: "Authentication required" },
			{ code: -32002, message: "Resource not found: file:///missing", data: { uri: "file:///missing" } },
		]);
	});
});

describe("ACP runtime schemas", () => {
	it("accepts valid protocol vectors", () => {
		expect(schema.zNewSessionResponse.safeParse({ sessionId: "s" }).success).toBe(true);
		expect(schema.zPromptResponse.safeParse({ stopReason: "end_turn" }).success).toBe(true);
		expect(
			schema.zSessionNotification.safeParse({
				sessionId: "s",
				update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ok" } },
			}).success,
		).toBe(true);
	});

	it("rejects malformed protocol vectors", () => {
		expect(schema.zNewSessionResponse.safeParse({ sessionId: 4 }).success).toBe(false);
		expect(schema.zPromptResponse.safeParse({ stopReason: "done" }).success).toBe(false);
		expect(
			schema.zSessionNotification.safeParse({
				sessionId: "s",
				update: { sessionUpdate: "agent_message_chunk", content: { type: "text" } },
			}).success,
		).toBe(false);
	});
});
