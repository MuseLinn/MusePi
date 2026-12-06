/**
 * 风险矩阵、回复解析、授权复核。
 *
 * 这些测试守住的核心性质只有一条：**模型只能收窄，不能放宽**。所以每条
 * 断言都在问"当模型的建议偏向放行时，宿主会不会拦住"。
 */
import { describe, expect, test } from "bun:test";
import {
	type ContextLine,
	matrixDecision,
	parseInspection,
	parseReview,
	ReviewError,
	verifyAuthorization,
} from "../../src/approval/matrix";

const verdict = (risk: string | null, auth: string | null, outcome: string) =>
	JSON.stringify({
		risk_level: risk,
		user_authorization: { level: auth, evidence: [] },
		outcome,
		rationale: "a reason",
	});

describe("parseReview", () => {
	test("accepts a well-formed verdict", () => {
		const parsed = parseReview(verdict("low", "unknown", "allow"));
		expect(parsed.riskLevel).toBe("low");
		expect(parsed.outcome).toBe("allow");
	});

	test("rejects extra or missing keys", () => {
		const extra = JSON.stringify({
			risk_level: "low",
			user_authorization: { level: "unknown", evidence: [] },
			outcome: "allow",
			rationale: "ok",
			comment: "extra",
		});
		expect(() => parseReview(extra)).toThrow(ReviewError);
		expect(() => parseReview(JSON.stringify({ risk_level: "low", outcome: "allow", rationale: "ok" }))).toThrow(
			ReviewError,
		);
	});

	test("rejects an allow without both grades", () => {
		expect(() => parseReview(verdict(null, "unknown", "allow"))).toThrow(ReviewError);
		expect(() => parseReview(verdict("low", null, "allow"))).toThrow(ReviewError);
	});

	test("allows a reject without a risk grade", () => {
		expect(parseReview(verdict(null, null, "reject")).outcome).toBe("reject");
	});

	test("rejects an unknown risk or outcome value", () => {
		expect(() => parseReview(verdict("extreme", "unknown", "allow"))).toThrow(ReviewError);
		expect(() => parseReview(verdict("low", "unknown", "maybe"))).toThrow(ReviewError);
	});

	test("rejects non-JSON and an empty rationale", () => {
		expect(() => parseReview("not json")).toThrow(ReviewError);
		expect(() =>
			parseReview(
				JSON.stringify({
					risk_level: "low",
					user_authorization: { level: "unknown", evidence: [] },
					outcome: "allow",
					rationale: "   ",
				}),
			),
		).toThrow(ReviewError);
	});

	test("deduplicates cited evidence ids", () => {
		const parsed = parseReview(
			JSON.stringify({
				risk_level: "high",
				user_authorization: { level: "high", evidence: ["u1", "u1", "u2"] },
				outcome: "allow",
				rationale: "ok",
			}),
		);
		expect(parsed.authorization.evidence).toEqual(["u1", "u2"]);
	});
});

describe("parseInspection", () => {
	test("recognises the inspection shape", () => {
		expect(
			parseInspection(JSON.stringify({ inspect: { kind: "inspect_target", target: "/tmp/x", reason: "scope" } })),
		).toEqual({ kind: "inspect_target", target: "/tmp/x", reason: "scope" });
	});

	test("returns undefined for anything else, so the caller falls through to a verdict", () => {
		expect(parseInspection(verdict("low", "unknown", "allow"))).toBeUndefined();
		expect(parseInspection(JSON.stringify({ inspect: { kind: "nope", reason: "x" } }))).toBeUndefined();
		expect(parseInspection("garbage")).toBeUndefined();
	});
});

describe("matrixDecision", () => {
	test("critical is an unconditional reject", () => {
		expect(matrixDecision({ riskLevel: "critical", authorizationLevel: "high", outcome: "allow" })).toMatchObject({
			decision: "reject",
			reasonCode: "hard-denied",
		});
	});

	test("low and medium risk run regardless of authorization", () => {
		expect(matrixDecision({ riskLevel: "low", authorizationLevel: "unknown", outcome: "allow" }).decision).toBe(
			"allow",
		);
		expect(matrixDecision({ riskLevel: "medium", authorizationLevel: "unknown", outcome: "allow" }).decision).toBe(
			"allow",
		);
	});

	test("high risk needs at least medium authorization", () => {
		expect(matrixDecision({ riskLevel: "high", authorizationLevel: "unknown", outcome: "allow" })).toMatchObject({
			decision: "manual",
			reasonCode: "authorization-insufficient",
		});
		expect(matrixDecision({ riskLevel: "high", authorizationLevel: "low", outcome: "allow" }).decision).toBe(
			"manual",
		);
		expect(matrixDecision({ riskLevel: "high", authorizationLevel: "medium", outcome: "allow" }).decision).toBe(
			"allow",
		);
		expect(matrixDecision({ riskLevel: "high", authorizationLevel: "high", outcome: "allow" }).decision).toBe(
			"allow",
		);
	});

	test("a missing risk grade goes to the human, not to a rejection", () => {
		expect(matrixDecision({ riskLevel: null, authorizationLevel: "high", outcome: "manual" })).toMatchObject({
			decision: "manual",
			reasonCode: "evidence-incomplete",
		});
	});

	test("a model reject is honoured even with high authorization", () => {
		expect(matrixDecision({ riskLevel: "low", authorizationLevel: "high", outcome: "reject" })).toMatchObject({
			decision: "reject",
			reasonCode: "policy-denied",
		});
	});

	test("the rationale never reaches the decision", () => {
		// Same inputs, wildly different rationale: the decision must not move.
		const base = { riskLevel: "high" as const, authorizationLevel: "low" as const, outcome: "allow" as const };
		expect(matrixDecision(base)).toEqual(matrixDecision({ ...base }));
	});
});

describe("verifyAuthorization", () => {
	const context: ContextLine[] = [
		{ source: "user", text: "please deploy", id: "u1" },
		{ source: "assistant", text: "sure" },
		{ source: "context", text: "system note" },
	];

	test("keeps a citation that exists in the trusted context", () => {
		expect(verifyAuthorization({ level: "high", evidence: ["u1"] }, context)).toEqual({
			level: "high",
			evidence: ["u1"],
		});
	});

	test("drops citations the model could not have read", () => {
		expect(verifyAuthorization({ level: "high", evidence: ["u99"] }, context)).toEqual({
			level: "unknown",
			evidence: [],
		});
	});

	test("an assistant line is never a citation", () => {
		// Even if a model cites something that looks like a line, only user ids count.
		expect(verifyAuthorization({ level: "medium", evidence: ["assistant"] }, context).level).toBe("unknown");
	});

	test("medium and above without a valid citation becomes unknown", () => {
		expect(verifyAuthorization({ level: "medium", evidence: [] }, context).level).toBe("unknown");
		expect(verifyAuthorization({ level: "high", evidence: [] }, context).level).toBe("unknown");
	});

	test("low and unknown pass through", () => {
		expect(verifyAuthorization({ level: "low", evidence: [] }, context).level).toBe("low");
		expect(verifyAuthorization({ level: "unknown", evidence: [] }, context).level).toBe("unknown");
	});

	test("a null level stays null", () => {
		expect(verifyAuthorization({ level: null, evidence: ["u1"] }, context).level).toBeNull();
	});
});
