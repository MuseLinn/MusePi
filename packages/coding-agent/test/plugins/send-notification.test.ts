import { describe, expect, test } from "bun:test";
import { DismissNotificationTool } from "../../src/plugins/interaction/notifications/dismiss-tool";
import { SendNotificationTool } from "../../src/plugins/interaction/notifications/tool";

/** Minimal host capture: the tools' only output is what they tell the host. */
function host() {
	const notices: unknown[] = [];
	const dismissals: string[] = [];
	return {
		notices,
		dismissals,
		uiContext: {
			notify: () => {},
			notifyRich: (notice: unknown) => notices.push(notice),
			dismissNotice: (key: string) => dismissals.push(key),
		},
	};
}

describe("send_notification", () => {
	test("publishes the whole note, title and details included", async () => {
		const h = host();
		const tool = new SendNotificationTool();
		await tool.execute(
			"call-1",
			{
				title: "Nightly build failed",
				message: "3 tests failed",
				details: "at foo.test.ts:12",
				level: "error",
				key: "build",
			},
			undefined,
			undefined,
			{ uiContext: h.uiContext },
		);
		expect(h.notices).toEqual([
			{
				level: "error",
				title: "Nightly build failed",
				message: "3 tests failed",
				details: "at foo.test.ts:12",
				key: "build",
			},
		]);
	});

	test("defaults to info and tells the model to retract a keyed note", async () => {
		const h = host();
		const tool = new SendNotificationTool();
		const result = await tool.execute(
			"call-2",
			{ title: "Waiting", message: "On the review", key: "wait" },
			undefined,
			undefined,
			{ uiContext: h.uiContext },
		);
		expect((h.notices[0] as { level: string }).level).toBe("info");
		expect(result.content).toEqual([
			{
				type: "text",
				text: "Notification published. Retract it with dismiss_notification once the condition is over.",
			},
		]);
	});

	test("falls back to the plain notify on a host with no rich surface", async () => {
		const plain: Array<[string, string | undefined]> = [];
		const tool = new SendNotificationTool();
		await tool.execute("call-3", { title: "Heads up", message: "Something happened" }, undefined, undefined, {
			uiContext: { notify: (message: string, type?: string) => plain.push([message, type]) },
		});
		expect(plain).toEqual([["Something happened", "info"]]);
	});

	test("publishing is a read-level action with no durable flush", () => {
		const tool = new SendNotificationTool();
		expect(tool.approval).toBe("read");
		expect(tool.requiresDurableIntent).toBe(false);
	});
});

describe("dismiss_notification", () => {
	test("retracts by key", async () => {
		const h = host();
		const tool = new DismissNotificationTool();
		await tool.execute("call-4", { key: "build" }, undefined, undefined, { uiContext: h.uiContext });
		expect(h.dismissals).toEqual(["build"]);
	});

	test("a host without the capability is a no-op, not a failure", async () => {
		const tool = new DismissNotificationTool();
		const result = await tool.execute("call-5", { key: "gone" }, undefined, undefined, {
			uiContext: { notify: () => {} },
		});
		expect(result.content).toEqual([{ type: "text", text: "Notification retracted." }]);
	});
});
