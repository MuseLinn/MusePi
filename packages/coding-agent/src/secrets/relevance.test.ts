import { describe, expect, it } from "bun:test";
import { rankByRelevance, relevanceScore, relevanceTokens } from "./relevance";

describe("secret alternative relevance", () => {
	it("splits snake_case, kebab-case and camelCase and drops generic credential words", () => {
		expect(relevanceTokens("my_github-API_KEY")).toEqual(["github"]);
		expect(relevanceTokens("stripeWebhookSecret")).toEqual(["stripe", "webhook"]);
		expect(relevanceTokens("MY_API_TOKEN")).toEqual([]);
		expect(relevanceTokens("ACME_LOGIN")).toEqual(["acme"]);
		expect(relevanceTokens("")).toEqual([]);
	});

	it("weights a name hit above purpose hits", () => {
		const nameHit = relevanceScore(relevanceTokens("STRIPE_BILLING_KEY"), [
			{ text: "ALPHA_STRIPE_KEY", weight: 4 },
			{ text: "ledger", weight: 1 },
		]);
		const purposeHits = relevanceScore(relevanceTokens("STRIPE_BILLING_KEY"), [
			{ text: "GITHUB_TOKEN", weight: 4 },
			{ text: "stripe billing automation", weight: 1 },
		]);
		expect(nameHit).toBe(4);
		expect(purposeHits).toBe(2);
		expect(nameHit).toBeGreaterThan(purposeHits);
	});

	it("sorts score descending, then name ascending, without mutating the input", () => {
		const items = [
			{ name: "ZETA_STRIPE_KEY", purpose: "ledger" },
			{ name: "GITHUB_TOKEN", purpose: "stripe billing automation" },
			{ name: "ALPHA_STRIPE_KEY", purpose: "ledger" },
			{ name: "PAYMENTS_API_KEY", purpose: "stripe payouts" },
			{ name: "STRIPE_WEBHOOK_SECRET", purpose: "sign webhooks" },
		];
		const order = items.map(item => item.name);
		const ranked = rankByRelevance(
			items,
			"STRIPE_BILLING_KEY",
			item => [
				{ text: item.name, weight: 4 },
				{ text: item.purpose, weight: 1 },
			],
			item => item.name,
		);
		expect(ranked.map(item => item.name)).toEqual([
			"ALPHA_STRIPE_KEY",
			"STRIPE_WEBHOOK_SECRET",
			"ZETA_STRIPE_KEY",
			"GITHUB_TOKEN",
			"PAYMENTS_API_KEY",
		]);
		expect(items.map(item => item.name)).toEqual(order);
	});

	it("returns all zero-scored candidates in name order when the query has only generic words", () => {
		const items = [{ name: "ZETA" }, { name: "ALPHA" }, { name: "MIDDLE" }];
		expect(
			rankByRelevance(
				items,
				"MY_API_TOKEN",
				() => [],
				item => item.name,
			).map(item => item.name),
		).toEqual(["ALPHA", "MIDDLE", "ZETA"]);
	});
});
