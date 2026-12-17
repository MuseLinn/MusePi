import { describe, expect, it } from "bun:test";
import {
	type EngineOptionLabels,
	engineSwitchNotes,
	type LocalEngineRowView,
	localEngineOptions,
} from "@musepi/client-ui-agents/src/client/model-picker";

/**
 * Model true-selection surfaces (W339): catalog labels render while the
 * wire value keeps the slug; the switch confirmation names the selected
 * model; slashy routing-group ids survive the route round-trip.
 */

const labels: EngineOptionLabels = {
	notDetected: "Not detected",
	signedIn: "Signed in",
	signInNeeded: "Sign-in needed",
	loginUnknown: "Unknown",
	noDriver: "No driver",
	defaultSource: "CLI default source",
};

const codexRow: LocalEngineRowView = {
	id: "codex",
	name: "Codex",
	kind: "codex",
	detected: true,
	loginState: true,
	drivable: true,
	models: [
		{ id: "group/deepseek-v4.1-flash", label: "干活DeepSeek V4.1 Flash · routing group" },
		{ id: "auto/glm-5.4", label: "GLM-5.4 · routing group" },
	],
};

describe("localEngineOptions catalog labels", () => {
	it("labels children with catalog display names, values carry slugs", () => {
		const options = localEngineOptions([codexRow], labels);
		expect(options[0].children).toEqual([
			{ value: "local:codex", label: "CLI default" },
			{ value: "local:codex/group/deepseek-v4.1-flash", label: "干活DeepSeek V4.1 Flash · routing group" },
			{ value: "local:codex/auto/glm-5.4", label: "GLM-5.4 · routing group" },
		]);
	});

	it("plain-string models from older daemons read as id==label", () => {
		const options = localEngineOptions([{ ...codexRow, models: ["sonnet"] }], labels);
		expect(options[0].children).toEqual([
			{ value: "local:codex", label: "CLI default" },
			{ value: "local:codex/sonnet", label: "sonnet" },
		]);
	});
});

describe("engineSwitchNotes model line", () => {
	const base = {
		history: "H",
		memory: "M",
		rooms: "R",
		localMcp: "L",
		signIn: "S",
		privateSide: "P",
	};

	it("includes the pre-formatted model line when present", () => {
		const notes = engineSwitchNotes(
			{ ...base, model: "Model: group/deepseek-v4.1-flash" },
			[codexRow],
			"local:codex/group/deepseek-v4.1-flash",
		);
		expect(notes).toContain("Model: group/deepseek-v4.1-flash");
	});

	it("omits the model line for CLI-default routes", () => {
		const notes = engineSwitchNotes(base, [codexRow], "local:codex");
		expect(notes.join("\n")).not.toContain("Model:");
	});
});
