import * as fs from "node:fs";
import * as path from "node:path";
import type { SessionSummary } from "@musepi/pi-wire";
import type { SummarySignature } from "../session/session-summary";

/**
 * 意图摘要的 sidecar：一个会话一个文件，存摘要本身加上它对应的转录签名。
 *
 * 为什么不塞进会话文件：摘要是**派生物**，不是对话。写进转录会让它出现在
 * 每一条读转录的路径上（导出、搜索、分支、压缩），而它不是任何一轮说过的话。
 * 独立文件也让"删掉重生成"变成一次 unlink。
 *
 * 签名随摘要一起存，是这份缓存能自证新鲜的全部依据：转录一动，签名就不匹配,
 * 读的一方据此知道该重新生成，而不是把旧摘要当成当前状态展示。
 *
 * 读写都是尽力而为：一份摘要读不出来绝不能让会话打不开。
 */

export function summarySidecarPath(sessionId: string, dir: string): string {
	return path.join(dir, `${sessionId}.summary.json`);
}

interface StoredSummary {
	summary: SessionSummary;
	signature: SummarySignature;
	generatedAt: number;
	/** 生成时覆盖到的用户轮次；下一次据此判断是否到了重新生成的时机。 */
	turnMark: number;
}

function coerceStored(raw: unknown): StoredSummary | null {
	if (!raw || typeof raw !== "object") return null;
	const o = raw as Record<string, unknown>;
	const summary = o.summary as SessionSummary | undefined;
	const signature = o.signature as SummarySignature | undefined;
	if (!summary || !Array.isArray(summary.intents)) return null;
	if (!signature || !("mtimeMs" in signature) || typeof signature.generation !== "number") return null;
	return {
		summary,
		signature: {
			mtimeMs: typeof signature.mtimeMs === "number" ? signature.mtimeMs : null,
			generation: signature.generation,
		},
		generatedAt: typeof o.generatedAt === "number" ? o.generatedAt : 0,
		turnMark: typeof o.turnMark === "number" ? o.turnMark : 0,
	};
}

export async function readSummarySidecar(sessionId: string, dir: string): Promise<StoredSummary | null> {
	try {
		const raw = await fs.promises.readFile(summarySidecarPath(sessionId, dir), "utf8");
		return coerceStored(JSON.parse(raw));
	} catch (error) {
		// 缺失/损坏都当作"没有摘要"：这是缓存，不是事实来源。
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
			console.warn(`[daemon] summary sidecar read failed for ${sessionId}: ${String(error)}`);
		}
		return null;
	}
}

/**
 * 写入一份摘要。**写入前再比一次签名**：读转录与写结果之间如果又落进来一条
 * 消息，这份摘要就是对着旧转录生成的，此时拒绝写入，让下一次重新生成。
 *
 * 返回是否真的写了——调用方据此知道要不要告诉界面刷新。
 */
export async function writeSummarySidecar(
	sessionId: string,
	dir: string,
	payload: { summary: SessionSummary; signature: SummarySignature; generatedAt: number; turnMark: number },
	currentSignature: SummarySignature,
): Promise<boolean> {
	if (
		currentSignature.mtimeMs === null ||
		payload.signature.mtimeMs === null ||
		currentSignature.mtimeMs !== payload.signature.mtimeMs ||
		currentSignature.generation !== payload.signature.generation
	) {
		return false;
	}
	try {
		await fs.promises.mkdir(dir, { recursive: true });
		await fs.promises.writeFile(summarySidecarPath(sessionId, dir), JSON.stringify(payload));
		return true;
	} catch (error) {
		console.warn(`[daemon] summary sidecar write failed for ${sessionId}: ${String(error)}`);
		return false;
	}
}

/** 会话被删除时一并清掉它的派生物。失败不重要：没有会话就没人读它。 */
export async function deleteSummarySidecar(sessionId: string, dir: string): Promise<void> {
	await fs.promises.unlink(summarySidecarPath(sessionId, dir)).catch((error: NodeJS.ErrnoException) => {
		if (error.code !== "ENOENT") {
			console.warn(`[daemon] summary sidecar delete failed for ${sessionId}: ${String(error)}`);
		}
	});
}

export type { StoredSummary };
