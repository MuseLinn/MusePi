import { describe, expect, test } from "bun:test";
import { serializeHarmonySettingsAgentResult } from "../src/lib/harmony-settings-agent";

describe("HarmonyOS settings-agent JSON contract", () => {
	test("maps a proposal result onto kind/reply/proposals with string values", () => {
		const json = serializeHarmonySettingsAgentResult(
			{
				status: "proposal",
				model: "anthropic/claude",
				reply: "Turn on notifications",
				section: "notifications",
				proposals: [{ key: "notifications", value: true, reason: "user asked" }],
			},
			"auto",
		);
		expect(JSON.parse(json)).toEqual({
			kind: "proposal",
			reply: "Turn on notifications",
			proposals: [{ key: "notifications", value: "true", reason: "user asked" }],
			section: "notifications",
			model: "anthropic/claude",
			errorCode: "",
		});
	});

	test("maps offline and aborted results without inventing a proposal", () => {
		expect(
			JSON.parse(
				serializeHarmonySettingsAgentResult(
					{ status: "offline", model: "auto", message: "Connect a computer first" },
					"auto",
				),
			),
		).toMatchObject({ kind: "offline", reply: "Connect a computer first", errorCode: "offline", proposals: [] });
		expect(JSON.parse(serializeHarmonySettingsAgentResult(null, "auto"))).toMatchObject({
			kind: "error",
			errorCode: "aborted",
		});
	});
});
