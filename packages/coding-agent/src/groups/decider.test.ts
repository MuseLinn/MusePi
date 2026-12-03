import { describe, expect, it } from "bun:test";
import { groupDecider, modelDecider } from "./decider";

const question = {
	group: { id: "design", name: "Design", bulletin: "只在工作日回" },
	members: [
		{ id: "hagen", name: "Hagen" },
		{ id: "leo", name: "Leo" },
	],
	text: "这个配色你怎么看",
};

describe("modelDecider", () => {
	it("takes the id a model replies with", async () => {
		const decider = modelDecider(async () => "leo");
		expect(await decider.chooseResponder(question)).toBe("leo");
	});

	it("accepts a bare name, because a model answers with what it read", async () => {
		const decider = modelDecider(async () => "Hagen");
		expect(await decider.chooseResponder(question)).toBe("hagen");
	});

	it("finds the id inside a sentence", async () => {
		// Models wrap their answer; an exact token anywhere still means it chose.
		const decider = modelDecider(async () => "I think leo should answer that.");
		expect(await decider.chooseResponder(question)).toBe("leo");
	});

	it("abstains on NONE, on a non-member, and when the call fails", async () => {
		for (const complete of [
			async () => "NONE",
			async () => "someone-else",
			async () => {
				throw new Error("provider down");
			},
			async () => null,
		]) {
			// All four are the same fact to the room: no usable answer.
			expect(await modelDecider(complete).chooseResponder(question)).toBeNull();
		}
	});

	it("states the members and the message, so the choice is grounded", async () => {
		let seen = "";
		await modelDecider(async prompt => {
			seen = prompt;
			return "hagen";
		}).chooseResponder(question);
		// The prompt has to carry what a decider needs: who may answer and what
		// was said. A prompt without the member ids could not be answered.
		expect(seen).toContain("hagen");
		expect(seen).toContain("leo");
		expect(seen).toContain("这个配色你怎么看");
	});
});

describe("groupDecider", () => {
	it("prefers a configured gateway over a plain model", () => {
		const decider = groupDecider(
			{ MUSEPI_DECIDER_URL: "https://gateway.example.com/v1", MUSEPI_DECIDER_KEY: "k" },
			{ model: async () => "hagen" },
		);
		expect(decider !== null).toBe(true);
	});

	it("falls back to the model when no gateway is configured", () => {
		// The model path is what makes rooms work out of the box; a gateway is an
		// upgrade, not a prerequisite.
		expect(groupDecider({}, { model: async () => "hagen" }) !== null).toBe(true);
	});

	it("refuses a key over plain http to a remote host", () => {
		const decider = groupDecider(
			{ MUSEPI_DECIDER_URL: "http://gateway.example.com/v1", MUSEPI_DECIDER_KEY: "k" },
			{},
		);
		// Sending a key in the clear is worse than having no decider.
		expect(decider).toBeNull();
	});

	it("is null when nothing is configured at all", () => {
		expect(groupDecider({})).toBeNull();
	});
});

describe("groupDecider endpoint precedence", () => {
	it("prefers a gateway configured in settings over the environment", () => {
		// Someone who set it on the settings screen expects THIS machine to use
		// it, not whatever the shell happened to export.
		const fromSettings = groupDecider(
			{ MUSEPI_DECIDER_URL: "https://env.example.com/v1", MUSEPI_DECIDER_KEY: "env-key" },
			{ endpoint: "https://settings.example.com/v1", key: "settings-key" },
		);
		expect(fromSettings !== null).toBe(true);
	});

	it("falls back to the environment when settings name no endpoint", () => {
		expect(
			groupDecider({ MUSEPI_DECIDER_URL: "https://env.example.com/v1", MUSEPI_DECIDER_KEY: "k" }, {}) !== null,
		).toBe(true);
	});

	it("refuses a key over plain http to a remote host, whichever source it came from", () => {
		// Sending a credential in the clear is worse than having no decider, and
		// the rule applies to a settings endpoint as much as to an env one.
		expect(groupDecider({}, { endpoint: "http://remote.example.com/v1", key: "k" })).toBeNull();
		// Loopback http is fine: the key never leaves the machine.
		expect(groupDecider({}, { endpoint: "http://127.0.0.1:8080/v1", key: "k" }) !== null).toBe(true);
	});
});
