import { describe, expect, it } from "bun:test";
import { connectorOffSetForBot, filterToolsForBot } from "./bot-filter";
import type { ConnectorStateFile } from "./types";

const state = {
	version: 1,
	connectors: {
		alpha: { enabled: true, offFor: ["chief"] },
		beta: { enabled: true },
		gamma: { enabled: true, offFor: ["other-bot"] },
	},
} as ConnectorStateFile;

describe("connectorOffSetForBot", () => {
	it("collects only this bot's opt-outs", () => {
		expect([...connectorOffSetForBot(state, "chief")]).toEqual(["alpha"]);
		expect([...connectorOffSetForBot(state, "other-bot")]).toEqual(["gamma"]);
		expect(connectorOffSetForBot(state, "nobody").size).toBe(0);
	});
});

describe("filterToolsForBot", () => {
	const tool = (name: string, mcpServerName?: string) => ({ name, mcpServerName });

	it("drops tools of opted-out connectors, keeps everything else", () => {
		const tools = [
			tool("read"),
			tool("alpha_search", "connector:alpha"),
			tool("beta_search", "connector:beta"),
			tool("hand-made", "my-own-server"),
		];
		const kept = filterToolsForBot(tools, new Set(["alpha"]));
		expect(kept.map(t => t.name)).toEqual(["read", "beta_search", "hand-made"]);
	});

	it("is a pass-through when nothing is opted out", () => {
		const tools = [tool("a", "connector:alpha")];
		expect(filterToolsForBot(tools, new Set()).map(t => t.name)).toEqual(["a"]);
	});
});
