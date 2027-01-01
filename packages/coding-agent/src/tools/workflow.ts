/**
 * Agent-facing tool contracts for discovering and running project Dynamic Workflows
 * (`.musepi/workflows/*.ts`).
 *
 * Self-contained and cleanly exported so wiring into `BUILTIN_TOOLS` is a single
 * registration step without breaking existing sessions.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { type } from "@musepi/musepi-type";
import type { AgentTool, AgentToolResult, AgentToolUpdateCallback } from "@musepi/pi-agent-core";
import type { ToolExample } from "@musepi/pi-ai";
import { isRecord } from "@musepi/pi-utils";
import {
	formatDuration,
	PREVIEW_LIMITS,
	replaceTabs,
	shortenPath,
	TRUNCATE_LENGTHS,
	truncateToWidth,
} from "../render/render-utils";
import {
	createSessionWorkflowGateHandler,
	createSubagentWorkflowRunner,
	discoverWorkflows,
	findWorkflowByName,
	runWorkflow,
	type WorkflowAgentRunner,
	type WorkflowDiscoveryWarning,
	type WorkflowEvent,
	type WorkflowEventListener,
	type WorkflowGateHandler,
	type WorkflowMetadata,
	type WorkflowPhaseRecord,
	type WorkflowRunResult,
	WORKFLOWS_RELATIVE_DIR,
} from "../workflow";
import { truncateForPrompt } from "./approval";
import type { ToolSession } from "./contract";

/**
 * Static agent-facing guidance contrasting Dynamic Workflows against single `task`
 * subagents. Shared by `list_workflows` and `run_workflow` tool descriptions.
 */
export const WORKFLOW_TOOL_GUIDANCE = [
	"Use Dynamic Workflows when orchestration itself is deterministic TypeScript code:",
	"- Bounded fan-out over many independent items (`ctx.parallel`) preserving input order.",
	"- Multi-stage pipelines (`ctx.pipeline`) passing structured outputs from one stage to the next.",
	"- Named nested execution phases (`ctx.phase`) emitting live progress events.",
	"- Strict JSON Schema-validated subagent calls (`ctx.agent({ schema })`) with automatic repair retry.",
	"- Explicit approval gates (`ctx.gate`), structured role handoffs (`ctx.handoff`), and independent produce-verify-repair loops (`ctx.verify`).",
	"",
	"Do NOT use a Dynamic Workflow for a single self-contained delegation — call `task` directly instead.",
	`Project workflows live in \`${WORKFLOWS_RELATIVE_DIR}/*.ts\`. Call \`list_workflows\` first to inspect available workflow names, descriptions, and \`argsSchema\` before calling \`run_workflow\`.`,
].join("\n");

// =============================================================================
// Schemas
// =============================================================================

export const listWorkflowsSchema = type({
	"query?": type("string").describe("Optional case-insensitive filter matching workflow name or description"),
});
export type ListWorkflowsParams = typeof listWorkflowsSchema.infer;

export const runWorkflowSchema = type({
	name: type("string").describe("Workflow name (or filename stem) from list_workflows"),
	"args?": type("object").describe("Arguments object validated against the workflow's argsSchema"),
	"timeoutMs?": type("number").describe("Optional wall-clock timeout in milliseconds"),
	"sandbox?": type("'quickjs' | 'host'").describe(
		"Execution isolation mode: 'quickjs' (default, QuickJS-ng WASM sandbox with no host fs/process/network) or 'host' (unsandboxed host runtime for workflows importing Node/Bun modules)",
	),
});
export type RunWorkflowParams = typeof runWorkflowSchema.infer;

// =============================================================================
// Result Details & Rendering Helpers
// =============================================================================

export interface ListWorkflowsToolDetails {
	dir: string;
	count: number;
	workflows: Array<{
		name: string;
		stem: string;
		description: string;
		filePath: string;
		hasArgsSchema: boolean;
	}>;
	warnings: WorkflowDiscoveryWarning[];
}

export interface RunWorkflowToolDetails {
	runId: string;
	workflowName: string;
	status: WorkflowRunResult["status"] | "running";
	durationMs: number;
	phases: WorkflowPhaseRecord[];
	output?: unknown;
	error?: string;
}

