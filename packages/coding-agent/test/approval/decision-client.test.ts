import { describe, expect, test } from "bun:test";
import {
	buildDecisionEndpointUrl,
	callDecisionModelForReview,
	parseDecisionModelResponse,
	resolveDecisionProtocol,
} from "../../src/approval/decision-client";
import { matrixDecision, verifyAuthorization } from "../../src/approval/matrix";

const localOrigin = ["http", "127.0.0.1:8787"].join("://");
const remoteOrigin = ["https", "decision.local"].join("://");

describe("decision-client", () => {
	test("resolveDecisionProtocol detects decision APIs and kind", () => {
		expect(resolveDecisionProtocol({ api: "openai-decisions" })).toBe("openai-decisions");
		expect(resolveDecisionProtocol({ api: "system-one" })).toBe("system-one");
		expect(resolveDecisionProtocol({ api: "openai-completions", kind: "decision" })).toBe("openai-decisions");
		expect(resolveDecisionProtocol({ api: "openai-completions" })).toBeNull();
	});

	test("buildDecisionEndpointUrl normalizes /v1 without duplication", () => {
		expect(buildDecisionEndpointUrl(remoteOrigin, "openai-decisions")).toBe(`${remoteOrigin}/v1/decisions`);
		expect(buildDecisionEndpointUrl(`${remoteOrigin}/v1/`, "openai-decisions")).toBe(`${remoteOrigin}/v1/decisions`);
		expect(buildDecisionEndpointUrl(`${remoteOrigin}/v1/decisions`, "openai-decisions")).toBe(
			`${remoteOrigin}/v1/decisions`,
		);
		expect(buildDecisionEndpointUrl(`${remoteOrigin}/v1`, "system-one")).toBe(`${remoteOrigin}/v1/systemone`);
		expect(buildDecisionEndpointUrl(remoteOrigin, "system-one")).toBe(`${remoteOrigin}/v1/systemone`);
	});

	test("parses openai-decisions response into ReviewVerdict and allows low risk", () => {
		const verdict = parseDecisionModelResponse("openai-decisions", {
			model: "decider-1",
			answers: [
				{ type: "choice", name: "risk_level", choice: "low", probabilities: [], confidence: 0.95 },
				{ type: "choice", name: "user_authorization", choice: "unknown", probabilities: [], confidence: 0.7 },
				{ type: "choice", name: "outcome", choice: "allow", probabilities: [], confidence: 0.9 },
			],
		});
		expect(verdict.riskLevel).toBe("low");
		expect(verdict.outcome).toBe("allow");
		expect(verdict.authorization.evidence).toEqual([]);
		const verified = verifyAuthorization(verdict.authorization, []);
		expect(
			matrixDecision({ riskLevel: verdict.riskLevel, authorizationLevel: verified.level, outcome: verdict.outcome })
				.decision,
		).toBe("allow");
	});

	test("high risk from decision model conservatively escalates to manual without citation ids", () => {
		const verdict = parseDecisionModelResponse("system-one", {
			model: "sys1",
			answers: {
				risk_level: { type: "choice", choice: "high", probabilities: {}, confidence: 0.9 },
				user_authorization: { type: "choice", choice: "high", probabilities: {}, confidence: 0.9 },
				outcome: { type: "choice", choice: "allow", probabilities: {}, confidence: 0.9 },
			},
		});
		const verified = verifyAuthorization(verdict.authorization, [{ source: "user", id: "u1", text: "go ahead" }]);
		expect(verified.level).toBe("unknown");
		const decision = matrixDecision({
			riskLevel: verdict.riskLevel,
			authorizationLevel: verified.level,
			outcome: verdict.outcome,
		});
		expect(decision.decision).toBe("manual");
		expect(decision.reasonCode).toBe("authorization-insufficient");
	});

	test("refusal and malformed answers throw fail-closed ReviewError", () => {
		expect(() =>
			parseDecisionModelResponse("openai-decisions", {
				model: "decider-1",
				answers: [{ type: "refusal", name: "risk_level", message: "blocked" }],
			}),
		).toThrow(/blocked/);

		expect(() =>
			parseDecisionModelResponse("system-one", {
				model: "sys1",
				answers: { risk_level: { type: "choice", choice: "bogus" } },
			}),
		).toThrow(/missing|invalid/i);
	});

	test("callDecisionModelForReview sends bearer auth and posts openai-decisions payload", async () => {
		let capturedUrl = "";
		let capturedAuth = "";
		let capturedBody: { model: string; questions: Array<{ name: string }> } | null = null;
		const verdict = await callDecisionModelForReview({
			protocol: "openai-decisions",
			baseUrl: `${localOrigin}/v1`,
			modelId: "fast-decider",
			apiKey: "secret-key",
			redactedInput: '{"tool":"bash"}',
			fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
				capturedUrl = String(url);
				capturedAuth = (init?.headers as Record<string, string>)?.authorization ?? "";
				capturedBody = JSON.parse(String(init?.body));
				return new Response(
					JSON.stringify({
						model: "fast-decider",
						answers: [
							{ type: "choice", name: "risk_level", choice: "medium", probabilities: [], confidence: 0.9 },
							{
								type: "choice",
								name: "user_authorization",
								choice: "medium",
								probabilities: [],
								confidence: 0.8,
							},
							{ type: "choice", name: "outcome", choice: "allow", probabilities: [], confidence: 0.9 },
						],
					}),
					{ status: 200, headers: { "content-type": "application/json" } },
				);
			}) as typeof fetch,
		});
		expect(capturedUrl).toBe(`${localOrigin}/v1/decisions`);
		expect(capturedAuth).toBe("Bearer secret-key");
		const body = capturedBody as { model: string; questions: Array<{ name: string }> } | null;
		expect(body?.model).toBe("fast-decider");
		expect(body?.questions.map(q => q.name)).toEqual(["risk_level", "user_authorization", "outcome"]);
		expect(verdict.riskLevel).toBe("medium");
		expect(verdict.outcome).toBe("allow");
	});
});
