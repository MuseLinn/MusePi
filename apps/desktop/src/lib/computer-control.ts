/**
 * 「谁在控制这台电脑」——一个状态枚举，不是两个布尔。
 *
 * 为什么必须是枚举：接管（人上手）与忙碌（agent 在跑）看着像两件独立的事，
 * 于是很容易各存一个布尔——但那会产生一个谁都答不出的合法状态：`busy` 与
 * `held` 同时为真时，屏幕上到底该显示"它在动"还是"你在动"？两个布尔能表达
 * 四种组合，其中一种是废话，另一种是矛盾。
 *
 * 四个状态互斥且穷尽，每一个都对应一句人能读的话和一个能做的动作：
 *
 * | 状态 | 谁在动 | 用户能做什么 |
 * | --- | --- | --- |
 * | `idle` | 没人 | 什么都不用做 |
 * | `agent` | agent | 接管 |
 * | `user` | 你 | 交还 |
 * | `waiting` | 没人，但 agent 在等 | 放它继续 |
 *
 * `waiting` 是这套设计里最容易被忽略的一格：agent 撞上了一个必须前台操作
 * 不可的窗口，而当前策略是"不乱抢焦点"。这时候它既没在跑也没在等你接管，
 * 它在等一个许可。把这一格并进 `agent` 会让界面一直显示"正在操作"而屏幕
 * 一动不动；并进 `idle` 会让 agent 静默挂住。
 */

/** 电脑的四种控制状态。
 *
 * 状态与它的文案都住在这个纯模块里，因为「现在的状态叫什么」和「这个状态
 * 允许什么动作」是同一个判断的两半——拆开写迟早会出现界面显示"正在操作"
 * 而按钮却给"交还"的情况。
 */
import type { TranslationKey } from "@musepi/client-core";

export type ComputerControlState = "idle" | "agent" | "user" | "waiting";

/** agent 为什么在等。只有 `waiting` 时有值。 */
export type ComputerWaitingReason = "user-idle" | "approval";

export interface ComputerControl {
	state: ComputerControlState;
	/** `waiting` 时的原因；其他状态缺席。 */
	waitingFor?: ComputerWaitingReason;
	/** 当前动作作用的应用名（有就显示，没有就不占位）。 */
	app?: string;
}

/** 每个状态一句人话。文案在这里而不在组件里，因为它是状态的一部分。 */
export function controlStateKey(state: ComputerControlState): TranslationKey {
	switch (state) {
		case "agent":
			return "tools.computerStateAgent";
		case "user":
			return "tools.computerStateUser";
		case "waiting":
			return "tools.computerStateWaiting";
		default:
			return "tools.computerStateIdle";
	}
}

/**
 * 这个状态下该给哪个按钮。
 *
 * 返回 `null` 表示没有可做的动作——`idle` 时候给一个灰按钮只会让人去点它。
 */
export function controlAction(state: ComputerControlState): "takeover" | "handback" | "continue" | null {
	switch (state) {
		case "agent":
			return "takeover";
		case "user":
			return "handback";
		case "waiting":
			return "continue";
		default:
			return null;
	}
}

/**
 * 现在能不能接管。
 *
 * 只有 agent 正在动的时候接管才有意义——它接手的是"那只手"。`waiting` 时
 * 该做的是放它继续（或者直接拒绝），而不是抢过来；`idle` 时没有手可以接。
 */
export function canTakeOver(state: ComputerControlState): boolean {
	return state === "agent";
}
