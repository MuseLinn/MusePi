import { existsSync, readdirSync } from "node:fs";
import * as path from "node:path";
import { type } from "@musepi/musepi-type";
import type { AgentTool, AgentToolResult } from "@musepi/pi-agent-core";
import {
	deleteManagedSkill,
	getManagedSkillsDir,
	sanitizeSkillName,
	writeManagedSkill,
} from "../autolearn/managed-skills";
import { botSkillsDir, parkPendingLearning, readPendingLearnings } from "../bots/learnings";
import { isNameClaimedByAuthoredSkill } from "../extensibility/skills";
import manageSkillDescription from "../prompts/tools/manage-skill.md" with { type: "text" };
import type { ToolSession } from ".";

/** Names of skills on disk under a root (dirs holding a SKILL.md). */
function listSkillNames(rootDir: string | null): string[] {
	if (!rootDir || !existsSync(rootDir)) return [];
	return readdirSync(rootDir, { withFileTypes: true })
		.filter(entry => entry.isDirectory() && existsSync(path.join(rootDir, entry.name, "SKILL.md")))
		.map(entry => entry.name)
		.sort();
}

const manageSkillSchema = type({
	action: "'create' | 'update' | 'delete' | 'list'",
	name: type("string").describe("kebab-case skill name (ignored for list; pass an empty string)"),
	"description?": type("string").describe(
		"one-line description of when to use the skill (required for create/update)",
	),
	"body?": type("string").describe("the SKILL.md body in markdown, no frontmatter (required for create/update)"),
}).narrow(
	(p, ctx) =>
		p.action === "delete" ||
		p.action === "list" ||
		(p.description !== undefined && p.body !== undefined) ||
		// Enforce the action/field contract at validation time rather than only in
		// execute. Kept as a cross-field narrow (not a discriminated union) so the
		// wire schema stays a single root object — strict structured-output mode and
		// the Anthropic tool-schema builder both require that.
		ctx.mustBe('used with both "description" and "body" for "create" and "update"'),
);

export type ManageSkillParams = typeof manageSkillSchema.infer;

/**
 * Direct create/update/delete of isolated managed skills. Gated behind
 * `autolearn.enabled`; backend-independent (the skill side is standalone).
 */
export class ManageSkillTool implements AgentTool<typeof manageSkillSchema> {
	readonly name = "manage_skill";
	readonly approval = "write" as const;
	readonly label = "Manage Skill";
	readonly description = manageSkillDescription;
	readonly parameters = manageSkillSchema;
	readonly strict = true;
	readonly loadMode = "essential" as const;
	readonly summary = "List, create, update, or delete an isolated managed skill";

	constructor(
		private readonly refreshSkills?: () => Promise<void>,
		/** This session's bot id in the bot lane: writes park as pending
		 *  learnings for approval instead of landing in the global dir. */
		private readonly botId?: string,
	) {}

	static createIf(session: ToolSession): ManageSkillTool | null {
		if (!session.settings.get("autolearn.enabled")) return null;
		return new ManageSkillTool(session.refreshSkills, session.botLane ? session.botId : undefined);
	}

	async execute(_id: string, params: ManageSkillParams): Promise<AgentToolResult> {
		if (params.action === "list") {
			// The read half: what managed skills exist, and — in a bot's own
			// conversation — which of its proposals still wait for approval
			// and which approved skills it already owns. Without this a bot
			// cannot tell a fresh name from one it proposed (or owns) before.
			if (this.botId) {
				const payload = {
					pending: readPendingLearnings(this.botId).map(learning => ({
						id: learning.id,
						action: learning.action,
						name: learning.name,
						description: learning.description,
					})),
					approved: listSkillNames(botSkillsDir(this.botId)),
				};
				return {
					content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
					details: { action: "list" },
				};
			}
			return {
				content: [
					{
						type: "text",
						text: JSON.stringify({ skills: listSkillNames(getManagedSkillsDir()) }, null, 2),
					},
				],
				details: { action: "list" },
			};
		}
		if (this.botId) {
			// A bot's own conversation: managed-skill writes queue for the
			// person's approval (bots/learnings.ts) instead of landing in the
			// shared dir every other bot reads. Deleting a GLOBAL managed
			// skill from here is refused outright — it is not this bot's to
			// remove (approved per-bot skills are removed via the island
			// queue's reject path or by the person, not by this tool).
			if (params.action === "delete") {
				return {
					content: [
						{
							type: "text",
							text: `Cannot delete managed skill "${params.name}" from a bot conversation: managed skills are shared, and removing one is the person's call in settings. Your own proposed skills wait for approval on the island instead.`,
						},
					],
					isError: true,
					details: { action: "delete", name: params.name },
				};
			}
			if (!params.description || !params.body) {
				throw new Error(`"${params.action}" requires both "description" and "body".`);
			}
			if (params.action === "create" && isNameClaimedByAuthoredSkill(sanitizeSkillName(params.name))) {
				return {
					content: [
						{
							type: "text",
							text: `Cannot create managed skill "${params.name}": an authored skill of that name already exists, and managed skills cannot override authored ones. Choose a different name.`,
						},
					],
					isError: true,
					details: { action: "create", name: params.name, shadowed: true },
				};
			}
			const queued = parkPendingLearning(this.botId, {
				action: params.action,
				name: params.name,
				description: params.description,
				body: params.body,
			});
			return {
				content: [
					{
						type: "text",
						text: `Queued managed skill "${params.name}" for the person's approval on the island (learning ${queued.id}). It is NOT active yet — continue without it and do not claim it exists.`,
					},
				],
				details: { action: params.action, name: params.name, pendingApproval: true },
			};
		}
		if (params.action === "delete") {
			await deleteManagedSkill(params.name);
			await this.refreshSkills?.();
			return {
				content: [{ type: "text", text: `Deleted managed skill "${params.name}".` }],
				details: { action: "delete", name: params.name },
			};
		}

		// Defensive narrowing: the schema refine already rejects create/update
		// without both fields, so this is unreachable for valid input — it only
		// proves the strings are present to `writeManagedSkill`'s typed contract.
		if (!params.description || !params.body) {
			throw new Error(`"${params.action}" requires both "description" and "body".`);
		}
		// A managed skill resolves below any authored skill of the same name
		// (authored always wins in discovery), so creating one under a name an
		// authored skill already claims writes a file that never surfaces. Refuse
		// up front rather than report a false "Created". `sanitizeSkillName`
		// normalizes to the on-disk name the discovery scan compares against.
		if (params.action === "create" && isNameClaimedByAuthoredSkill(sanitizeSkillName(params.name))) {
			return {
				content: [
					{
						type: "text",
						text: `Cannot create managed skill "${params.name}": an authored skill of that name already exists, and managed skills cannot override authored ones. Choose a different name.`,
					},
				],
				isError: true,
				details: { action: "create", name: params.name, shadowed: true },
			};
		}
		const { path: skillPath } = await writeManagedSkill({
			action: params.action,
			name: params.name,
			description: params.description,
			body: params.body,
		});
		await this.refreshSkills?.();
		const relativePath = path.relative(getManagedSkillsDir(), skillPath);
		const verb = params.action === "create" ? "Created" : "Updated";
		return {
			content: [{ type: "text", text: `${verb} managed skill "${params.name}" (managed-skills/${relativePath}).` }],
			details: { action: params.action, name: params.name },
		};
	}
}
