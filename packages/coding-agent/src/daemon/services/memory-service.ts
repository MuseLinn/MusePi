/**
 * MemoryService — the memory-backend surface (settings → memory plus the
 * workspace browser).
 *
 * Seam:
 * - Input: `memory.*` routes, the effective settings that pick the backend,
 *   and the live sessions of the current cwd for a per-session clear.
 * - Output: backend status/stats/diagnose text, developer instructions, and the
 *   workspace file list/contents. Files are only ever read by bare name inside
 *   the memory workspace root.
 * - Lifecycle: stateless. Backend state lives in the memory stores; this
 *   service resolves the backend per call.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { getAgentDir } from "@musepi/pi-utils";
import { memoryBackendCapabilities } from "../../memory-backend/types";
import type { DaemonSessionHost } from "../session-host";
import type { DaemonService } from "./types";

export class MemoryService implements DaemonService {
	readonly key = "memory";
	readonly routes = {
		"memory.status": "status",
		"memory.view": "view",
		"memory.stats": "stats",
		"memory.diagnose": "diagnose",
		"memory.clear": "clear",
		"memory.enqueue": "enqueue",
		"memory.workspace": "workspace",
		"memory.workspaceRead": "workspaceRead",
		"memory.workspaceReveal": "workspaceReveal",
		// The memory dialog: one saved fact per row, and the ability to correct or
		// remove one.
		"memory.entries": "entries",
		"memory.entryEdit": "entryEdit",
		"memory.journal": "journal",
		"memory.undoBatch": "undoBatch",
		// One input that either answers a question about memory or changes it.
		"memory.ask": "ask",
		// Pending idle-review suggestions (#W360 item 2): list + person-decide.
		"memory.reviews": "reviews",
		"memory.reviewDecide": "reviewDecide",
		// Import profile/preferences from another AI assistant's pasted reply.
		"memory.importMemories": "importMemories",
	} as const;

	constructor(private readonly host: Pick<DaemonSessionHost, "cwd" | "settings" | "allSessions">) {}

	/** Resolve a workspace-memory request to its per-cwd memory directory.
	 *  `slug` must be an existing directory name under the memories root — the
	 *  GUI only ever echoes names this RPC itself handed out, but the check is
	 *  enforced here: no separators, no `..`, must exist. */
	async #workspaceDir(p: { cwd?: unknown; slug?: unknown }): Promise<{
		rootDir: string;
		slug: string;
		dir: string;
	} | null> {
		const settings = this.host.settings();
		if (!settings) return null;
		const { resolveMemoryBackend } = await import("../../memory-backend/resolve");
		const backend = await resolveMemoryBackend(settings);
		const agentDir = getAgentDir();
		const cwd = typeof p.cwd === "string" && p.cwd.length > 0 ? path.resolve(p.cwd) : this.host.cwd();
		const ownDir = backend.workspaceDir?.(agentDir, cwd);
		if (!ownDir) return null;
		const rootDir = path.dirname(ownDir);
		const slug =
			typeof p.slug === "string" &&
			p.slug.startsWith("--") &&
			p.slug.endsWith("--") &&
			!p.slug.includes("..") &&
			fs.existsSync(path.join(rootDir, p.slug))
				? p.slug
				: path.basename(ownDir);
		return { rootDir, slug, dir: path.join(rootDir, slug) };
	}

	async status(params: unknown): Promise<unknown> {
		// TUI /memory status parity:MemoryBackendStatus 结构化输出。
		const settings = this.host.settings();
		if (!settings) throw new Error("settings unavailable");
		const { resolveMemoryBackend } = await import("../../memory-backend/resolve");
		const backend = await resolveMemoryBackend(settings);
		const status = backend.status
			? await backend.status({ agentDir: getAgentDir(), cwd: this.host.cwd(), settings })
			: { backend: backend.id, active: false, writable: false, searchable: false };
		return {
			id: backend.id,
			status: {
				...status,
				capabilities: {
					...memoryBackendCapabilities(backend),
					import: backend.id === "musemem" || backend.id === "local",
				},
			},
		};
	}

	async view(params: unknown): Promise<unknown> {
		// TUI /memory view parity:developer-instructions markdown。
		const settings = this.host.settings();
		if (!settings) throw new Error("settings unavailable");
		const { resolveMemoryBackend } = await import("../../memory-backend/resolve");
		const backend = await resolveMemoryBackend(settings);
		const text = await backend.buildDeveloperInstructions(getAgentDir(), settings.getCwd(), settings);
		return { text: text ?? "(no instructions)" };
	}

	async stats(params: unknown): Promise<unknown> {
		// TUI /memory stats parity:markdown 统计。
		const settings = this.host.settings();
		if (!settings) throw new Error("settings unavailable");
		const { resolveMemoryBackend } = await import("../../memory-backend/resolve");
		const backend = await resolveMemoryBackend(settings);
		return { text: (await backend.stats?.(getAgentDir(), this.host.cwd())) ?? "(no stats)" };
	}

	async diagnose(params: unknown): Promise<unknown> {
		// TUI /memory diagnose parity:markdown 诊断。
		const settings = this.host.settings();
		if (!settings) throw new Error("settings unavailable");
		const { resolveMemoryBackend } = await import("../../memory-backend/resolve");
		const backend = await resolveMemoryBackend(settings);
		return { text: (await backend.diagnose?.(getAgentDir(), this.host.cwd())) ?? "(no diagnostics)" };
	}

	async clear(params: unknown): Promise<unknown> {
		// TUI /memory clear parity:清空后端持久状态。`scope: "global"` 只清跨项目部分。
		const settings = this.host.settings();
		if (!settings) throw new Error("settings unavailable");
		const { resolveMemoryBackend } = await import("../../memory-backend/resolve");
		const backend = await resolveMemoryBackend(settings);
		const cwd = this.host.cwd();
		const globalOnly = (params as { scope?: unknown } | undefined)?.scope === "global";
		// 路由不绑定单会话:对 cwd 匹配本 host 的每个活动会话执行
		// 带 session 的清空(失效其记忆快照缓存)并刷新系统提示;
		// 无活动会话时维持允许的全局清空。
		const affected = globalOnly
			? [...this.host.allSessions()]
			: [...this.host.allSessions()].filter(live => live.cwd === cwd);
		if (globalOnly) {
			if (!backend.clearGlobal) {
				throw new Error(`The ${backend.id} backend has no cross-project memory to clear.`);
			}
			if (affected.length === 0) {
				await backend.clearGlobal(getAgentDir());
			} else {
				for (const live of affected) {
					await backend.clearGlobal(getAgentDir(), live.agentSession);
					await live.agentSession.refreshBaseSystemPrompt();
				}
			}
			return { ok: true, scope: "global" };
		}
		if (affected.length === 0) {
			await backend.clear(getAgentDir(), cwd);
		} else {
			for (const live of affected) {
				await backend.clear(getAgentDir(), cwd, live.agentSession);
				await live.agentSession.refreshBaseSystemPrompt();
			}
		}
		return { ok: true };
	}

	async enqueue(params: unknown): Promise<unknown> {
		// TUI /memory enqueue parity:立即强制合并/固化。
		const settings = this.host.settings();
		if (!settings) throw new Error("settings unavailable");
		const { resolveMemoryBackend } = await import("../../memory-backend/resolve");
		const backend = await resolveMemoryBackend(settings);
		await backend.enqueue(getAgentDir(), this.host.cwd());
		return { ok: true };
	}

	async workspace(params: unknown): Promise<unknown> {
		// 设置 → 记忆的工作区记忆卡:记忆根下的
		// 各工作区目录 + 选中工作区的 .md 记忆文件列表(mtime 降序)。
		// 目录缺失时列出空集(该工作区还没有记忆产物)。
		const p = (params ?? {}) as { cwd?: unknown; slug?: unknown; botId?: unknown };
		// A bot's memory is its identity's, so the panel asks by id rather than by
		// folder: `memoryDirectoryFor` is the same rule the runtime uses, which is
		// what keeps the panel and the agent looking at one store.
		if (typeof p.botId === "string" && p.botId.trim()) {
			const workspace = await this.#ownerWorkspace(`bot:${p.botId.trim()}`, p.slug);
			if (!workspace) return { root: "", slug: "", workspaces: [], files: [], supported: false };
			return this.#listMemoryDir(workspace);
		}
		const workspace = await this.#workspaceDir(p);
		if (!workspace) return { root: "", slug: "", workspaces: [], files: [], supported: false };
		return this.#listMemoryDir(workspace);
	}

	/**
	 * The memory directory of an identity, for the panel.
	 *
	 * Read-only and resolved through the same `memoryDirectoryFor` the runtime
	 * uses: a panel that computed the path itself would drift from where `learn`
	 * actually wrote.
	 */
	async #ownerWorkspace(scope: string, slug: unknown): Promise<{ rootDir: string; slug: string; dir: string } | null> {
		const settings = this.host.settings();
		if (!settings) return null;
		const { resolveMemoryBackend } = await import("../../memory-backend/resolve");
		const { memoryDirectoryFor } = await import("../../memory-backend/memory-directory");
		const backend = await resolveMemoryBackend(settings);
		const agentDir = getAgentDir();
		const dir = backend.workspaceDir?.(agentDir, memoryDirectoryFor(this.host.cwd(), scope));
		if (!dir) return null;
		const rootDir = path.dirname(dir);
		const resolved =
			typeof slug === "string" && slug.startsWith("--") && slug.endsWith("--") && !slug.includes("..")
				? slug
				: path.basename(dir);
		return { rootDir, slug: resolved, dir: path.join(rootDir, resolved) };
	}

	/** The directory listing the panel renders (shared by both entry points). */
	#listMemoryDir({ rootDir, slug, dir }: { rootDir: string; slug: string; dir: string }): unknown {
		const workspaces: string[] = [];
		try {
			for (const e of fs.readdirSync(rootDir, { withFileTypes: true })) {
				if (e.isDirectory() && e.name.startsWith("--") && e.name.endsWith("--")) workspaces.push(e.name);
			}
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
		}
		const files: Array<{ name: string; size: number; mtimeMs: number }> = [];
		try {
			for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
				if (!e.isFile() || !e.name.toLowerCase().endsWith(".md")) continue;
				const st = fs.statSync(path.join(dir, e.name));
				files.push({ name: e.name, size: st.size, mtimeMs: st.mtimeMs });
			}
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
		}
		files.sort((a, b) => b.mtimeMs - a.mtimeMs);
		return { root: dir, slug, workspaces: workspaces.sort(), files, supported: true };
	}

	async workspaceRead(params: unknown): Promise<unknown> {
		// 读取一个记忆 .md 供面板内查看。name 只接受根内裸文件名,
		// 上限 512KB(面板阅读用,不是编辑器)。
		const p = (params ?? {}) as { cwd?: unknown; slug?: unknown; name?: unknown; botId?: unknown };
		const workspace =
			typeof p.botId === "string" && p.botId.trim()
				? await this.#ownerWorkspace(`bot:${p.botId.trim()}`, p.slug)
				: await this.#workspaceDir(p);
		if (!workspace) throw new Error("the active memory backend has no browsable workspace");
		const { dir } = workspace;
		const name = typeof p.name === "string" ? p.name : "";
		if (
			!name ||
			name.includes("/") ||
			name.includes("\\") ||
			name.includes("..") ||
			!name.toLowerCase().endsWith(".md")
		) {
			throw new Error("invalid memory file name");
		}
		const target = path.join(dir, name);
		const st = fs.statSync(target);
		if (!st.isFile()) throw new Error("not a file");
		if (st.size > 512 * 1024) throw new Error("memory file too large to display");
		return { name, content: fs.readFileSync(target, "utf8"), mtimeMs: st.mtimeMs };
	}

	async workspaceReveal(params: unknown): Promise<unknown> {
		// 在文件管理器中显示一个记忆文件(缺省显示工作区记忆目录)。
		// daemon 宿主侧执行 —— 远程 daemon 的 GUI 会在远程机器上打开,
		// 与其它 daemon 侧路径语义一致。
		const p = (params ?? {}) as { cwd?: unknown; slug?: unknown; name?: unknown };
		const workspace = await this.#workspaceDir(p);
		if (!workspace) throw new Error("the active memory backend has no browsable workspace");
		const { dir } = workspace;
		let target = dir;
		if (typeof p.name === "string" && p.name) {
			const name = p.name;
			if (name.includes("/") || name.includes("\\") || name.includes("..") || !name.toLowerCase().endsWith(".md")) {
				throw new Error("invalid memory file name");
			}
			target = path.join(dir, name);
			if (!fs.existsSync(target)) throw new Error(`Unknown memory file: ${name}`);
		}
		if (process.platform === "win32") {
			Bun.spawn(["explorer.exe", `/select,${target}`], { stdout: "ignore", stderr: "ignore" });
		} else if (process.platform === "darwin") {
			Bun.spawn(["open", "-R", target], { stdout: "ignore", stderr: "ignore" });
		} else {
			Bun.spawn(["xdg-open", path.dirname(target)], { stdout: "ignore", stderr: "ignore" });
		}
		return { ok: true };
	}

	/**
	 * The saved facts, one row each, for the memory dialog.
	 *
	 * `sessionId` matters only for `thread` entries — a conversation's own notes
	 * are per-conversation, so the caller says which one it means. Everything else
	 * is the workspace's.
	 */
	async entries(params: unknown): Promise<unknown> {
		const settings = this.host.settings();
		if (!settings) throw new Error("settings unavailable");
		const p = (params ?? {}) as { sessionId?: unknown };
		const { resolveMemoryBackend } = await import("../../memory-backend/resolve");
		const backend = await resolveMemoryBackend(settings);
		if (!backend.listEntries) {
			// Not an error: a backend with an opaque store simply has no list to
			// show, and the dialog shows the summary alone.
			return { supported: false, entries: [] };
		}
		const session =
			typeof p.sessionId === "string"
				? [...this.host.allSessions()].find(live => live.sessionId === p.sessionId)?.agentSession
				: undefined;
		const entries = await backend.listEntries({
			agentDir: getAgentDir(),
			cwd: this.host.cwd(),
			...(session ? { session } : {}),
		});
		return { supported: true, entries };
	}

	/**
	 * Change or remove one saved fact.
	 *
	 * The session is resolved the same way as `entries`, so a `thread` entry is
	 * edited in the conversation whose notes it belongs to rather than in whichever
	 * one happens to be open.
	 */
	async entryEdit(params: unknown): Promise<unknown> {
		const settings = this.host.settings();
		if (!settings) throw new Error("settings unavailable");
		const p = (params ?? {}) as { sessionId?: unknown; op?: unknown; id?: unknown; text?: unknown };
		const op = p.op;
		if (op !== "update" && op !== "forget" && op !== "pin" && op !== "unpin")
			throw new Error("op must be update, forget, pin or unpin");
		if (typeof p.id !== "string" || !p.id) throw new Error("id is required");
		if (op === "update" && typeof p.text !== "string") throw new Error("text is required for update");
		const { resolveMemoryBackend } = await import("../../memory-backend/resolve");
		const backend = await resolveMemoryBackend(settings);
		if (!backend.editEntry) throw new Error("this memory backend cannot edit individual entries");
		const session =
			typeof p.sessionId === "string"
				? [...this.host.allSessions()].find(live => live.sessionId === p.sessionId)?.agentSession
				: undefined;
		const result = await backend.editEntry(
			{ agentDir: getAgentDir(), cwd: this.host.cwd(), ...(session ? { session } : {}) },
			op === "update"
				? { op: "update", id: p.id, text: p.text as string }
				: op === "pin"
					? { op: "pin", id: p.id }
					: op === "unpin"
						? { op: "unpin", id: p.id }
						: { op: "forget", id: p.id },
		);
		return result;
	}

	/** Resolve the memory directory a journal request targets: an explicit
	 *  bot id wins, then the named live session's scope, then cwd. Null when
	 *  the active backend is not the file-backed MuseMem store (journal
	 *  batches are a file-store concept; other backends keep their own
	 *  history or none). */
	async #journalCwd(p: { sessionId?: unknown; cwd?: unknown; botId?: unknown }): Promise<string | null> {
		const settings = this.host.settings();
		if (!settings) return null;
		const { resolveMemoryBackend } = await import("../../memory-backend/resolve");
		const backend = await resolveMemoryBackend(settings);
		if (backend.id !== "musemem" && backend.id !== "local") return null;
		const { memoryDirectoryFor } = await import("../../memory-backend/memory-directory");
		if (typeof p.botId === "string" && p.botId.trim()) {
			return memoryDirectoryFor(this.host.cwd(), `bot:${p.botId.trim()}`);
		}
		if (typeof p.sessionId === "string" && p.sessionId) {
			const live = [...this.host.allSessions()].find(l => l.sessionId === p.sessionId);
			if (live) return memoryDirectoryFor(live.cwd, live.agentSession.getMemoryScope?.());
		}
		return typeof p.cwd === "string" && p.cwd.length > 0 ? path.resolve(p.cwd) : this.host.cwd();
	}

	/** Tidy/contradiction batches recorded in the memory journal, newest
	 *  first, for the memory tab's undo list. */
	async journal(params: unknown): Promise<unknown> {
		const p = (params ?? {}) as { sessionId?: unknown; cwd?: unknown; botId?: unknown };
		const cwd = await this.#journalCwd(p);
		if (cwd === null) return { supported: false, batches: [] };
		const { listMemoryBatches } = await import("../../memories");
		return { supported: true, batches: await listMemoryBatches(getAgentDir(), cwd) };
	}

	/** Undo one journal batch whole (tidy/contradiction passes), then refresh
	 *  the live session's frozen memory snapshot when one is named. */
	async undoBatch(params: unknown): Promise<unknown> {
		const p = (params ?? {}) as { sessionId?: unknown; cwd?: unknown; botId?: unknown; batch?: unknown };
		if (typeof p.batch !== "string" || !p.batch) throw new Error("batch is required");
		const cwd = await this.#journalCwd(p);
		if (cwd === null) return { ok: false, undone: 0, skipped: 0 };
		const { undoMemoryBatch } = await import("../../memories");
		const result = await undoMemoryBatch(getAgentDir(), cwd, p.batch);
		if (typeof p.sessionId === "string" && p.sessionId) {
			const live = [...this.host.allSessions()].find(l => l.sessionId === p.sessionId);
			try {
				if (live) {
					const { clearMemoryToolDeveloperInstructionsCache } = await import("../../memories");
					clearMemoryToolDeveloperInstructionsCache(live.agentSession);
					await live.agentSession.refreshBaseSystemPrompt();
				}
			} catch {
				// Next rebuild picks the restored rows up regardless.
			}
		}
		return { ok: true, ...result };
	}

	/**
	 * Answer a question about memory, or change it, from one sentence.
	 *
	 * The model runs beside the conversation, never inside it: the request carries
	 * the numbered entries and the person's sentence and nothing else. Pulling in
	 * the last turns would both answer from the wrong place and throw away the
	 * prompt cache of whatever turn is in flight.
	 *
	 * Changes are applied one by one and each reports its own outcome, so a partial
	 * success says which part happened. The list is returned with the answer so the
	 * dialog never has to guess what the new state is.
	 */
	async ask(params: unknown): Promise<unknown> {
		const settings = this.host.settings();
		if (!settings) throw new Error("settings unavailable");
		const p = (params ?? {}) as { text?: unknown; sessionId?: unknown; language?: unknown };
		const text = typeof p.text === "string" ? p.text.trim() : "";
		if (!text) throw new Error("Type a question or a change first.");
		const live =
			typeof p.sessionId === "string"
				? [...this.host.allSessions()].find(session => session.sessionId === p.sessionId)
				: undefined;
		if (!live) throw new Error("open a conversation first: the memory model runs on its session");
		const { resolveMemoryBackend } = await import("../../memory-backend/resolve");
		const backend = await resolveMemoryBackend(settings);
		if (!backend.listEntries) throw new Error("this memory backend has nothing to ask about");
		const context = { agentDir: getAgentDir(), cwd: live.cwd, session: live.agentSession };
		const entries = await backend.listEntries(context);

		const { planMemoryChanges, runMemoryAsk } = await import("../../memories/ask");
		// A session with no model cannot answer, and that is an ordinary state
		// (a bot whose model was never picked): say so instead of throwing from
		// inside the model call.
		const model = live.agentSession.model;
		if (!model) throw new Error("pick a model for this conversation first, then ask again");
		const answer = await runMemoryAsk({
			model,
			apiKey: live.agentSession.modelRegistry.resolver(model, live.sessionId),
			entries,
			text,
			...(typeof p.language === "string" ? { language: p.language } : {}),
		});

		const plan = planMemoryChanges(answer.changes, entries);
		const failures: string[] = [];
		if (backend.save) {
			for (const fact of plan.adds) {
				try {
					await backend.save(context, { content: fact, scope: "project" });
				} catch (failure) {
					failures.push(failure instanceof Error ? failure.message : String(failure));
				}
			}
		} else if (plan.adds.length > 0) {
			failures.push("this memory backend cannot save new entries from here");
		}
		if (backend.editEntry) {
			for (const edit of plan.edits) {
				try {
					const result = await backend.editEntry(context, edit);
					if (!result.ok) failures.push(result.error ?? "the entry could not be changed");
				} catch (failure) {
					failures.push(failure instanceof Error ? failure.message : String(failure));
				}
			}
		} else if (plan.edits.length > 0) {
			failures.push("this memory backend cannot edit individual entries");
		}
		// A change that named an entry outside the list is not a silent no-op: the
		// person asked for something and should know it did not happen.
		for (const number of plan.rejected) failures.push(`entry ${number} is not in the list`);

		const listed = await backend.listEntries(context);
		return {
			reply: answer.reply,
			changes: { applied: plan.adds.length + plan.edits.length, failures },
			entries: listed,
		};
	}

	/** Pending idle-review suggestions for one owner (the island pod reads these). */
	/** Import memories from another AI assistant's pasted reply into the
	 *  MuseMem cross-project store (`_global/imported.md`). File-backed backends
	 *  only: other backends keep opaque stores without a source/date sections
	 *  file. Validation, parsing, dedupe, locking and atomic write live in
	 *  `memories/imported.ts`; imported content is sanitized as user data and
	 *  never interpreted as system instructions. */
	async importMemories(params: unknown): Promise<unknown> {
		const settings = this.host.settings();
		if (!settings) throw new Error("settings unavailable");
		const { resolveMemoryBackend } = await import("../../memory-backend/resolve");
		const backend = await resolveMemoryBackend(settings);
		if (backend.id !== "musemem" && backend.id !== "local") {
			throw new Error(
				"Importing memories is available with the MuseMem memory backend. Switch memory.backend to musemem first.",
			);
		}
		if (settings.getSettingValue("musemem.globalScope") === false) {
			throw new Error(
				"Cross-project memory is disabled (musemem.globalScope). Enable it before importing memories.",
			);
		}
		const p = (params ?? {}) as { provider?: unknown; text?: unknown };
		const { importMemoriesFromAssistant } = await import("../../memories/imported");
		const result = await importMemoriesFromAssistant(getAgentDir(), { provider: p.provider, text: p.text });
		const { noteGlobalMemoryChanged } = await import("../../memories");
		noteGlobalMemoryChanged();
		return result;
	}

	async reviews(params: unknown): Promise<unknown> {
		const p = (params ?? {}) as { ownerKind?: unknown; ownerId?: unknown };
		const ownerKind = p.ownerKind === "group" ? "group" : "bot";
		if (typeof p.ownerId !== "string" || !p.ownerId) throw new Error("ownerId is required");
		const { readPendingMemoryReviews } = await import("../../bots/memory-reviews");
		return { reviews: readPendingMemoryReviews(ownerKind, p.ownerId, getAgentDir()) };
	}

	/**
	 * Decide one pending memory review (#W360 item 2). Approve applies its
	 * change/remove suggestions through the backend's `editEntry` — the only
	 * write path — in the owner's identity directory (the same derivation
	 * the review runner used). Per-suggestion failures are reported, not
	 * hidden; the record is consumed either way, since a stale suggestion
	 * against edited facts is moot by the time a person answers it.
	 */
	async reviewDecide(params: unknown): Promise<unknown> {
		const p = (params ?? {}) as { ownerKind?: unknown; ownerId?: unknown; reviewId?: unknown; approve?: unknown };
		const ownerKind = p.ownerKind === "group" ? "group" : "bot";
		if (typeof p.ownerId !== "string" || !p.ownerId) throw new Error("ownerId is required");
		if (typeof p.reviewId !== "string" || !p.reviewId) throw new Error("reviewId is required");
		const { readPendingMemoryReviews, removePendingMemoryReview } = await import("../../bots/memory-reviews");
		const record = readPendingMemoryReviews(ownerKind, p.ownerId, getAgentDir()).find(r => r.id === p.reviewId);
		if (!record) throw new Error(`Unknown memory review: ${p.reviewId}`);
		const failures: string[] = [];
		let applied = 0;
		if (p.approve === true) {
			const settings = this.host.settings();
			if (!settings) throw new Error("settings unavailable");
			const { resolveMemoryBackend } = await import("../../memory-backend/resolve");
			const { memoryDirectoryFor } = await import("../../memory-backend/memory-directory");
			const backend = await resolveMemoryBackend(settings);
			if (!backend.editEntry) throw new Error("this memory backend cannot edit individual entries");
			const scope = `${ownerKind}:${p.ownerId}`;
			const live = [...this.host.allSessions()].find(s => s.agentSession.getMemoryScope?.() === scope);
			const context = {
				agentDir: getAgentDir(),
				cwd: live ? memoryDirectoryFor(live.cwd, scope) : this.host.cwd(),
				...(live ? { session: live.agentSession } : {}),
			};
			for (const suggestion of record.suggestions) {
				if (suggestion.action === "keep") continue;
				try {
					const result = await backend.editEntry(
						context,
						suggestion.action === "remove"
							? { op: "forget", id: suggestion.entryId }
							: { op: "update", id: suggestion.entryId, text: suggestion.newText ?? "" },
					);
					if (result.ok) applied++;
					else failures.push(result.error ?? `entry ${suggestion.entryText} could not be changed`);
				} catch (failure) {
					failures.push(failure instanceof Error ? failure.message : String(failure));
				}
			}
		}
		removePendingMemoryReview(ownerKind, p.ownerId, p.reviewId, getAgentDir());
		return { ok: true, applied, failures };
	}
}
