/**
 * Thin L3 orchestration mode parsers and prompt builders for `/boost`, `/swarm`, and `/teamwork`.
 *
 * All three modes intentionally stay thin at L3 and delegate execution to MusePi's
 * shared L0/L1/L2 primitives (`BudgetGuard`, `IrcBus` + `SharedBoard`, `workflow/`
 * `ctx.gate` / `ctx.handoff` / `ctx.verify`, `task` with worktree isolation, and
 * `list_workflows` / `run_workflow`).
 */

export const BOOST_USAGE = "Usage: /boost [--verify <1-5>] <task>";
export const SWARM_USAGE = "Usage: /swarm [--workers <2-8>] [--board <id>] <task>";
export const TEAMWORK_USAGE = "Usage: /teamwork [--gate] <task>";

export interface ParsedBoostArgs {
	task: string;
	maxVerifyAttempts: number;
	error?: string;
}

export interface ParsedSwarmArgs {
	task: string;
	workers: number;
	boardId: string;
	error?: string;
}

export interface ParsedTeamworkArgs {
	task: string;
	requireGate: boolean;
	error?: string;
}

function clampInt(value: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, Math.trunc(value)));
}

function readLeadingToken(input: string): { token: string; rest: string } | undefined {
	const trimmed = input.trimStart();
	if (!trimmed) return undefined;
	const match = trimmed.match(/^(\S+)([\s\S]*)$/);
	if (!match) return undefined;
	return { token: match[1] ?? "", rest: (match[2] ?? "").trimStart() };
}

/** Parse `/boost [--verify <n>] <task>` arguments. */
export function parseBoostArgs(rawArgs: string): ParsedBoostArgs {
	let remaining = rawArgs.trim();
	let maxVerifyAttempts = 2;

	while (remaining.startsWith("--")) {
		const next = readLeadingToken(remaining);
		if (!next) break;
		if (next.token === "--") {
			remaining = next.rest;
			break;
		}
		if (next.token === "--verify") {
			const val = readLeadingToken(next.rest);
			const parsed = val ? Number.parseInt(val.token, 10) : Number.NaN;
			if (!val || !Number.isFinite(parsed) || !/^\d+$/.test(val.token)) {
				return { task: "", maxVerifyAttempts, error: `Invalid --verify value. ${BOOST_USAGE}` };
			}
			maxVerifyAttempts = clampInt(parsed, 1, 5);
			remaining = val.rest;
			continue;
		}
		if (next.token.startsWith("--verify=")) {
			const rawVal = next.token.slice("--verify=".length);
			const parsed = Number.parseInt(rawVal, 10);
			if (!Number.isFinite(parsed) || !/^\d+$/.test(rawVal)) {
				return { task: "", maxVerifyAttempts, error: `Invalid --verify value. ${BOOST_USAGE}` };
			}
			maxVerifyAttempts = clampInt(parsed, 1, 5);
			remaining = next.rest;
			continue;
		}
		return { task: "", maxVerifyAttempts, error: `Unknown option "${next.token}". ${BOOST_USAGE}` };
	}

	return { task: remaining.trim(), maxVerifyAttempts };
}

/** Build the L3 `/boost` orchestration prompt. */
export function buildBoostPrompt(parsed: ParsedBoostArgs): string {
	return [
		`<orchestration-mode mode="boost" max-verify-attempts="${parsed.maxVerifyAttempts}">`,
		"Execute this task with high rigor and mandatory independent verification before claiming completion:",
		"1. Check whether a matching project workflow exists via `list_workflows` / `run_workflow`; otherwise execute directly or delegate focused sub-tasks via `task`.",
		`2. After producing the solution, run an independent verification pass (deterministic tests/typecheck/lint plus a separate read-only review) and repair any failures for up to ${parsed.maxVerifyAttempts} attempt(s) (same semantics as \`ctx.verify\`).`,
		"3. Respect active hard turn/goal budgets (`BudgetGuard`) and report concrete verification evidence (commands run, pass/fail counts, residual risks).",
		"</orchestration-mode>",
		"",
		parsed.task,
	].join("\n");
}

