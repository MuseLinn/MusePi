import { type } from "@musepi/musepi-type";
import type { AgentTool, AgentToolResult } from "@musepi/pi-agent-core";
import { logger } from "@musepi/pi-utils";
import { sanitizeSkillName, writeManagedSkill } from "../autolearn/managed-skills";
import { parkPendingLearning } from "../bots/learnings";
import { isNameClaimedByAuthoredSkill } from "../extensibility/skills";
import {
	botScopeHint,
	globalScopeHint,
	isBotMemoryScopeAvailable,
	isGlobalMemoryScopeAvailable,
} from "../memory-backend/global-scope";
import { memoryDirectoryFor } from "../memory-backend/memory-directory";
import { musememBackend } from "../memory-backend/musemem-backend";
import { isMusememBackendId, supportsLearnTool } from "../memory-backend/types";
import learnDescription from "../prompts/tools/learn.md" with { type: "text" };
import type { ToolSession } from ".";
import { toolIsRegistered } from "./tool-ownership";

/** Offered only where every project recalls a global item; see {@link isGlobalMemoryScopeAvailable}. */
const learnSchema = type({
	memory: type("string").describe("the durable, self-contained lesson to remember (what, when, why)"),
	"context?": type("string").describe("optional source context for the lesson"),
	"scope?": type("'project' | 'thread' | 'global' | 'bot'").describe(
		"storage scope; defaults to project. thread keeps the note in THIS conversation only — for facts about one matter that must not load into another; global stores a lesson every project recalls, and is only accepted when the active backend and its settings offer one; bot stores the lesson in THIS bot's own memory (follows the bot across folders and conversations) and is only accepted in a bot-owned conversation",
	),
	"topic?": type("string").describe(
		"Optional topic file inside the memory root (MuseMem only): detail that should stay recall-searchable without loading into every prompt — e.g. a project name or subject. Omit for resident lessons.",
	),
	"skill?": type({
		action: "'create' | 'update'",
		name: type("string").describe("kebab-case skill name"),
		description: type("string").describe("one-line description of when to use the skill"),
		body: type("string").describe("the SKILL.md body in markdown (no frontmatter)"),
	}).describe("also create or enhance a managed skill in the same call"),
});

export type LearnParams = typeof learnSchema.infer;

/**
 * Orchestrating "learn" tool: persists a lesson to long-term memory and,
 * given a `skill` payload, mints/enhances a managed skill via the shared
 * `writeManagedSkill` primitive. Gated behind `autolearn.enabled` plus a live
 * memory backend — `hindsight`/`mnemopi` (remote/SQLite) or `local` (the
 * file-based rollout backend, where lessons append to `learned.md`).
 */
export class LearnTool implements AgentTool<typeof learnSchema> {
	readonly name = "learn";
	readonly approval = (args: unknown) =>
		(args as Partial<LearnParams>).skill || isMusememBackendId(this.session.settings.get("memory.backend"))
			? "write"
			: "read";
	readonly label = "Learn";
	readonly description = learnDescription;
	readonly parameters = learnSchema;
	readonly strict = true;
	readonly loadMode = "essential" as const;
	readonly summary = "Capture a reusable lesson to memory (and optionally a managed skill)";

	constructor(private readonly session: ToolSession) {}

	static createIf(session: ToolSession): LearnTool | null {
		if (toolIsRegistered(session, "learn")) return null;
		if (!session.settings.get("autolearn.enabled")) return null;
		const backend = session.settings.get("memory.backend");
		if (!supportsLearnTool(backend)) return null;
		return new LearnTool(session);
	}

