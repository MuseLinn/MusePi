import { describe, expect, it } from "bun:test";
import {
	type EngineOptionLabels,
	engineSwitchNotes,
	type LocalEngineRowView,
	localEngineEffortSelector,
	localEngineOptions,
	localEngineRouteParts,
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
			{ value: "local:codex", label: "Engine default (CLI default)" },
			{ value: "local:codex/group/deepseek-v4.1-flash", label: "干活DeepSeek V4.1 Flash · routing group" },
			{ value: "local:codex/auto/glm-5.4", label: "GLM-5.4 · routing group" },
		]);
	});

	it("plain-string models from older daemons read as id==label", () => {
		const options = localEngineOptions([{ ...codexRow, models: ["sonnet"] }], labels);
		expect(options[0].children).toEqual([
			{ value: "local:codex", label: "Engine default (CLI default)" },
			{ value: "local:codex/sonnet", label: "sonnet" },
		]);
	});
});

describe("engineSwitchNotes model line (W522)", () => {
	const base = {
		history: "H",
		memory: "M",
		rooms: "R",
		localMcp: "L",
		signIn: "S",
		privateSide: "P",
		localDefault: "CLI default",
	};
	const opencodeRow: LocalEngineRowView = {
		id: "opencode",
		name: "OpenCode",
		kind: "acp",
		detected: true,
		loginState: true,
		drivable: true,
		models: [{ id: "magpie/group/deepseek-v4.1-flash-1214", label: "magpie / DeepSeek V4.1 Flash" }],
	};

	it("names the target local engine and keeps a slashy model id intact", () => {
		const notes = engineSwitchNotes(
			{ ...base, model: "Model: {model}" },
			[codexRow, opencodeRow],
			"local:opencode/magpie/group/deepseek-v4.1-flash-1214",
		);
		expect(notes.join("\n")).toContain("Model: OpenCode · magpie/group/deepseek-v4.1-flash-1214");
		expect(notes).toContain("L");
		expect(notes).toContain("P");
	});

	it("marks a local CLI-default route by the engine default wording", () => {
		const notes = engineSwitchNotes({ ...base, model: "Model: {model}" }, [codexRow], "local:codex");
		expect(notes.join("\n")).toContain("Model: Codex · CLI default");
	});

	it("appends the target thinking effort when present", () => {
		const notes = engineSwitchNotes(
			{ ...base, model: "Model: {model}" },
			[opencodeRow],
			"local:opencode/magpie/group/deepseek-v4.1-flash-1214",
			undefined,
			"turbo",
		);
		expect(notes.join("\n")).toContain("Model: OpenCode · magpie/group/deepseek-v4.1-flash-1214 · turbo");
	});

	it("omits local warnings when the target is the built-in engine and shows its model", () => {
		const notes = engineSwitchNotes(
			{ ...base, model: "Model: {model}" },
			[codexRow],
			"",
			"magpie/group/deepseek-v4.1-flash-1214:high",
		);
		const text = notes.join("\n");
		expect(text).toContain("Model: magpie/group/deepseek-v4.1-flash-1214:high");
		expect(text).not.toContain("L");
		expect(text).not.toContain("P");
		expect(text).not.toContain("S");
	});

	it("keeps the sign-in warning only for a local target the CLI reports signed out", () => {
		const signedOut = { ...codexRow, loginState: false };
		const local = engineSwitchNotes({ ...base, model: "Model: {model}" }, [signedOut], "local:codex");
		expect(local).toContain("S");
		const builtin = engineSwitchNotes({ ...base, model: "Model: {model}" }, [signedOut], "", "mock/model");
		expect(builtin).not.toContain("S");
	});

	it("treats every non-local route as built-in: no local warnings, target model still shown", () => {
		const signedOut = { ...codexRow, loginState: false };
		const notes = engineSwitchNotes({ ...base, model: "Model: {model}" }, [signedOut], "opencode", "mock/model");
		expect(notes.join("\n")).toContain("Model: mock/model");
		expect(notes).not.toContain("L");
		expect(notes).not.toContain("S");
		expect(notes).not.toContain("P");
	});

	it("selects the local effort ladder selector by `local:<engine>[/<model>]`", () => {
		expect(localEngineRouteParts("local:opencode/magpie/group/model:max")).toEqual({
			engineId: "opencode",
			model: "magpie/group/model:max",
		});
		expect(localEngineRouteParts("local:opencode")).toEqual({ engineId: "opencode" });
		expect(localEngineRouteParts("")).toBeNull();
		expect(localEngineEffortSelector("local:opencode/magpie/group/model")).toBe("local:opencode/magpie/group/model");
		expect(localEngineEffortSelector("local:opencode")).toBe("local:opencode");
		expect(localEngineEffortSelector("")).toBe("");
	});
});
