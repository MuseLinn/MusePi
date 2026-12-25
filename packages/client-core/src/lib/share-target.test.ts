import { beforeEach, describe, expect, it } from "bun:test";
import {
	consumePendingShare,
	enqueuePendingShare,
	hasPendingShare,
	mergeSharedTextIntoDraft,
	normalizeSharedPayload,
	sharedImageToFile,
} from "./share-target";

describe("share-target", () => {
	beforeEach(() => {
		consumePendingShare();
	});

	it("filters empty or non-image malformed payloads", () => {
		expect(normalizeSharedPayload(null)).toBeNull();
		expect(normalizeSharedPayload({})).toBeNull();
		expect(normalizeSharedPayload({ text: "   ", subject: "\n" })).toBeNull();
		expect(
			normalizeSharedPayload({
				images: [{ name: "doc.pdf", mimeType: "application/pdf", data: "AAAA" }],
			}),
		).toBeNull();
		expect(
			normalizeSharedPayload({
				subject: " Bug ",
				text: " Error trace ",
				images: [{ name: "", mimeType: "image/png", data: "iVBORw0KGgo=" }],
			}),
		).toEqual({
			subject: "Bug",
			text: "Error trace",
			images: [{ name: "shared-image", mimeType: "image/png", data: "iVBORw0KGgo=" }],
		});
	});

	it("drains queued payloads exactly once in FIFO order", () => {
		expect(hasPendingShare()).toBe(false);
		enqueuePendingShare({ text: "first" });
		enqueuePendingShare({ text: "second" });
		expect(hasPendingShare()).toBe(true);
		expect(consumePendingShare()).toEqual([{ text: "first" }, { text: "second" }]);
		expect(hasPendingShare()).toBe(false);
		expect(consumePendingShare()).toEqual([]);
	});

	it("merges subject and text into drafts without clobbering existing text or duplicating subject", () => {
		expect(mergeSharedTextIntoDraft("", { subject: "Crash", text: "Stack trace" })).toBe("Crash\nStack trace");
		expect(mergeSharedTextIntoDraft("", { subject: "https://example.com", text: "https://example.com" })).toBe(
			"https://example.com",
		);
		expect(mergeSharedTextIntoDraft("Please check", { text: "Error line 42" })).toBe("Please check\n\nError line 42");
		expect(
			mergeSharedTextIntoDraft("Keep me", { images: [{ name: "a.png", mimeType: "image/png", data: "AA==" }] }),
		).toBe("Keep me");
	});

	it("decodes base64 shared images into a File preserving name and mimeType", async () => {
		const rawBytes = new Uint8Array([137, 80, 78, 71]);
		const base64 = btoa(String.fromCharCode(...rawBytes));
		const file = sharedImageToFile({ name: "shot.png", mimeType: "image/png", data: base64 });
		expect(file.name).toBe("shot.png");
		expect(file.type).toBe("image/png");
		expect(new Uint8Array(await file.arrayBuffer())).toEqual(rawBytes);
	});
});
