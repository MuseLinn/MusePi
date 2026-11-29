import "./happy-dom-shim";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { draftKey, readDraft } from "@musepi/client-core/src/lib/drafts";
import { prefillComposer } from "../src/lib/composer-prefill";

const KEY = draftKey("host", "session-1");

beforeEach(() => {
	localStorage.removeItem(KEY);
});

afterEach(() => {
	localStorage.removeItem(KEY);
	document.body.innerHTML = "";
});

describe("prefillComposer", () => {
	test("writes the draft when no composer is mounted", () => {
		expect(prefillComposer("fix this", { scope: "host", sessionId: "session-1" })).toBe(true);
		expect(readDraft(KEY)).toBe("fix this");
	});

	test("without a composer and without a scope there is nowhere to put it", () => {
		expect(prefillComposer("fix this")).toBe(false);
	});

	test("an empty text is a no-op rather than an empty draft overwrite", () => {
		expect(prefillComposer("", { scope: "host", sessionId: "session-1" })).toBe(false);
	});

	test("types into a mounted textarea composer instead of the draft", () => {
		const composer = document.createElement("div");
		composer.className = "gui-composer";
		const textarea = document.createElement("textarea");
		textarea.value = "existing ";
		composer.appendChild(textarea);
		document.body.appendChild(composer);
		expect(prefillComposer("more", { scope: "host", sessionId: "session-1" })).toBe(true);
		expect(textarea.value).toBe("existing more");
		expect(document.activeElement === textarea).toBe(true);
	});
});
