import { describe, expect, it } from "bun:test";
import {
	type EngineOptionLabels,
	engineSwitchNotes,
	engineSwitchSummary,
	localEngineDefaultModelLabel,
	localEngineEffortSelector,
	localEngineOptions,
	localEngineRouteParts,
	type LocalEngineRowView,
	requiresBotEngineSwitch,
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

describe("engineSwitchSummary (W530 structured dialog data)", () => {
	const labels = {
		history: "已有会话继续使用旧引擎",
		memory: "记忆与人格笔记不变",
		rooms: "房间在下一段切到新引擎",
		localMcp: "本地引擎够不到共享 MCP 与技能",
		signIn: "该 CLI 报告未登录",
		privateSide: "private 隐私不覆盖本地 CLI 自有工具",
		localDefault: "该引擎的默认模型（CLI 默认）",
		builtin: "内置引擎",
		defaultModel: "引擎默认",
	};
	const opencode: LocalEngineRowView = {
		id: "opencode",
		name: "OpenCode",
		kind: "acp",
		detected: true,
		loginState: true,
		drivable: true,
		models: [{ id: "magpie/group/model", label: "Magpie" }],
	};
	const signedOut: LocalEngineRowView = { ...opencode, id: "codex", name: "Codex", loginState: false };

	it("local model target keeps slashy ids, effort, and only localMcp + privateSide when signed in", () => {
		const summary = engineSwitchSummary(
			labels,
			[opencode],
			"local:opencode/magpie/group/deepseek-v4.1-flash-1214",
			undefined,
			"turbo",
		);
		expect(summary.target).toEqual({
			engine: "OpenCode",
			model: "magpie/group/deepseek-v4.1-flash-1214",
			defaultModel: false,
			local: true,
			effort: "turbo",
		});
		expect(summary.kept).toEqual([labels.history, labels.memory]);
		expect(summary.changes).toEqual([labels.rooms]);
		expect(summary.warnings).toEqual([
			{ kind: "localMcp", text: labels.localMcp },
			{ kind: "privateSide", text: labels.privateSide },
		]);
	});

	it("local CLI-default target flags defaultModel and adds the sign-in warning only when loginState is false", () => {
		const signedOutSummary = engineSwitchSummary(labels, [signedOut], "local:codex");
		expect(signedOutSummary.target).toEqual({
			engine: "Codex",
			model: labels.localDefault,
			defaultModel: true,
			local: true,
		});
		expect(signedOutSummary.target.effort).toBeUndefined();
		expect(signedOutSummary.warnings.map(w => w.kind)).toEqual(["localMcp", "signIn", "privateSide"]);

		const signedIn = engineSwitchSummary(labels, [opencode], "local:opencode");
		expect(signedIn.target.defaultModel).toBe(true);
		expect(signedIn.warnings.map(w => w.kind)).toEqual(["localMcp", "privateSide"]);
	});

	it("unknown local engine ids fall back to the id and never invent a sign-in warning", () => {
		const summary = engineSwitchSummary(labels, [signedOut], "local:mystery/model");
		expect(summary.target.engine).toBe("mystery");
		expect(summary.target.model).toBe("model");
		expect(summary.target.local).toBe(true);
		expect(summary.warnings.map(w => w.kind)).toEqual(["localMcp", "privateSide"]);
	});

	it("built-in target shows the built-in engine name + chosen model and carries no local warnings", () => {
		const summary = engineSwitchSummary(labels, [signedOut], "", "mock/alpha:high");
		expect(summary.target).toEqual({
			engine: labels.builtin,
			model: "mock/alpha:high",
			defaultModel: false,
			local: false,
		});
		expect(summary.kept).toEqual([labels.history, labels.memory]);
		expect(summary.changes).toEqual([labels.rooms]);
		expect(summary.warnings).toEqual([]);
	});

	it("built-in target without a model names the engine default; any non-local route counts as built-in", () => {
		expect(engineSwitchSummary(labels, [signedOut], "").target).toEqual({
			engine: labels.builtin,
			model: labels.defaultModel,
			defaultModel: true,
			local: false,
		});
		const otherBuiltin = engineSwitchSummary(labels, [signedOut], "opencode", "mock/model");
		expect(otherBuiltin.target.local).toBe(false);
		expect(otherBuiltin.warnings).toEqual([]);
		expect(otherBuiltin.target.model).toBe("mock/model");
	});

	it("surfaces detected local defaultModel on default rows and engineSwitchSummary", () => {
		const withDefault: LocalEngineRowView = {
			...opencode,
			defaultModel: { id: "magpie/opencode-go/muse-ember-1.1", label: "Muse Ember 1.1" },
		};
		expect(localEngineDefaultModelLabel(withDefault)).toBe("Muse Ember 1.1");
		const [group] = localEngineOptions([withDefault], {
			notDetected: "Not detected",
			signedIn: "Signed in",
			signInNeeded: "Sign-in needed",
			loginUnknown: "Unknown",
			noDriver: "No driver",
			defaultSource: "CLI default source",
			defaultModel: "CLI default",
		});
		expect(group?.children?.[0]?.label).toBe("CLI default · Muse Ember 1.1");
		expect(group?.children?.[0]?.triggerLabel).toBe("OpenCode · Muse Ember 1.1");
		const summary = engineSwitchSummary(labels, [withDefault], "local:opencode");
		expect(summary.target.defaultModel).toBe(true);
		expect(summary.target.model).toBe(`${labels.localDefault} · Muse Ember 1.1`);
	});
});

describe("requiresBotEngineSwitch", () => {
	it("skips engine switch confirmation/part-roll when switching models or reverting to CLI default within the same local runtime", () => {
		expect(requiresBotEngineSwitch("local:opencode/magpie/a", "local:opencode/magpie/b")).toBe(false);
		expect(requiresBotEngineSwitch("local:opencode", "local:opencode/magpie/a")).toBe(false);
		expect(requiresBotEngineSwitch("local:opencode/magpie/a", "local:opencode")).toBe(false);
		expect(requiresBotEngineSwitch("local:opencode/magpie/a", "local:opencode/magpie/a")).toBe(false);
	});

	it("still requires engine switch for cross-engine switches", () => {
		expect(requiresBotEngineSwitch("local:opencode/magpie/a", "local:codex/gpt-5")).toBe(true);
		expect(requiresBotEngineSwitch("", "local:opencode/magpie/a")).toBe(true);
		expect(requiresBotEngineSwitch("local:opencode/magpie/a", "")).toBe(true);
	});
});
