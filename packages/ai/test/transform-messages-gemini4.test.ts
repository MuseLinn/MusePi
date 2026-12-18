import { describe, expect, it } from "bun:test";
import { transformMessages } from "@musepi/pi-ai/providers/transform-messages";
import type { AssistantMessage, Message, Model, ToolResultMessage } from "@musepi/pi-ai/types";
import { buildModel } from "@musepi/pi-catalog/build";

function googleModel(id: string, api: "google-vertex" | "google-generative-ai" = "google-vertex") {
	return buildModel({
		id,
		name: id,
		api,
		provider: api === "google-vertex" ? "google-vertex" : "google",
		baseUrl: "https://example.com",
		reasoning: true,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 1_000_000,
		maxTokens: 32_000,
	});
}

const anthropicModel: Model<"anthropic-messages"> = buildModel({
	id: "claude-sonnet-4-5",
	name: "Claude Sonnet 4.5",
	api: "anthropic-messages",
	provider: "anthropic",
	baseUrl: "https://api.anthropic.com",
	reasoning: true,
	input: ["text"],
	cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
	contextWindow: 200_000,
	maxTokens: 8_192,
});

function assistant(content: AssistantMessage["content"], model: Model): AssistantMessage {
	return {
		role: "assistant",
		content,
		api: model.api,
		provider: model.provider,
		model: model.id,
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "toolUse",
		timestamp: 2,
	};
}

function toolResult(toolCallId: string, content: ToolResultMessage["content"]): ToolResultMessage {
	return {
		role: "toolResult",
		toolCallId,
		toolName: "read",
		content,
		isError: false,
		timestamp: 3,
	};
}

describe("transformMessages Gemini 4 message normalization", () => {
	it("folds user text after a tool result into the tool result on Gemini 4", () => {
		const gemini = googleModel("gemini-4-neon");
		const messages: Message[] = [
			{ role: "user", content: "start", timestamp: 1 },
			assistant([{ type: "toolCall", id: "call_1", name: "read", arguments: { path: "a" } }], gemini),
			toolResult("call_1", [{ type: "text", text: "file contents" }]),
			{ role: "user", content: "continue", timestamp: 4 },
		];

		const transformed = transformMessages(messages, gemini);
		expect(transformed.map(m => m.role)).toEqual(["user", "assistant", "toolResult"]);
		expect(transformed[2]).toMatchObject({
			role: "toolResult",
			toolCallId: "call_1",
			content: [
				{ type: "text", text: "file contents" },
				{ type: "text", text: "continue" },
			],
		});
	});

	it("folds in every position and leaves Gemini 3 and non-Gemini hosts untouched", () => {
		const buildMessages = (model: Model): Message[] => [
			{ role: "user", content: "start", timestamp: 1 },
			assistant([{ type: "toolCall", id: "call_1", name: "read", arguments: {} }], model),
			toolResult("call_1", [{ type: "text", text: "result" }]),
			{ role: "user", content: "after", timestamp: 4 },
			{ role: "user", content: "later", timestamp: 5 },
		];

		const gemini4 = googleModel("gemini-4-argon");
		const folded = transformMessages(buildMessages(gemini4), gemini4);
		expect(folded.map(m => m.role)).toEqual(["user", "assistant", "toolResult"]);
		expect(folded[2]).toMatchObject({
			content: [
				{ type: "text", text: "result" },
				{ type: "text", text: "after" },
				{ type: "text", text: "later" },
			],
		});

		for (const model of [googleModel("gemini-3.8-flash"), anthropicModel]) {
			const untouched = transformMessages(buildMessages(model), model);
			expect(untouched.map(m => m.role)).toEqual(["user", "assistant", "toolResult", "user", "user"]);
			expect(untouched[3]).toMatchObject({ role: "user", content: "after" });
		}
	});

	it("folds empty user text to nothing and keeps providerPayload-bearing turns separate", () => {
		const gemini = googleModel("gemini-4-hydrogen");
		const nativeUser: Message = {
			role: "user",
			content: "native",
			providerPayload: { type: "google-gemini-cli", data: {} } as never,
			timestamp: 5,
		};
		const messages: Message[] = [
			{ role: "user", content: "start", timestamp: 1 },
			assistant([{ type: "toolCall", id: "call_1", name: "read", arguments: {} }], gemini),
			toolResult("call_1", [{ type: "text", text: "result" }]),
			{ role: "user", content: "  ", timestamp: 4 },
			nativeUser,
		];

		const transformed = transformMessages(messages, gemini);
		expect(transformed.map(m => m.role)).toEqual(["user", "assistant", "toolResult", "user"]);
		expect(transformed[2]).toMatchObject({ content: [{ type: "text", text: "result" }] });
		expect(transformed[3]).toBe(nativeUser);
	});

	it("drops unparsed tool calls and their results for Gemini only", () => {
		const gemini = googleModel("gemini-4-neon");
		const messages: Message[] = [
			{ role: "user", content: "go", timestamp: 1 },
			assistant(
				[
					{ type: "text", text: "Working" },
					{
						type: "toolCall",
						id: "bad_1",
						name: "read",
						arguments: { __parseError: "Unexpected end", __rawJson: "{" },
					},
					{ type: "toolCall", id: "ok_1", name: "read", arguments: { path: "ok.ts" } },
				],
				gemini,
			),
			toolResult("bad_1", [{ type: "text", text: "bad result" }]),
			toolResult("ok_1", [{ type: "text", text: "ok result" }]),
		];

		const transformed = transformMessages(messages, gemini);
		const outAssistant = transformed.find((m): m is AssistantMessage => m.role === "assistant");
		expect(outAssistant?.content).toEqual([
			{ type: "text", text: "Working" },
			{ type: "toolCall", id: "ok_1", name: "read", arguments: { path: "ok.ts" } },
		]);
		expect(transformed.filter(m => m.role === "toolResult").map(m => m.toolCallId)).toEqual(["ok_1"]);

		const anthropicUntouched = transformMessages(messages, anthropicModel);
		const anthropicAssistant = anthropicUntouched.find((m): m is AssistantMessage => m.role === "assistant");
		expect(anthropicAssistant?.content.some(b => b.type === "toolCall" && b.id === "bad_1")).toBe(true);
	});
});
