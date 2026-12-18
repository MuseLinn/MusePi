import { describe, expect, it } from "bun:test";
import {
	type EngineOptionLabels,
	type LocalEngineRowView,
	localEngineOptions,
} from "@musepi/client-ui-agents/src/client/model-picker";

/**
 * Picker grouping with named-account profiles (W338): profile rows nest
 * under their base CLI group (own login dot/state + model sub-rows with
 * profiled values); the global account keeps its model children; group
 * values stay the bare engine ids the switch notes key off.
 */

const labels: EngineOptionLabels = {
	notDetected: "Not detected",
	signedIn: "Signed in",
	signInNeeded: "Sign-in needed",
	loginUnknown: "Unknown",
	noDriver: "No driver",
	defaultSource: "CLI default source",
};

const row = (over: Partial<LocalEngineRowView>): LocalEngineRowView => ({
	id: "claude",
	name: "Claude Code",
	kind: "claude",
	detected: true,
	loginState: true,
	drivable: true,
	...over,
});

describe("localEngineOptions profile grouping", () => {
	it("nests profile children before global models with profiled values", () => {
		const options = localEngineOptions(
			[
				row({ models: ["sonnet", "opus"] }),
				row({
					id: "claude@work",
					profileId: "work",
					profileName: "Work",
					loginState: false,
					models: ["haiku"],
				}),
				row({ id: "codex", name: "Codex", kind: "codex", loginState: null }),
			],
			labels,
		);
		expect(options.map(option => option.value)).toEqual(["claude", "codex"]);
		const claude = options[0];
		expect(claude.label).toBe("Claude Code");
		expect(claude.children?.map(child => child.value)).toEqual([
			"local:claude@work",
			"local:claude",
			"local:claude/sonnet",
			"local:claude/opus",
		]);
		const work = claude.children?.[0];
		expect(work?.label).toBe("Work");
		expect(work?.dot).toBe("warn");
		expect(work?.children?.map(child => child.value)).toEqual(["local:claude@work/haiku"]);
	});

	it("a profile without models falls back to its CLI-default child", () => {
		const options = localEngineOptions(
			[row({}), row({ id: "claude@work", profileId: "work", profileName: "Work", detected: false })],
			labels,
		);
		const work = options[0].children?.[0];
		expect(work?.disabled).toBe(true);
		expect(work?.children).toEqual([
			{ value: "local:claude@work", label: "Engine default (CLI default)", description: labels.defaultSource },
		]);
	});

	it("keeps the CLI-default binding selectable beside enumerated models", () => {
		const options = localEngineOptions([row({ models: ["sonnet"] })], labels);
		expect(options).toHaveLength(1);
		// `local:<engine>` is a valid stored binding (CLI default); without a
		// matching child a bot on it showed its raw route in the trigger.
		expect(options[0].children?.map(child => child.value)).toEqual(["local:claude", "local:claude/sonnet"]);
		const fallback = options[0].children?.[0];
		expect(fallback?.label).toBe("Engine default (CLI default)");
		expect(fallback?.description).toBeUndefined();
	});
});
