import type { Api, Model } from "@musepi/pi-ai";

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