function sanitizeLine(text: string, maxWidth: number = TRUNCATE_LENGTHS.LINE): string {
	return truncateToWidth(replaceTabs(text).replace(/\s+/g, " ").trim(), maxWidth);
}

function summarizeOutputText(output: unknown): string[] {
	if (output === undefined) return [];
	const serialized =
		typeof output === "string"
			? output
			: (() => {
					try {
						return JSON.stringify(output, null, 2);
					} catch {
						return String(output);
					}
				})();
	const rawLines = replaceTabs(serialized).split(/\r?\n/);
	const maxLines = PREVIEW_LIMITS.OUTPUT_EXPANDED;
	const clipped = rawLines.slice(0, maxLines).map(line => truncateToWidth(line, TRUNCATE_LENGTHS.LINE));
	if (rawLines.length > maxLines) {
		clipped.push(`… (${rawLines.length - maxLines} more lines)`);
	}
	return clipped;
}

/** Format a {@link WorkflowRunResult} into sanitized, TUI-safe summary text. */
export function formatWorkflowRunResult(result: WorkflowRunResult): string {
	const lines: string[] = [
		`Workflow "${sanitizeLine(result.workflowName, TRUNCATE_LENGTHS.TITLE)}" ${result.status} (${formatDuration(result.durationMs)})`,
	];

	if (result.phases.length > 0) {
		lines.push(`Phases (${result.phases.length}):`);
		const shown = result.phases.slice(0, PREVIEW_LIMITS.EXPANDED_LINES);
		for (const phase of shown) {
			const indent = "  ".repeat(Math.min(phase.depth + 1, 5));
			const timing = phase.durationMs !== undefined ? ` (${formatDuration(phase.durationMs)})` : "";
			const errSuffix = phase.error ? ` — ${sanitizeLine(phase.error, TRUNCATE_LENGTHS.CONTENT)}` : "";
			lines.push(
				`${indent}- [${phase.status}] ${sanitizeLine(phase.name, TRUNCATE_LENGTHS.TITLE)}${timing}${errSuffix}`,
			);
		}
		if (result.phases.length > shown.length) {
			lines.push(`  … (${result.phases.length - shown.length} more phases)`);
		}
	}

	if (result.error) {
		lines.push(`Error: ${sanitizeLine(result.error, TRUNCATE_LENGTHS.RECAP)}`);
	}

	const outputLines = summarizeOutputText(result.output);
	if (outputLines.length > 0) {
		lines.push("Output:");
		for (const line of outputLines) lines.push(`  ${line}`);
	}

	return lines.join("\n");
}

function formatDiscoveredWorkflowRow(workflow: WorkflowMetadata): string {
	const desc = workflow.description ? `: ${sanitizeLine(workflow.description, TRUNCATE_LENGTHS.CONTENT)}` : "";
	const schemaTag = workflow.argsSchema !== undefined ? " [argsSchema]" : "";
	const displayPath = replaceTabs(shortenPath(workflow.filePath));
	return `- ${sanitizeLine(workflow.name, TRUNCATE_LENGTHS.TITLE)}${desc}${schemaTag} (${displayPath})`;
}

function readWorkflowSourcePreview(
	cwd: string,
	workflowName: string,
): { displayPath: string; source: string } | undefined {
	const dir = path.resolve(cwd, WORKFLOWS_RELATIVE_DIR);
	let realRoot: string;
	try {
		realRoot = fs.realpathSync(dir);
	} catch {
		return undefined;
	}

	const tryReadConfined = (filePath: string): { displayPath: string; source: string } | undefined => {
		try {
			const realFile = fs.realpathSync(filePath);
			const rel = path.relative(realRoot, realFile);
			if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return undefined;
			const source = fs.readFileSync(realFile, "utf8");
			return { displayPath: replaceTabs(shortenPath(realFile)), source };
		} catch {
			return undefined;
		}
	};

	// Fast path: `<name>.ts` directly in `.musepi/workflows/`.
	if (!workflowName.includes("/") && !workflowName.includes("\\") && !workflowName.includes("..")) {
		const direct = tryReadConfined(path.join(dir, `${workflowName}.ts`));
		if (direct) return direct;
	}

	// Fallback: scan TypeScript files in `.musepi/workflows/` for a module whose declared `name` matches.
	try {
		const entries = fs.readdirSync(dir, { withFileTypes: true });
		const namePattern = new RegExp(
			`\\bname\\s*[:=]\\s*["'\`]${workflowName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["'\`]`,
		);
		for (const entry of entries) {
			if (!entry.isFile() || !entry.name.endsWith(".ts") || entry.name.startsWith("_")) continue;
			const candidate = tryReadConfined(path.join(dir, entry.name));
			if (candidate && namePattern.test(candidate.source)) {
				return candidate;
			}
		}
	} catch {
		return undefined;
	}
	return undefined;
}

