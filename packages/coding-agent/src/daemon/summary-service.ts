import * as fs from "node:fs";
import * as path from "node:path";
import { getSessionsDir, logger } from "@musepi/pi-utils";
import type { SessionSummary } from "@musepi/pi-wire";
import { deleteSummarySidecar, readSummarySidecar, writeSummarySidecar } from "../daemon/summary-sidecar";
import { plainPathOf, resolveExistingPhysicalPath } from "../session/session-compression";
import type { SessionEntry } from "../session/session-entries";
import {
	DEFAULT_MIN_USER_TURNS,
	DEFAULT_REGENERATE_AFTER_TURNS,
	isSummaryStale,
	type SummarySignature,
	summaryGate,
} from "../session/session-summary";
import { collectTurns, countUserTurns } from "../session/summary-transcript";

/**
 * 一趟意图摘要的编排：读缓存 → 过闸门 → 取签名 → 生成 → 守卫写入。
 *
 * 这是 KiroCrew `generate_session_summary` + `_generate_locked` 的对位实现，
 * 但它那边的 dashboard 状态机与 sidecar 轮转在这里没有对应物，所以只剩"决定
 * 跑不跑、跑完写不写"这一条链。
 *
 * 三个顺序不能动，每一个都是别人踩出来的：
 *
 * 1. **闸门先于读转录。** 关闭、太少轮次是常态；让常态付一次磁盘读是白花。
 * 2. **签名先于生成。** 签名必须比它标注的内容更老：生成期间落进来一条消息
 *    会推进 mtime，写入守卫于是拒绝这份过期摘要。反过来的话，生成前后各落一
 *    条，就会存下"旧内容配新签名"，而缓存会一直把它当成最新的。
 * 3. **写入前再比一次签名。** 见 `writeSummarySidecar`。
 */

/** 同一会话同时只跑一趟。两次触发（轮次结束 + 用户点击）不该都花钱。 */
const inFlight = new Set<string>();

export interface SummarySession {
	sessionId: string;
	snapshotEntries(): readonly SessionEntry[];
	generateSummary(entries: readonly SessionEntry[]): Promise<SessionSummary | null>;
}

export interface SummaryDeps {
	dir: string;
	enabled: () => boolean;
	/** 转录文件的当前指纹。文件不存在时 mtimeMs 为 null。 */
	signature: (sessionId: string) => Promise<SummarySignature>;
}

export interface SummaryResult {
	summary: SessionSummary | null;
	/** "" 表示这一趟真的跑了；否则是为什么没跑。 */
	skip: string;
	/** 写了新摘要（界面据此刷新）。 */
	wrote: boolean;
}

/** 读一份摘要，缓存过期时返回 null 而不是旧值——旧摘要会被当成当前状态展示，
 *  那比没有更糟。 */
export async function readFreshSummary(deps: SummaryDeps, sessionId: string): Promise<SessionSummary | null> {
	const stored = await readSummarySidecar(sessionId, deps.dir);
	if (!stored) return null;
	const current = await deps.signature(sessionId);
	if (isSummaryStale(stored.signature, current)) return null;
	return stored.summary;
}

/** 不经闸门的读取：给已经决定要展示的一方用，但它仍然只交出**新鲜**的摘要。 */
export async function peekSummary(deps: SummaryDeps, sessionId: string): Promise<SessionSummary | null> {
	return readFreshSummary(deps, sessionId);
}

/**
 * 跑一趟。永不抛错：摘要失败不该表现为一次失败的对话。
 *
 * `forced` 是用户点名要的那一种，放宽的只有"冷却"——见 `summaryGate`。
 */
export async function generateAndStore(
	deps: SummaryDeps,
	session: SummarySession,
	options: { forced?: boolean; running: boolean } = { running: false },
): Promise<SummaryResult> {
	const { sessionId } = session;
	if (inFlight.has(sessionId)) return { summary: null, skip: "in-flight", wrote: false };
	inFlight.add(sessionId);
	try {
		const entries = session.snapshotEntries();
		const turns = collectTurns(entries);
		const userTurns = countUserTurns(turns);
		const stored = await readSummarySidecar(sessionId, deps.dir);
		const skip = summaryGate({
			enabled: deps.enabled(),
			inFlight: false,
			running: options.running,
			userTurns,
			minUserTurns: DEFAULT_MIN_USER_TURNS,
			turnMark: stored?.turnMark ?? 0,
			regenerateAfterTurns: DEFAULT_REGENERATE_AFTER_TURNS,
			...(options.forced ? { forced: true } : {}),
		});
		if (skip) return { summary: stored?.summary ?? null, skip, wrote: false };

		// 签名先于生成：它必须比它标注的内容更老。
		const signature = await deps.signature(sessionId);
		if (signature.mtimeMs === null) return { summary: stored?.summary ?? null, skip: "no-transcript", wrote: false };

		const summary = await session.generateSummary(entries);
		if (!summary) {
			// 生成失败：保留上一份，不覆盖。空摘要读起来像"什么都没发生"。
			logger.debug("session-summary: nothing generated, keeping the previous cache", { sessionId });
			return { summary: stored?.summary ?? null, skip: "", wrote: false };
		}
		const current = await deps.signature(sessionId);
		const wrote = await writeSummarySidecar(
			sessionId,
			deps.dir,
			{ summary, signature, generatedAt: Date.now(), turnMark: userTurns },
			current,
		);
		return { summary: wrote ? summary : (stored?.summary ?? null), skip: "", wrote };
	} catch (error) {
		logger.warn("session-summary: pass failed", { sessionId, error: String(error) });
		return { summary: null, skip: "", wrote: false };
	} finally {
		inFlight.delete(sessionId);
	}
}

/** 会话被删除时清掉它的派生物。 */
export async function forgetSummary(deps: SummaryDeps, sessionId: string): Promise<void> {
	inFlight.delete(sessionId);
	await deleteSummarySidecar(sessionId, deps.dir);
}

/** 会话的转录文件路径（`<sessionsDir>/<project>/<id>.jsonl`）。找不到时仍返回
 *  一个候选路径：指纹读不到会自然退化成"没有转录"，调用方不必在此分叉。 */
export async function transcriptPathForSession(sessionId: string): Promise<string> {
	const root = getSessionsDir();
	try {
		for (const pattern of [`*/*${sessionId}*.jsonl`, `*/*${sessionId}*.jsonl.zst`]) {
			for (const rel of new Bun.Glob(pattern).scanSync(root)) {
				return plainPathOf(path.join(root, rel));
			}
		}
	} catch {
		// 扫描失败按"没有转录"处理：摘要是缓存，不是事实来源。
	}
	return path.join(root, `${sessionId}.jsonl`);
}

/** 转录文件的指纹：mtime + size 一起用。只用 mtime 会在同毫秒内的两次写入上
 *  失效（Windows 的文件时间精度是 100ns，但不同文件系统的回绕不一致），加上
 *  大小几乎消除了误判"没变"。 */
export async function transcriptSignature(transcriptPath: string): Promise<SummarySignature> {
	try {
		const physical = (await resolveExistingPhysicalPath(transcriptPath))?.path ?? transcriptPath;
		const stat = await fs.promises.stat(physical);
		return { mtimeMs: stat.mtimeMs, generation: stat.size };
	} catch {
		return { mtimeMs: null, generation: 0 };
	}
}
