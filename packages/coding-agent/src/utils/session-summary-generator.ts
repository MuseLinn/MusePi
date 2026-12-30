import { type Api, completeSimple, type Model } from "@musepi/pi-ai";
import { logger } from "@musepi/pi-utils";
import type { SessionSummary } from "@musepi/pi-wire";
import type { ModelRegistry } from "../config/model-registry";
import { isRetryableRoleModelError } from "../config/model-resolver";
import type { Settings } from "../config/settings";
import summarySystemPrompt from "../prompts/system/session-summary.md" with { type: "text" };
import { extractSummaryJson } from "../session/session-summary";
import { renderTranscript, type Turn } from "../session/summary-transcript";

/**
 * 生成一份意图摘要。一次后台模型调用，永不抛错。
 *
 * 形状照 `generateSessionTitle`（同一套 role/model 解析、同一个 abort 信号、
 * 同样把"没有可用模型"报成 null 而不是异常）：摘要是派生物，它失败不该冒到
 * 用户那一轮对话里。区别在两处——
 *
 * - **不走 tiny 模型。** 标题是 3-7 个词的抽取，小模型够用；摘要是读整段转录
 *   再切分意图，小模型会自信地编。这里用 side-channel 模型。
 * - **输出更大。** 一份摘要带多个意图、每个带 progress 与 next_steps，几千
 *   token 是正常的。
 */

/** 一份摘要的回复上限。够放十几个意图，又不至于被一个跑飞的模型写满。 */
const SUMMARY_MAX_TOKENS = 4_000;

function uiLanguageTag(settings: Settings): string {
	const locale = (settings.get as (key: string) => unknown)("settings.locale");
	return typeof locale === "string" && locale.trim() ? locale.trim() : "";
}

export async function generateSessionSummary(
	turns: readonly Turn[],
	registry: ModelRegistry,
	settings: Settings,
	sessionId: string,
	model: Model<Api> | undefined,
	metadataResolver: (provider: string) => Record<string, unknown> | undefined,
	signal?: AbortSignal,
	fallbackModels?: readonly Model<Api>[],
): Promise<SessionSummary | null> {
	const candidates: Model<Api>[] = [];
	const seen = new Set<string>();
	for (const candidate of [model, ...(fallbackModels ?? [])]) {
		if (!candidate) continue;
		const key = `${candidate.provider}/${candidate.id}`;
		if (seen.has(key)) continue;
		seen.add(key);
		candidates.push(candidate);
	}
	if (candidates.length === 0) {
		logger.debug("session-summary: no model available", { sessionId, reason: "no-model" });
		return null;
	}
	const lang = uiLanguageTag(settings);
	// 语言行按标签填。空标签就整行去掉，让提示词与不设语言时逐字节相同。
	const system = summarySystemPrompt.includes("LANGUAGE TAG: {lang}")
		? lang
			? summarySystemPrompt.replace("LANGUAGE TAG: {lang}", `LANGUAGE TAG: ${lang}`)
			: summarySystemPrompt.replace(/\nLANGUAGE:[^\n]*\n\nLANGUAGE TAG: \{lang\}\n/, "\n")
		: summarySystemPrompt;
	const transcript = renderTranscript(turns);
	for (let i = 0; i < candidates.length; i++) {
		const candidate = candidates[i];
		try {
			const response = await completeSimple(
				candidate,
				{
					systemPrompt: [system],
					messages: [{ role: "user", content: transcript, timestamp: Date.now() }],
				},
				{
					apiKey: registry.resolver(candidate, sessionId),
					maxTokens: SUMMARY_MAX_TOKENS,
					// 抽取而不是创作：温度拉低，否则同一个会话两次生成会给出两套意图。
					temperature: 0,
					metadata: metadataResolver(candidate.provider),
					...(signal ? { signal } : {}),
				},
			);
			if (response.stopReason === "error") {
				const errMsg = response.errorMessage ?? "";
				logger.warn("session-summary: provider error", {
					sessionId,
					model: `${candidate.provider}/${candidate.id}`,
					stopReason: response.stopReason,
					errorMessage: errMsg,
				});
				if (i < candidates.length - 1 && !signal?.aborted && isRetryableRoleModelError(errMsg)) continue;
				return null;
			}
			const text = Array.isArray(response.content)
				? response.content
						.map(block => (block && typeof block === "object" && "text" in block ? String(block.text ?? "") : ""))
						.join("\n")
				: String(response.content ?? "");
			const summary = extractSummaryJson(text);
			if (!summary) {
				// 解析失败不是"这个会话没有意图"，是这一趟白跑了。调用方据此保留上一份。
				logger.debug("session-summary: reply carried no usable payload", {
					sessionId,
					reason: "unparseable",
				});
			}
			return summary;
		} catch (error) {
			const errMsg = String(error);
			logger.warn("session-summary: generation failed", {
				sessionId,
				model: `${candidate.provider}/${candidate.id}`,
				error: errMsg,
			});
			if (i < candidates.length - 1 && !signal?.aborted && isRetryableRoleModelError(errMsg)) continue;
			return null;
		}
	}
	return null;
}