	async execute(toolCallId: string, params: LearnParams): Promise<AgentToolResult> {
		// 1) Persist or queue the lesson to long-term memory (mirrors MemoryRetainTool).
		const backend = this.session.settings.get("memory.backend");
		// A conversation's own notes are a file beside the memory root, which only
		// the MuseMem backend owns. Reporting "stored" when another backend cannot
		// place the note would be a silent lie about where the fact went.
		if (params.topic && !isMusememBackendId(backend)) {
			return {
				content: [
					{
						type: "text",
						text: `Topic files need the MuseMem memory backend; ${backend} has no per-topic store. Retry without topic to keep this lesson where the current backend can hold it.`,
					},
				],
				isError: true,
				details: { scopeUnavailable: true, backend },
			};
		}
		if (params.scope === "thread" && !isMusememBackendId(backend)) {
			return {
				content: [
					{
						type: "text",
						text: `This conversation's own notes need the MuseMem memory backend; ${backend} has no per-conversation store. Retry with scope "project" to keep this lesson where the current backend can hold it.`,
					},
				],
				isError: true,
				details: { scopeUnavailable: true, backend },
			};
		}
		if (params.scope === "bot" && !isBotMemoryScopeAvailable(this.session)) {
			return {
				content: [
					{
						type: "text",
						text: `Bot scope is unavailable in this conversation, so nothing was stored. ${botScopeHint()}`,
					},
				],
				isError: true,
				details: { scopeUnavailable: true, backend },
			};
		}
		if (params.scope === "global" && !isGlobalMemoryScopeAvailable(this.session)) {
			return {
				content: [
					{
						type: "text",
						text: `Global scope is unavailable with the ${backend} memory backend, so nothing was stored. ${globalScopeHint(backend)}. Retry with scope "project" to keep this lesson for the current project only.`,
					},
				],
				isError: true,
				details: { scopeUnavailable: true, backend },
			};
		}
		let memoryMessage = "Lesson stored";
		if (backend === "mnemopi") {
			const state = this.session.getMnemopiSessionState?.();
			if (!state) {
				throw new Error("Mnemopi backend is not initialised for this session.");
			}
			const id = state.rememberScoped(
				params.memory,
				{
					source: "coding-agent-learn",
					importance: 0.8,
					metadata: {
						session_id: state.sessionId,
						cwd: state.session.sessionManager.getCwd(),
						context: params.context ?? null,
						tool: "learn",
					},
					scope: "bank",
					extract: true,
					extractEntities: true,
					veracity: "tool",
					memoryType: "fact",
				},
				params.scope === "global" ? state.getGlobalRetainTarget() : undefined,
			);
			// rememberScoped returns undefined when the retain failed (closed DB /
			// disk error); mirror mnemopiBackend.save and fail loudly rather than
			// reporting (and minting a skill for) a lesson that was silently dropped.
			if (!id) {
				throw new Error("Mnemopi did not store the lesson (no memory id returned).");
			}
		} else if (isMusememBackendId(backend)) {
			const result = await musememBackend.save?.(
				{
					agentDir: this.session.settings.getAgentDir(),
					// Identity rewrite (runtime parity): a bot/group session's memory
					// root derives from its scope, not the workspace folder — writing
					// to the raw cwd would land bot lessons in the project store,
					// where this bot's own recall never looks.
					cwd: memoryDirectoryFor(this.session.settings.getCwd(), this.session.getMemoryScope?.()),
					// The thread scope needs the session's own file to key the note.
					session: this.session as never,
				},
				{
					content: params.memory,
					context: params.context,
					source: "coding-agent-learn",
					importance: 0.8,
					scope: params.scope,
					topic: params.topic,
				},
			);
			if (!result || result.stored === 0) {
				throw new Error("Lesson was empty after sanitization; nothing stored.");
			}
		} else {
			const state = this.session.getHindsightSessionState?.();
			if (!state) {
				throw new Error("Hindsight backend is not initialised for this session.");
			}
			await state.enqueueRetain(toolCallId, [
				{
					content: params.memory,
					context: params.context,
					scope: params.scope === "global" ? "global" : "project",
				},
			]);
			memoryMessage = "Lesson queued for retention";
		}

		// The injected memory instructions read the just-written lesson, so the
		// session must refresh its snapshot and rebuild the prompt for the next
		// turn. A refresh failure must not fail the stored lesson — the lesson is
		// already durable, and the next natural rebuild still picks it up.
		try {
			await this.session.refreshMemoryInstructions?.();
		} catch (error) {
			logger.debug("Memory instructions refresh after learn failed", { error: String(error) });
		}

		// 2) Optionally mint/enhance a managed skill. A failure here is surfaced
		// as a partial outcome — the lesson is already stored or queued.
		if (params.skill) {
			// A managed skill resolves below any authored skill of the same name, so
			// minting one under a claimed name writes a file that never surfaces. The
			// lesson is already stored/queued; refuse the skill rather than report a
			// false "Created" (mirrors ManageSkillTool).
			let safeSkillName: string | undefined;
			try {
				safeSkillName = sanitizeSkillName(params.skill.name);
			} catch {
				safeSkillName = undefined;
			}
			if (params.skill.action === "create" && safeSkillName && isNameClaimedByAuthoredSkill(safeSkillName)) {
				return {
					content: [
						{
							type: "text",
							text: `${memoryMessage}. Did not create managed skill "${params.skill.name}": an authored skill of that name already exists, and managed skills cannot override authored ones. Choose a different name.`,
						},
					],
					isError: true,
					details: { skill: null, shadowed: true },
				};
			}
			// A bot's own learnings never land straight in the shared managed
			// dir: they park as a per-bot pending learning for the person's
			// approval on the island (bots/learnings.ts). The memory lesson
			// above already wrote into this bot's scoped memory as usual.
			if (this.session.botLane && this.session.botId) {
				try {
					parkPendingLearning(this.session.botId, params.skill);
				} catch (err) {
					const reason = err instanceof Error ? err.message : String(err);
					throw new Error(`${memoryMessage}, but the skill could not be queued for approval: ${reason}`);
				}
				return {
					content: [
						{
							type: "text",
							text: `${memoryMessage}. Queued managed skill "${params.skill.name}" for the person's approval on the island — it is NOT active yet. Continue without it; do not claim the skill exists.`,
						},
					],
					details: { skill: params.skill.name, pendingApproval: true },
				};
			}
			try {
				await writeManagedSkill(params.skill);
			} catch (err) {
				const reason = err instanceof Error ? err.message : String(err);
				throw new Error(`${memoryMessage}, but the managed skill could not be written: ${reason}`);
			}
			const verb = params.skill.action === "create" ? "Created" : "Updated";
			return {
				content: [{ type: "text", text: `${memoryMessage}. ${verb} managed skill "${params.skill.name}".` }],
				details: { skill: params.skill.name },
			};
		}

		return {
			content: [{ type: "text", text: `${memoryMessage}.` }],
			details: { skill: null },
		};
	}
}
