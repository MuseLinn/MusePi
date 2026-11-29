import { describe, expect, it } from "bun:test";
import { resolveSessionSummaryModel } from "../src/session/summary-model";

/**
 * 摘要用哪个模型。
 *
 * 这条优先级是配置契约的一部分，不是实现细节：一个配置错误的覆盖值如果悄悄
 * 沿用会话模型，用户会以为"摘要本来就要花主力的钱"，而真正的原因是他填错了。
 *
 * 与标题的链刻意不同：标题 `tiny` 优先（抽取几个词），摘要 `smol` 优先（读整段
 * 转录再切分意图，小模型会自信地编）。
 */

const model = (id: string, provider = "prov") => ({ id, provider }) as never;

describe("resolveSessionSummaryModel", () => {
	const session = model("session-model");
	const roles = { smol: model("smol-model"), tiny: model("tiny-model") };

	it("uses the smol role before tiny", () => {
		expect(
			resolveSessionSummaryModel({
				override: "",
				roles,
				fallback: session,
				available: [],
				resolveAlias: () => undefined,
			}),
		).toBe(roles.smol as never);
	});

	it("falls to tiny when no smol role is assigned", () => {
		expect(
			resolveSessionSummaryModel({
				override: "",
				roles: { tiny: roles.tiny },
				fallback: session,
				available: [],
				resolveAlias: () => undefined,
			}),
		).toBe(roles.tiny as never);
	});

	it("falls back to the session model when neither role resolves", () => {
		// 宁可花主力的钱，也不要静默地不生成。
		expect(
			resolveSessionSummaryModel({
				override: "",
				roles: {},
				fallback: session,
				available: [],
				resolveAlias: () => undefined,
			}),
		).toBe(session as never);
	});

	it("lets an explicit role alias win over the chain", () => {
		const slow = model("slow-model");
		expect(
			resolveSessionSummaryModel({
				override: "@slow",
				roles,
				fallback: session,
				available: [],
				resolveAlias: value => (value === "@slow" ? slow : undefined),
			}),
		).toBe(slow as never);
	});

	it("accepts provider/id as the override", () => {
		const target = model("x", "acme");
		expect(
			resolveSessionSummaryModel({
				override: "acme/x",
				roles,
				fallback: session,
				available: [model("x", "other"), target],
				resolveAlias: () => undefined,
			}),
		).toBe(target as never);
	});

	it("derives @role from a bare alias form the settings allow", () => {
		const slow = model("slow-model");
		expect(
			resolveSessionSummaryModel({
				override: "@slow",
				roles: {},
				fallback: session,
				available: [],
				resolveAlias: value => (value === "@slow" ? slow : undefined),
			}),
		).toBe(slow as never);
	});

	it("reports an unresolvable override instead of silently following the session", () => {
		// 静默沿用会让配置错误看起来像"摘要本来就这么贵"：落回角色链，由调用方记 warn。
		const out = resolveSessionSummaryModel({
			override: "no/such-model",
			roles,
			fallback: session,
			available: [model("x")],
			resolveAlias: () => undefined,
		});
		expect(out).toBe(roles.smol as never);
		expect(out).not.toBe(session as never);
	});

	it("returns the fallback when nothing at all is available", () => {
		expect(
			resolveSessionSummaryModel({
				override: "",
				roles: {},
				fallback: undefined,
				available: [],
				resolveAlias: () => undefined,
			}),
		).toBeUndefined();
	});
});
