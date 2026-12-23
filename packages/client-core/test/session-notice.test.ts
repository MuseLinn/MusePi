import { describe, expect, it } from "bun:test";
import { sessionNoticeForEvent } from "../src/lib/session-notice";

describe("sessionNoticeForEvent xdev suppression", () => {
	it("suppresses info-level xdev mount telemetry notices", () => {
		expect(
			sessionNoticeForEvent(
				{
					type: "notice",
					level: "info",
					source: "xdev",
					message: "xd://: mounted 291 devices",
				},
				"s1",
			),
		).toBeNull();
	});

	it("still surfaces warning and error notices from xdev", () => {
		const warn = sessionNoticeForEvent(
			{
				type: "notice",
				level: "warning",
				source: "xdev",
				message: "xd://: device failed to mount",
			},
			"s1",
		);
		expect(warn).not.toBeNull();
		if (warn && "toast" in warn) {
			expect(warn.toast.kind).toBe("warning");
			expect(warn.toast.message).toBe("xd://: device failed to mount");
		}
	});
});
