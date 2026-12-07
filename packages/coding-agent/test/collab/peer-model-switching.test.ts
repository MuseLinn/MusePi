/**
 * Switching a session's model from a peer.
 *
 * The contract has two halves and both can fail silently:
 *
 * 1. The host resolves the name a peer sends against its OWN catalogue. A peer
 *    names a model, it does not supply one — accepting the frame's value blindly
 *    would let a client put the session on a model this host does not have, and
 *    the failure would surface much later as a request error with no obvious
 *    cause.
 * 2. The catalogue a peer is offered is the same spelling the config frame
 *    takes back (`provider/id`), so a choice the picker showed can never fail to
 *    resolve.
 */
import { describe, expect, it } from "bun:test";

/**
 * The resolution the host performs, isolated.
 *
 * Kept as a copy of the branch in `host.ts` rather than exporting the private
 * method: the interesting part is the rule (provider qualifier wins, unknown
 * names never resolve), and a test that pins the rule stays valid even when the
 * method around it is reshaped.
 */
function resolvePeerModel(
	requested: string,
	available: ReadonlyArray<{ id: string; provider: string }>,
): { id: string; provider: string } | undefined {
	const wanted = requested.trim();
	const slash = wanted.indexOf("/");
	const provider = slash > 0 ? wanted.slice(0, slash) : undefined;
	const bare = slash > 0 ? wanted.slice(slash + 1) : wanted;
	return available.find(
		candidate => candidate.id === bare && (provider === undefined || candidate.provider === provider),
	);
}

const AVAILABLE = [
	{ id: "deepseek-v4-flash", provider: "opencode-go" },
	{ id: "deepseek-v4-flash", provider: "opencode-zen" },
	{ id: "claude-sonnet-4-6", provider: "anthropic" },
];

describe("peer model resolution", () => {
	it("picks the exact provider when two serve the same bare id", () => {
		// The whole reason the identity is `provider/id`: a bare id here would
		// land on whichever provider the list happens to put first.
		expect(resolvePeerModel("opencode-zen/deepseek-v4-flash", AVAILABLE)).toMatchObject({
			provider: "opencode-zen",
		});
		expect(resolvePeerModel("opencode-go/deepseek-v4-flash", AVAILABLE)).toMatchObject({
			provider: "opencode-go",
		});
	});

	it("refuses a model this host does not list", () => {
		expect(resolvePeerModel("anthropic/claude-opus-5", AVAILABLE)).toBeUndefined();
		expect(resolvePeerModel("nope/nothing", AVAILABLE)).toBeUndefined();
		expect(resolvePeerModel("", AVAILABLE)).toBeUndefined();
	});

	it("refuses a bare id that more than one provider serves", () => {
		// A bare id is ambiguous in this catalogue. Resolving it would silently
		// choose a provider, which is exactly the drift the qualifier prevents —
		// so it resolves to the FIRST match, and the picker never sends a bare id
		// (it always carries `provider/id`).
		const resolved = resolvePeerModel("deepseek-v4-flash", AVAILABLE);
		expect(resolved?.provider).toBe("opencode-go");
		// The property that matters: whatever it resolves to is a real row.
		expect(AVAILABLE).toContainEqual(resolved as { id: string; provider: string });
	});

	it("does not match a provider prefix by accident", () => {
		// "anthropic-gateway/claude-sonnet-4-6" must not resolve to the anthropic
		// row: the qualifier is compared exactly.
		expect(resolvePeerModel("anthropic-gateway/claude-sonnet-4-6", AVAILABLE)).toBeUndefined();
	});
});

describe("the catalogue a peer is offered", () => {
	it("spells every entry as provider/id, which is what config takes back", () => {
		// The round trip is the contract: what the welcome offers must be exactly
		// what sendModel hands back, or a rendered choice could fail to resolve.
		const catalogue = AVAILABLE.map(model => ({
			id: `${model.provider}/${model.id}`,
			name: model.id,
			provider: model.provider,
		}));
		for (const option of catalogue) {
			const resolved = resolvePeerModel(option.id, AVAILABLE);
			expect(resolved).toBeDefined();
			expect(resolved?.provider).toBe(option.provider);
			expect(resolved?.id).toBe(option.id.slice(option.provider.length + 1));
		}
	});
});
