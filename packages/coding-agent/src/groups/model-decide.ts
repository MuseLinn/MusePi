/**
 * 用普通模型做一次房间路由决策。
 *
 * 与 `title-generator` 同一个套路：一次 `completeSimple`，一个受约束的答案，
 * 任何失败都返回 null。区别只在任务——这里不是生成文本，而是从一组成员里挑
 * 一个 id。
 *
 * 为什么值得有：决策网关（JEV / OpenRouter decisions）要额外的 URL 与密钥，
 * 而「这条消息该谁答」对任何会读中文的模型都不难。让房间在没配网关时也能
 * `auto`，比要求先接一个外部服务实用得多。
 */

import { completeSimple } from "@musepi/pi-ai";
import type { Model } from "@musepi/pi-catalog/types";
import { logger } from "@musepi/pi-utils";
import type { ModelRegistry } from "../config/model-registry";
import type { Settings } from "../config/settings";

/** 决策只要一个 id，不需要长输出。 */
const DECIDE_MAX_TOKENS = 32;

/**
 * 让模型从 `members` 里挑一个 id。
 *
 * `resolveModel` 决定用哪个模型：设置里的 `groups.deciderModel`，否则沿用
 * 会话当前模型。找不到模型、没有密钥、模型答非所问——都返回 null，由调用方
 * 回落到房间自己的规则。
 */
export async function decideGroupRoute(args: {
	prompt: string;
	registry: ModelRegistry;
	settings: Settings;
	sessionId?: string;
	currentModel?: Model<never>;
	metadata?: Record<string, unknown>;
	signal?: AbortSignal;
}): Promise<string | null> {
	const model = pickDeciderModel(args.registry, args.settings, args.currentModel);
	if (!model) return null;
	try {
		const apiKey = await args.registry.getApiKey(model, args.sessionId);
		if (!apiKey) return null;
		const response = await completeSimple(
			model,
			{
				systemPrompt: [
					"You route messages in a group chat. Answer with exactly one member id from the list you are given, and nothing else.",
				],
				messages: [{ role: "user", content: args.prompt, timestamp: Date.now() }],
			},
			{
				apiKey: args.registry.resolver(model, args.sessionId),
				maxTokens: DECIDE_MAX_TOKENS,
				disableReasoning: true,
				// Greedy decode: routing is a choice, not a composition. A model
				// sampling freely invents ids that are not in the room.
				temperature: 0,
				...(args.metadata ? { metadata: args.metadata } : {}),
				...(args.signal ? { signal: args.signal } : {}),
			},
		);
		if (response.stopReason === "error") {
			logger.warn("group decider: response error", { errorMessage: response.errorMessage });
			return null;
		}
		return extractAnswer(response.content);
	} catch (error) {
		// A decision is an optional layer; its failure must not fail the room.
		logger.warn("group decider: call failed", { error: error instanceof Error ? error.message : String(error) });
		return null;
	}
}

/** 从回复里取出那段文本。 */
function extractAnswer(content: unknown): string | null {
	if (typeof content === "string") return content.trim() || null;
	if (!Array.isArray(content)) return null;
	const parts: string[] = [];
	for (const part of content) {
		if (part && typeof part === "object" && (part as { type?: string }).type === "text") {
			const text = (part as { text?: unknown }).text;
			if (typeof text === "string") parts.push(text);
		}
	}
	const flat = parts.join("").trim();
	return flat || null;
}

/**
 * 用哪个模型做决策：设置里的优先，否则会话当前模型。
 *
 * 后者是刻意的：一个没配任何决策模型的房间仍然能 `auto`，用的是它已经在跑的
 * 模型——比要求先配置再能用要好。
 */
function pickDeciderModel(
	registry: ModelRegistry,
	settings: Settings,
	currentModel?: Model<never>,
): Model<never> | null {
	const configured = String(settings.get("groups.deciderModel") ?? "").trim();
	if (configured) {
		for (const model of registry.getAvailable()) {
			if (`${model.provider}/${model.id}` === configured || model.id === configured) return model as Model<never>;
		}
		logger.debug("group decider: configured model not available, falling back", { configured });
	}
	return currentModel ?? null;
}