// =============================================================================
// Tool Classes
// =============================================================================

export class ListWorkflowsTool implements AgentTool<typeof listWorkflowsSchema, ListWorkflowsToolDetails> {
	readonly name = "list_workflows";
	readonly label = "List Workflows";
	readonly summary = "Discover reusable project dynamic workflows in .musepi/workflows/";
	readonly approval = "read" as const;
	readonly strict = true;
	readonly description = [
		"List reusable TypeScript Dynamic Workflows discovered in `.musepi/workflows/*.ts` without executing module code.",
		"",
		WORKFLOW_TOOL_GUIDANCE,
	].join("\n");
	readonly parameters = listWorkflowsSchema;
	readonly examples: readonly ToolExample<ListWorkflowsParams>[] = [
		{ caption: "List all project workflows", call: {} },
		{ caption: "Filter workflows by keyword", call: { query: "review" } },
	];

	constructor(private readonly session: Pick<ToolSession, "cwd">) {}

	async execute(_toolCallId: string, params: ListWorkflowsParams): Promise<AgentToolResult<ListWorkflowsToolDetails>> {
		const discovery = await discoverWorkflows(this.session.cwd);
		const needle = params.query?.trim().toLowerCase() ?? "";
		const matched = needle
			? discovery.workflows.filter(
					w =>
						w.name.toLowerCase().includes(needle) ||
						w.stem.toLowerCase().includes(needle) ||
						w.description.toLowerCase().includes(needle),
				)
			: discovery.workflows;

		const lines: string[] = [];
		if (matched.length === 0) {
			lines.push(
				needle
					? `No workflows matching "${sanitizeLine(needle, TRUNCATE_LENGTHS.SHORT)}" in ${replaceTabs(shortenPath(discovery.dir))}.`
					: `No project workflows found in ${replaceTabs(shortenPath(discovery.dir))}.`,
			);
		} else {
			lines.push(`Found ${matched.length} workflow${matched.length === 1 ? "" : "s"}:`);
			for (const workflow of matched) {
				lines.push(formatDiscoveredWorkflowRow(workflow));
			}
		}

		if (discovery.warnings.length > 0) {
			lines.push(`Warnings (${discovery.warnings.length}):`);
			for (const warning of discovery.warnings.slice(0, PREVIEW_LIMITS.COLLAPSED_LINES)) {
				lines.push(
					`  - ${replaceTabs(shortenPath(warning.filePath))}: ${sanitizeLine(warning.message, TRUNCATE_LENGTHS.CONTENT)}`,
				);
			}
		}

		return {
			content: [{ type: "text", text: lines.join("\n") }],
			details: {
				dir: discovery.dir,
				count: matched.length,
				workflows: matched.map(w => ({
					name: w.name,
					stem: w.stem,
					description: w.description,
					filePath: w.filePath,
					hasArgsSchema: w.argsSchema !== undefined,
				})),
				warnings: discovery.warnings,
			},
		};
	}
}

export interface RunWorkflowToolOptions {
	/** Injectable runner for tests or custom hosts; defaults to `createSubagentWorkflowRunner(session)`. */
	runner?: WorkflowAgentRunner;
	/** Injectable approval handler for `ctx.gate()`; defaults to `createSessionWorkflowGateHandler(session)`. */
	gateHandler?: WorkflowGateHandler;
	/** Optional event observer invoked alongside live tool progress updates. */
	onEvent?: WorkflowEventListener;
}

