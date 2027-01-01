import { describe, expect, test } from "bun:test";
import { BUILTIN_SLASH_COMMAND_DEFS, lookupBuiltinSlashCommand } from "../../src/slash-commands/builtin-registry";
import {
	buildBoostPrompt,
	buildSwarmPrompt,
	buildTeamworkPrompt,
	parseBoostArgs,
	parseSwarmArgs,
	parseTeamworkArgs,
} from "../../src/slash-commands/helpers/orchestration-modes";
import type { SlashCommandRuntime } from "../../src/slash-commands/types";

function createStubRuntime(): { runtime: SlashCommandRuntime; outputs: string[] } {
	const outputs: string[] = [];
	const runtime = {
		cwd: process.cwd(),
		output: (text: string) => {
			outputs.push(text);
		},
	} as unknown as SlashCommandRuntime;
	return { runtime, outputs };
}

describe("L3 orchestration slash modes: /boost, /swarm, /teamwork", () => {
	test("registers boost, swarm, and teamwork in BUILTIN_SLASH_COMMAND_DEFS", () => {
		const names = new Set(BUILTIN_SLASH_COMMAND_DEFS.map(cmd => cmd.name));
		expect(names.has("boost")).toBe(true);
		expect(names.has("swarm")).toBe(true);
		expect(names.has("teamwork")).toBe(true);
	});

	test("parseBoostArgs parses --verify flag, clamps bounds, and rejects invalid options", () => {
		expect(parseBoostArgs("fix auth race")).toEqual({ task: "fix auth race", maxVerifyAttempts: 2 });
		expect(parseBoostArgs("--verify 4 refactor router")).toEqual({ task: "refactor router", maxVerifyAttempts: 4 });
		expect(parseBoostArgs("--verify=99 harden parser")).toEqual({ task: "harden parser", maxVerifyAttempts: 5 });
		expect(parseBoostArgs("--verify 0 check")).toEqual({ task: "check", maxVerifyAttempts: 1 });
		expect(parseBoostArgs("--verify abc check").error).toContain("Invalid --verify");
		expect(parseBoostArgs("--bogus check").error).toContain("Unknown option");
	});

	test("parseSwarmArgs parses --workers and --board flags and clamps workers to 2..8", () => {
		expect(parseSwarmArgs("audit all modules")).toEqual({
			task: "audit all modules",
			workers: 3,
			boardId: "swarm",
		});
		expect(parseSwarmArgs("--workers 5 --board release-1 migrate endpoints")).toEqual({
			task: "migrate endpoints",
			workers: 5,
			boardId: "release-1",
		});
		expect(parseSwarmArgs("--workers=1 --board=b2 run checks")).toEqual({
			task: "run checks",
			workers: 2,
			boardId: "b2",
		});
		expect(parseSwarmArgs("--workers=20 run checks")).toEqual({
			task: "run checks",
			workers: 8,
			boardId: "swarm",
		});
		expect(parseSwarmArgs("--workers nope task").error).toContain("Invalid --workers");
		expect(parseSwarmArgs("--board").error).toContain("Missing --board");
	});

	test("parseTeamworkArgs parses --gate / --approve and supports -- separator", () => {
		expect(parseTeamworkArgs("add telemetry")).toEqual({ task: "add telemetry", requireGate: false });
		expect(parseTeamworkArgs("--gate redesign storage")).toEqual({ task: "redesign storage", requireGate: true });
		expect(parseTeamworkArgs("--approve ship feature")).toEqual({ task: "ship feature", requireGate: true });
		expect(parseTeamworkArgs("-- --not-a-flag literal")).toEqual({
			task: "--not-a-flag literal",
			requireGate: false,
		});
		expect(parseTeamworkArgs("--unknown x").error).toContain("Unknown option");
	});

	test("prompt builders embed structured mode tags and task payload", () => {
		const boostPrompt = buildBoostPrompt(parseBoostArgs("--verify 3 fix tests"));
		expect(boostPrompt).toContain('<orchestration-mode mode="boost" max-verify-attempts="3">');
		expect(boostPrompt).toContain("fix tests");

		const swarmPrompt = buildSwarmPrompt(parseSwarmArgs("--workers 4 --board audit-1 scan packages"));
		expect(swarmPrompt).toContain('<orchestration-mode mode="swarm" workers="4" board="audit-1">');
		expect(swarmPrompt).toContain("SharedBoard `audit-1`");
		expect(swarmPrompt).toContain("scan packages");

		const teamworkPrompt = buildTeamworkPrompt(parseTeamworkArgs("--gate refactor db"));
		expect(teamworkPrompt).toContain('<orchestration-mode mode="teamwork" gate="required">');
		expect(teamworkPrompt).toContain("Approval Gate");
		expect(teamworkPrompt).toContain("refactor db");
	});

	test("slash handlers return usage when empty and return orchestration prompt when given a task", async () => {
		for (const [name, sampleArgs, expectedTag] of [
			["boost", "--verify 3 fix flaky test", 'mode="boost"'],
			["swarm", "--workers 4 audit plugins", 'mode="swarm"'],
			["teamwork", "--gate migrate schema", 'mode="teamwork"'],
		] as const) {
			const spec = lookupBuiltinSlashCommand(name);
			expect(spec?.handle).toBeDefined();

			const emptyRun = createStubRuntime();
			const emptyResult = await spec!.handle!({ name, args: "", text: `/${name}` }, emptyRun.runtime);
			expect(emptyResult).toEqual({ consumed: true });
			expect(emptyRun.outputs[0]).toContain(`Usage: /${name}`);

			const taskRun = createStubRuntime();
			const taskResult = await spec!.handle!(
				{ name, args: sampleArgs, text: `/${name} ${sampleArgs}` },
				taskRun.runtime,
			);
			expect(taskResult && typeof taskResult === "object" && "prompt" in taskResult).toBe(true);
			const prompt = taskResult && typeof taskResult === "object" && "prompt" in taskResult ? taskResult.prompt : "";
			expect(prompt).toContain(expectedTag);
		}
	});
});