/** Parse `/swarm [--workers <n>] [--board <id>] <task>` arguments. */
export function parseSwarmArgs(rawArgs: string): ParsedSwarmArgs {
	let remaining = rawArgs.trim();
	let workers = 3;
	let boardId = "swarm";

	while (remaining.startsWith("--")) {
		const next = readLeadingToken(remaining);
		if (!next) break;
		if (next.token === "--") {
			remaining = next.rest;
			break;
		}
		if (next.token === "--workers") {
			const val = readLeadingToken(next.rest);
			const parsed = val ? Number.parseInt(val.token, 10) : Number.NaN;
			if (!val || !Number.isFinite(parsed) || !/^\d+$/.test(val.token)) {
				return { task: "", workers, boardId, error: `Invalid --workers value. ${SWARM_USAGE}` };
			}
			workers = clampInt(parsed, 2, 8);
			remaining = val.rest;
			continue;
		}
		if (next.token.startsWith("--workers=")) {
			const rawVal = next.token.slice("--workers=".length);
			const parsed = Number.parseInt(rawVal, 10);
			if (!Number.isFinite(parsed) || !/^\d+$/.test(rawVal)) {
				return { task: "", workers, boardId, error: `Invalid --workers value. ${SWARM_USAGE}` };
			}
			workers = clampInt(parsed, 2, 8);
			remaining = next.rest;
			continue;
		}
		if (next.token === "--board") {
			const val = readLeadingToken(next.rest);
			if (!val || !val.token.trim()) {
				return { task: "", workers, boardId, error: `Missing --board value. ${SWARM_USAGE}` };
			}
			boardId = val.token.trim();
			remaining = val.rest;
			continue;
		}
		if (next.token.startsWith("--board=")) {
			const rawVal = next.token.slice("--board=".length).trim();
			if (!rawVal) {
				return { task: "", workers, boardId, error: `Missing --board value. ${SWARM_USAGE}` };
			}
			boardId = rawVal;
			remaining = next.rest;
			continue;
		}
		return { task: "", workers, boardId, error: `Unknown option "${next.token}". ${SWARM_USAGE}` };
	}

	return { task: remaining.trim(), workers, boardId };
}

/** Build the L3 `/swarm` orchestration prompt. */
export function buildSwarmPrompt(parsed: ParsedSwarmArgs): string {
	return [
		`<orchestration-mode mode="swarm" workers="${parsed.workers}" board="${parsed.boardId}">`,
		`Coordinate up to ${parsed.workers} bounded parallel workers to complete this task:`,
		"1. Decompose the task into independent, non-overlapping work items (explicitly noting any DAG dependencies).",
		`2. Fan out parallel \`task\` subagents (capped at ${parsed.workers} concurrent workers). For any file-editing workers, enable worktree isolation so edits do not collide; coordinate claims, findings, and blockers via IRC (\`irc_*\` / SharedBoard \`${parsed.boardId}\`).`,
		"3. Synthesize worker results, resolve conflicts, and run an integration verification check before reporting completion.",
		"</orchestration-mode>",
		"",
		parsed.task,
	].join("\n");
}

/** Parse `/teamwork [--gate] <task>` arguments. */
export function parseTeamworkArgs(rawArgs: string): ParsedTeamworkArgs {
	let remaining = rawArgs.trim();
	let requireGate = false;

	while (remaining.startsWith("--")) {
		const next = readLeadingToken(remaining);
		if (!next) break;
		if (next.token === "--") {
			remaining = next.rest;
			break;
		}
		if (next.token === "--gate" || next.token === "--approve") {
			requireGate = true;
			remaining = next.rest;
			continue;
		}
		return { task: "", requireGate, error: `Unknown option "${next.token}". ${TEAMWORK_USAGE}` };
	}

	return { task: remaining.trim(), requireGate };
}

/** Build the L3 `/teamwork` orchestration prompt. */
export function buildTeamworkPrompt(parsed: ParsedTeamworkArgs): string {
	const gateStep = parsed.requireGate
		? "2. **Approval Gate (`--gate`)**: Stop after Phase 1, present the concise plan and affected files, and wait for explicit user approval before making any edits."
		: "2. **Handoff to Implementer**: Package the plan summary and target files into a structured handoff (`ctx.handoff` semantics) and execute the changes cleanly (using isolated `task` subagent(s) when appropriate).";
	const implAndReviewSteps = parsed.requireGate
		? [
				"3. **Handoff to Implementer**: After approval, execute the plan cleanly (using isolated `task` subagent(s) when appropriate).",
				"4. **Handoff to Independent Reviewer / Verifier**: Perform an independent code review plus deterministic verification (`bun check` / targeted tests), fixing any issues before finalizing.",
			]
		: [
				"3. **Handoff to Independent Reviewer / Verifier**: Perform an independent code review plus deterministic verification (`bun check` / targeted tests), fixing any issues before finalizing.",
			];

	return [
		`<orchestration-mode mode="teamwork" gate="${parsed.requireGate ? "required" : "auto"}">`,
		"Run a structured multi-role pipeline (Planner -> Implementer -> Reviewer/Verifier) for this task:",
		"1. **Planner**: Inspect the relevant files and produce a scoped plan with invariants and verification criteria (prefer `run_workflow` if a matching `.musepi/workflows/*.ts` workflow already exists).",
		gateStep,
		...implAndReviewSteps,
		"</orchestration-mode>",
		"",
		parsed.task,
	].join("\n");
}