export class RunWorkflowTool implements AgentTool<typeof runWorkflowSchema, RunWorkflowToolDetails> {
	readonly name = "run_workflow";
	readonly label = "Run Workflow";
	readonly summary = "Execute a project dynamic workflow with phase tracking and structured output";
	readonly approval = "exec" as const;
	readonly strict = false;
	readonly description = [
		"Execute a project Dynamic Workflow from `.musepi/workflows/*.ts` with validated arguments, bounded parallelism, nested phase telemetry, and schema-validated subagents.",
		"",
		WORKFLOW_TOOL_GUIDANCE,
	].join("\n");
	readonly parameters = runWorkflowSchema;
	readonly examples: readonly ToolExample<RunWorkflowParams>[] = [
		{
			caption: "Run a named workflow with arguments",
			call: { name: "pr-review", args: { targetBranch: "main" } },
		},
		{
			caption: "Run a workflow with a wall-clock timeout",
			call: { name: "module-audit", args: { scope: "packages/coding-agent" }, timeoutMs: 120_000 },
		},
	];
	readonly #runnerOverride: WorkflowAgentRunner | undefined;
	readonly #gateHandlerOverride: WorkflowGateHandler | undefined;
	readonly #onEvent: WorkflowEventListener | undefined;

	readonly formatApprovalDetails = (rawArgs: unknown): string[] => {
		if (!isRecord(rawArgs)) return [];
		const lines: string[] = [];
		const workflowName = typeof rawArgs.name === "string" ? rawArgs.name.trim() : "";
		if (workflowName) {
			lines.push(`Workflow: ${truncateForPrompt(workflowName)}`);
		}
		const sandboxMode = rawArgs.sandbox === "host" ? "host" : "quickjs";
		lines.push(
			sandboxMode === "host"
				? "Execution: imports and runs TypeScript directly in the host runtime (unsandboxed)"
				: "Execution: QuickJS-ng WASM sandbox (isolated, no host fs/process/network access)",
		);
		if (rawArgs.args !== undefined) {
			try {
				lines.push(`Args:\n${truncateForPrompt(JSON.stringify(rawArgs.args, null, 2))}`);
			} catch {
				lines.push(`Args: ${truncateForPrompt(String(rawArgs.args))}`);
			}
		}
		if (typeof rawArgs.timeoutMs === "number" && Number.isFinite(rawArgs.timeoutMs)) {
			lines.push(`Timeout: ${formatDuration(rawArgs.timeoutMs)}`);
		}
		if (workflowName && this.session.cwd) {
			const preview = readWorkflowSourcePreview(this.session.cwd, workflowName);
			if (preview) {
				lines.push(`Source (${preview.displayPath}):\n${truncateForPrompt(preview.source)}`);
			}
		}
		return lines;
	};

	constructor(
		private readonly session: ToolSession,
		options: RunWorkflowToolOptions = {},
	) {
		this.#runnerOverride = options.runner;
		this.#gateHandlerOverride = options.gateHandler;
		this.#onEvent = options.onEvent;
	}

