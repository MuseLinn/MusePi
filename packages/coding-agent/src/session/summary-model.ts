import type { Api, Model } from "@musepi/pi-ai";
import { isRetryableRoleModelError } from "../config/model-resolver";

/**
 * 摘要用哪个模型 —— 纯函数，便于单测，也让"配置契约"与"怎么读设置"分开。
 *
 * 与标题共用一条纪律但**不共用同一条链**：
 * - 标题是抽取几个词，`tiny` 优先（`title-generator.ts` 的 `tiny → commit → smol`）；
 * - 摘要是读整段转录再切分意图，小模型会自信地编，所以 `smol` 优先。
 *
 * 三种来源，优先级从高到低：
 * 1. 显式覆盖（`session.summary.model`）：可填角色别名或 `provider/id`；
 * 2. 角色链 `smol → tiny`；
 * 3. 会话模型。
 *
 * 覆盖值解析不出来时**不静默沿用会话模型**，而是落回角色链：静默沿用会让一个
 * 填错的配置看起来像"摘要本来就要花主力的钱"，真正的原因被藏起来了。调用方
 * 通过返回值旁的告警日志说明这件事。
 */
export interface SummaryModelInput {
	/** `session.summary.model`：空字符串表示按角色链。 */
	override: string;
	/** 已解析的角色链结果（调用方按 `["smol","tiny"]` 解析），缺省即该角色未配。 */
	roles: { smol?: Model<Api>; tiny?: Model<Api> };
	/** 都解析不到时的回落。 */
	fallback: Model<Api> | undefined;
	/** 用于把 `provider/id` 覆盖值匹配到具体模型。 */
	available: readonly Model<Api>[];
	/** 把角色别名（`@smol`）解析成模型；不是别名形式时返回 undefined。 */
	resolveAlias(value: string): Model<Api> | undefined;
}

export function resolveSessionSummaryModel(input: SummaryModelInput): Model<Api> | undefined {
	const override = input.override.trim();
	if (override) {
		const byAlias = input.resolveAlias(override);
		if (byAlias) return byAlias;
		const direct = input.available.find(m => `${m.provider}/${m.id}` === override || m.id === override);
		if (direct) return direct;
		// 落下去走角色链，由调用方记一条 warn。
	}
	return input.roles.smol ?? input.roles.tiny ?? input.fallback;
}

export interface SummaryModelChainInput {
	/** `session.summary.model`：空字符串表示按默认角色链。 */
	override: string;
	/** 已按 `effectivePatterns` 展开的候选模型列表（按优先级排列）。 */
	roleCandidates: {
		smol?: readonly Model<Api>[];
		tiny?: readonly Model<Api>[];
		default?: readonly Model<Api>[];
	};
	/** 兜底候选（通常为 available[0]）。 */
	fallback?: Model<Api>;
	available: readonly Model<Api>[];
	/** 把角色别名或逗号分隔回退模式展开为所有命中的模型。 */
	resolvePatternList(value: string): readonly Model<Api>[];
}

/**
 * 返回去重后的摘要候选模型链（按优先级排列）：
 * 显式覆盖 → smol 及其回退 → tiny 及其回退 → default 及其回退 → fallback。
 * 用于在首个模型命中 429 / 额度耗尽 / 临时故障时自动顺延尝试下一个可用模型。
 */
export function resolveSessionSummaryModelChain(input: SummaryModelChainInput): Model<Api>[] {
	const out: Model<Api>[] = [];
	const seen = new Set<string>();
	const push = (model: Model<Api> | undefined): void => {
		if (!model) return;
		const key = `${model.provider}/${model.id}`;
		if (seen.has(key)) return;
		seen.add(key);
		out.push(model);
	};
	const override = input.override.trim();
	if (override) {
		const expanded = input.resolvePatternList(override);
		for (const m of expanded) push(m);
		if (expanded.length === 0) {
			const direct = input.available.find(m => `${m.provider}/${m.id}` === override || m.id === override);
			push(direct);
		}
	}
	for (const m of input.roleCandidates.smol ?? []) push(m);
	for (const m of input.roleCandidates.tiny ?? []) push(m);
	for (const m of input.roleCandidates.default ?? []) push(m);
	push(input.fallback);
	return out;
}

/** Return true when a summary error warrants trying the next model in the fallback chain. */
export function isRetryableSummaryError(message: string): boolean {
	return isRetryableRoleModelError(message);
}
