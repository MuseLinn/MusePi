import { describe, expect, it } from "bun:test";
import * as AIError from "@musepi/pi-ai/error";

describe("malformed tool call classification", () => {
	it.each([
		"Provider returned error: malformed_tool_call",
		"Gemini interaction ended with status failed: malformed_tool_call",
		"finish_reason: MALFORMED_FUNCTION_CALL",
		"malformed.tool.call",
	])("classifies %s as a malformed call and retryable transient", message => {
		const id = AIError.classify(new Error(message));
		expect(AIError.is(id, AIError.Flag.MalformedFunctionCall)).toBe(true);
		expect(AIError.is(id, AIError.Flag.Transient)).toBe(true);
		expect(AIError.retriable(id)).toBe(true);
	});
});
