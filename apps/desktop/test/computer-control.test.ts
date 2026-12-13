import "./happy-dom-shim";
/**
 * 控制状态机。
 *
 * 这些测试守的是一件具体的事：**不存在的状态不能被表达出来**。两个布尔的
 * 版本能表达四种组合，其中"agent 在动"和"你接管了"同时成立是矛盾的；
 * 枚举让那个状态在类型层面就不存在，这里再把每个状态对应的动作钉死。
 */
import { describe, expect, test } from "bun:test";
import {
	type ComputerControlState,
	canTakeOver,
	controlAction,
	controlStateKey,
} from "@musepi/client-core/src/lib/computer-control";

const STATES: ComputerControlState[] = ["idle", "agent", "user", "waiting"];

describe("computer control states", () => {
	test("every state has exactly one action", () => {
		expect(STATES.map(controlAction)).toEqual(
			["null", "takeover", "handback", "continue"].map(id => (id === "null" ? null : id)),
		);
	});

	test("takeover is only offered while the agent is actually operating", () => {
		// `waiting` deliberately does NOT allow takeover: the agent is not
		// holding the machine, it is asking permission. The right answer there
		// is "continue" or a refusal, not grabbing the wheel.
		expect(STATES.filter(canTakeOver)).toEqual(["agent"]);
	});

	test("every state names itself, with no fallthrough to idle", () => {
		const keys = STATES.map(controlStateKey);
		// Four distinct keys: a switch missing a case silently returning the
		// idle text is how "You have the computer" shows up while the agent runs.
		expect(new Set(keys).size).toBe(4);
		expect(keys).toEqual([
			"tools.computerStateIdle",
			"tools.computerStateAgent",
			"tools.computerStateUser",
			"tools.computerStateWaiting",
		]);
	});

	test("idle offers nothing to click", () => {
		// A disabled-looking button is still a button; not rendering one is the
		// honest answer when there is nothing to do.
		expect(controlAction("idle") === null).toBe(true);
	});
});
