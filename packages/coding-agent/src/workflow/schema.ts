/**
 * Strict JSON Schema validation and repair-prompt helpers for dynamic workflows.
 *
 * Delegates all JSON Schema compilation and validation to MusePi's canonical
 * `buildOutputValidator` (`@musepi/pi-ai/utils/schema` + JTD normalization)
 * rather than duplicating a separate validator implementation.
 */
import type { JsonSchemaValidationIssue } from "@musepi/pi-ai/utils/schema";
import { buildOutputValidator } from "../tools/output-schema-validator";
import type { WorkflowAgentRunOutput, WorkflowJsonSchema, WorkflowSchemaIssue } from "./types";

/** Thrown when a workflow or agent declares a malformed JSON Schema. */
export class WorkflowSchemaError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "WorkflowSchemaError";
	}
}

/** Thrown when an agent output or workflow argument fails strict schema validation. */
export class WorkflowSchemaValidationError extends Error {
	readonly issues: readonly WorkflowSchemaIssue[];
	readonly summary: string;
	readonly attempts: number;
	readonly rawOutput: unknown;

	constructor(options: {
		issues: readonly WorkflowSchemaIssue[];
		summary: string;
		attempts: number;
		rawOutput: unknown;
		label?: string;
	}) {
		const prefix = options.label ? `${options.label} output failed` : "Schema validation failed";
		super(`${prefix} after ${options.attempts} attempt${options.attempts === 1 ? "" : "s"}: ${options.summary}`);
		this.name = "WorkflowSchemaValidationError";
		this.issues = options.issues;
		this.summary = options.summary;
		this.attempts = options.attempts;
		this.rawOutput = options.rawOutput;
	}
}

export type WorkflowSchemaValidationOutcome<T = unknown> =
	| { ok: true; value: T }
	| { ok: false; issues: WorkflowSchemaIssue[]; summary: string };

export interface CompiledWorkflowSchema {
	readonly jsonSchema: WorkflowJsonSchema;
	validate<T = unknown>(value: unknown): WorkflowSchemaValidationOutcome<T>;
}

function toWorkflowSchemaIssue(issue: JsonSchemaValidationIssue): WorkflowSchemaIssue {
	const path = issue.path.length > 0 ? issue.path.map(String).join(".") : "(root)";
	return {
		path,
		segments: [...issue.path],
		message: issue.message,
		...(issue.keyword !== undefined ? { keyword: issue.keyword } : {}),
	};
}

/** Format field-level schema validation issues into a readable, deterministic summary. */
export function formatWorkflowSchemaIssues(issues: readonly WorkflowSchemaIssue[]): string {
	if (issues.length === 0) return "Unknown schema validation error.";
	return issues.map(issue => `${issue.path}: ${issue.message}`).join("; ");
}

/**
 * Compile a JSON Schema (or JTD schema accepted by MusePi) for strict workflow validation.
 * Throws {@link WorkflowSchemaError} if the schema itself is invalid or rejects all values (`false`).
 */
export function compileWorkflowSchema(schema: WorkflowJsonSchema): CompiledWorkflowSchema {
	const built = buildOutputValidator(schema);
	if (built.error) {
		throw new WorkflowSchemaError(`Invalid workflow schema: ${built.error}`);
	}
	if (!built.validator) {
		// Unconstrained `true` schema accepts any value.
		return {
			jsonSchema: true,
			validate: <T = unknown>(value: unknown): WorkflowSchemaValidationOutcome<T> => ({
				ok: true,
				value: value as T,
			}),
		};
	}

	const validator = built.validator;
	const jsonSchema = built.jsonSchema ?? schema;
	return {
		jsonSchema,
		validate: <T = unknown>(value: unknown): WorkflowSchemaValidationOutcome<T> => {
			const result = validator.validate(value);
			if (result.success) {
				return { ok: true, value: value as T };
			}
			const issues = result.issues.map(toWorkflowSchemaIssue);
			return {
				ok: false,
				issues,
				summary: formatWorkflowSchemaIssues(issues),
			};
		},
	};
}

const FENCED_JSON_RE = /```(?:json)?\s*\r?\n([\s\S]*?)```/i;

/**
 * Extract a candidate JSON value from a {@link WorkflowAgentRunOutput}.
 * Uses `output.data` directly when supplied by the runner; otherwise parses `output.text`
 * (supporting both raw JSON and fenced ```` ```json ```` blocks).
 */
export function extractJsonFromAgentOutput(
	output: WorkflowAgentRunOutput,
): { ok: true; value: unknown } | { ok: false; error: string } {
	if (output.data !== undefined) {
		return { ok: true, value: output.data };
	}
	const raw = output.text?.trim() ?? "";
	if (!raw) {
		return { ok: false, error: "agent returned empty output where JSON was expected" };
	}
	try {
		return { ok: true, value: JSON.parse(raw) as unknown };
	} catch (directError) {
		const fenced = FENCED_JSON_RE.exec(raw);
		if (fenced?.[1]) {
			try {
				return { ok: true, value: JSON.parse(fenced[1].trim()) as unknown };
			} catch {
				// Fall through to report the parse failure cleanly.
			}
		}
		const message = directError instanceof Error ? directError.message : String(directError);
		return { ok: false, error: `output is not valid JSON (${message})` };
	}
}

/** Build a deterministic repair prompt for a 1-shot schema-repair retry. */
export function buildSchemaRepairPrompt(
	originalPrompt: string,
	schema: WorkflowJsonSchema,
	previousOutput: unknown,
	issues: readonly WorkflowSchemaIssue[],
): string {
	const serializedOutput =
		typeof previousOutput === "string"
			? previousOutput
			: (() => {
					try {
						return JSON.stringify(previousOutput, null, 2);
					} catch {
						return String(previousOutput);
					}
				})();
	const serializedSchema = JSON.stringify(schema, null, 2);
	const issueLines = issues.map(issue => `- ${issue.path}: ${issue.message}`).join("\n");
	return [
		originalPrompt.trim(),
		"",
		"Your previous response failed JSON Schema validation. Fix every issue below and return ONLY a valid JSON value matching the schema.",
		"",
		"Validation errors:",
		issueLines,
		"",
		"Expected JSON Schema:",
		"```json",
		serializedSchema,
		"```",
		"",
		"Previous output:",
		"```json",
		serializedOutput,
		"```",
	].join("\n");
}
