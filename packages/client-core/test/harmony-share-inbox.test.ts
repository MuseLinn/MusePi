import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const SRC = readFileSync(
	join(import.meta.dir, "../../../apps/harmony/entry/src/main/ets/common/share-inbox.ets"),
	"utf8",
);

interface ShareInboxModule {
	isShareWantAction(action: string | undefined): boolean;
	parseApprovalDeepLink(uri: string): { requestId: string; approve: boolean } | null;
	buildApprovalDeepLink(requestId: string, approve: boolean): string;
	enqueueShareJson(queueJson: string, payloadJson: string): string;
	drainShareQueue(queueJson: string): string;
	enqueueApprovalJson(queueJson: string, action: { requestId: string; approve: boolean }): string;
	shiftApprovalJson(queueJson: string): string;
	buildSharePayloadJson(subject: string, text: string, imagesJson: string): string;
	sharePayloadHasContent(payloadJson: string): boolean;
}

function loadShareInbox(): ShareInboxModule {
	const stripped = SRC.replace(/^import\s+[\s\S]*?from\s+['"][^'"]+['"];\s*$/gm, "").replace(/^export\s+/gm, "");
	const transpiler = new Bun.Transpiler({ loader: "ts" });
	const js = transpiler.transformSync(stripped);
	const factory = new Function(
		`${js}
		return {
			isShareWantAction,
			parseApprovalDeepLink,
			buildApprovalDeepLink,
			enqueueShareJson,
			drainShareQueue,
			enqueueApprovalJson,
			shiftApprovalJson,
			buildSharePayloadJson,
			sharePayloadHasContent,
		};`,
	) as () => ShareInboxModule;
	return factory();
}

describe("HarmonyOS share inbox and approval URI helpers", () => {
	const inbox = loadShareInbox();

	test("recognizes sendData wants and ignores ordinary launches", () => {
		expect(inbox.isShareWantAction("ohos.want.action.sendData")).toBe(true);
		expect(inbox.isShareWantAction("action.system.home")).toBe(false);
	});

	test("parses Approve / Deny notification URIs and round-trips the builder", () => {
		const approve = inbox.buildApprovalDeepLink("req 99", true);
		expect(inbox.parseApprovalDeepLink(approve)).toEqual({ requestId: "req 99", approve: true });
		expect(inbox.parseApprovalDeepLink("musepi://approval?requestId=abc&approve=0")).toEqual({
			requestId: "abc",
			approve: false,
		});
		expect(inbox.parseApprovalDeepLink("musepi://sessions?focus=approval")).toBeNull();
	});

	test("queues share payloads and approval actions, then drains them once", () => {
		const payload = inbox.buildSharePayloadJson("Notes", "hello", "[]");
		expect(inbox.sharePayloadHasContent(payload)).toBe(true);
		const queued = inbox.enqueueShareJson("[]", payload);
		const drained = JSON.parse(inbox.drainShareQueue(queued)) as { items: unknown[]; remaining: string };
		expect(drained.items).toHaveLength(1);
		expect(drained.remaining).toBe("[]");

		const withApprove = inbox.enqueueApprovalJson("[]", { requestId: "r1", approve: true });
		const shifted = JSON.parse(inbox.shiftApprovalJson(withApprove)) as {
			action: { requestId: string; approve: boolean };
			remaining: string;
		};
		expect(shifted.action).toEqual({ requestId: "r1", approve: true });
		expect(shifted.remaining).toBe("[]");
	});
});