	async execute(
		_toolCallId: string,
		params: RunWorkflowParams,
		signal?: AbortSignal,
		onUpdate?: AgentToolUpdateCallback<RunWorkflowToolDetails>,
	): Promise<AgentToolResult<RunWorkflowToolDetails>> {
		const name = params.name?.trim();
		if (!name) {
			const message = "Missing required `name`. Call `list_workflows` to inspect available project workflows.";
			return {
				content: [{ type: "text", text: message }],
				details: { runId: "", workflowName: "", status: "failed", durationMs: 0, phases: [], error: message },
				isError: true,
			};
		}

		if (params.args !== undefined && !isRecord(params.args)) {
			const message = "`args` must be a JSON object when provided.";
			return {
				content: [{ type: "text", text: message }],
				details: { runId: "", workflowName: name, status: "failed", durationMs: 0, phases: [], error: message },
				isError: true,
			};
		}

		if (params.timeoutMs !== undefined && (!Number.isFinite(params.timeoutMs) || params.timeoutMs <= 0)) {
			const message = "`timeoutMs` must be a positive finite number when provided.";
			return {
				content: [{ type: "text", text: message }],
				details: { runId: "", workflowName: name, status: "failed", durationMs: 0, phases: [], error: message },
				isError: true,
			};
		}

		const sandboxMode = params.sandbox === "host" ? "host" : "quickjs";
		let definition: Awaited<ReturnType<typeof findWorkflowByName>>;
		try {
			definition = await findWorkflowByName(this.session.cwd, name, { sandbox: sandboxMode });
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			return {
				content: [{ type: "text", text: message }],
				details: { runId: "", workflowName: name, status: "failed", durationMs: 0, phases: [], error: message },
				isError: true,
			};
		}
		if (!definition) {
			const available = (await discoverWorkflows(this.session.cwd)).workflows.map(w => w.name);
			const hint =
				available.length > 0
					? `Available workflows: ${available.join(", ")}.`
					: `No workflows found in ${WORKFLOWS_RELATIVE_DIR}/.`;
			const message = `Unknown workflow "${sanitizeLine(name, TRUNCATE_LENGTHS.TITLE)}". ${hint}`;
			return {
				content: [{ type: "text", text: message }],
				details: { runId: "", workflowName: name, status: "failed", durationMs: 0, phases: [], error: message },
				isError: true,
			};
		}

		const livePhases: WorkflowPhaseRecord[] = [];
		const phaseById = new Map<string, WorkflowPhaseRecord>();
		const startedAt = Date.now();
		let activeRunId = "";

		const handleEvent = (event: WorkflowEvent): void => {
			this.#onEvent?.(event);
			if (event.type === "workflow.start") {
				activeRunId = event.runId;
			} else if (event.type === "workflow.phase.start") {
				const record: WorkflowPhaseRecord = {
					id: event.phaseId,
					name: event.name,
					...(event.parentPhaseId ? { parentId: event.parentPhaseId } : {}),
					depth: event.depth,
					status: "running",
					startedAt: event.timestamp,
				};
				livePhases.push(record);
				phaseById.set(event.phaseId, record);
			} else if (event.type === "workflow.phase.end") {
				const existing = phaseById.get(event.phaseId);
				if (existing) {
					existing.status = event.status;
					existing.endedAt = event.timestamp;
					existing.durationMs = event.durationMs;
					if (event.error) existing.error = event.error;
				}
			}

			if (onUpdate && (event.type === "workflow.phase.start" || event.type === "workflow.phase.end")) {
				onUpdate({
					content: [
						{
							type: "text",
							text: `Workflow "${sanitizeLine(definition.name, TRUNCATE_LENGTHS.TITLE)}" — ${event.type === "workflow.phase.start" ? "running" : event.status} phase "${sanitizeLine(event.name, TRUNCATE_LENGTHS.TITLE)}"`,
						},
					],
					details: {
						runId: activeRunId,
						workflowName: definition.name,
						status: "running",
						durationMs: Math.max(0, Date.now() - startedAt),
						phases: livePhases.map(p => ({ ...p })),
					},
				});
			}
		};

		const runner = this.#runnerOverride ?? createSubagentWorkflowRunner(this.session);
		const gateHandler = this.#gateHandlerOverride ?? createSessionWorkflowGateHandler(this.session);
		const result = await runWorkflow(definition, {
			args: params.args as Record<string, unknown> | undefined,
			runner,
			gateHandler,
			signal,
			timeoutMs: params.timeoutMs,
			onEvent: handleEvent,
		});

		return {
			content: [{ type: "text", text: formatWorkflowRunResult(result) }],
			details: {
				runId: result.runId,
				workflowName: result.workflowName,
				status: result.status,
				durationMs: result.durationMs,
				phases: result.phases,
				...(result.output !== undefined ? { output: result.output } : {}),
				...(result.error !== undefined ? { error: result.error } : {}),
			},
			isError: result.status !== "done" ? true : undefined,
		};
	}
}

/** Create the paired `list_workflows` and `run_workflow` tool instances for a session. */
export function createWorkflowTools(
	session: ToolSession,
	options: RunWorkflowToolOptions = {},
): [ListWorkflowsTool, RunWorkflowTool] {
	return [new ListWorkflowsTool(session), new RunWorkflowTool(session, options)];
}
