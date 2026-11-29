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
		// The markup `ComposerEditor` really renders: its own host class plus the
		// attribute both skins stamp. The old fixture used `.gui-composer`, a class
		// no running surface ever had, which is how this pass hid the fact that the
		// lookup missed in the app.
		const host = document.createElement("div");
		host.className =
			"musepi-composer-editor musepi-composer-editor--session gui-composer-editor gui-composer-editor--session";
		host.setAttribute("data-composer-input", "");
		const textarea = document.createElement("textarea");
		textarea.value = "existing ";
		host.appendChild(textarea);
		document.body.appendChild(host);
		expect(prefillComposer("more", { scope: "host", sessionId: "session-1" })).toBe(true);
		expect(textarea.value).toBe("existing more");
		expect(document.activeElement === textarea).toBe(true);
	});

	test("the fixture is the markup the composer actually mounts", () => {
		// A guard against this file drifting back to a class nobody renders: a
		// `.gui-composer` wrapper alone must NOT count as a mounted composer.
		const decoy = document.createElement("div");
		decoy.className = "gui-composer";
		const inner = document.createElement("textarea");
		decoy.appendChild(inner);
		document.body.appendChild(decoy);
		// With only the decoy present the composer is unreachable, so the scope
		// fallback owns the text — and the decoy's textarea stays untouched.
		expect(prefillComposer("x", { scope: "host", sessionId: "session-1" })).toBe(true);
		expect(inner.value).toBe("");
		expect(readDraft(KEY)).toBe("x");
	});

	test("finds the editor inside the host the component renders", () => {
		const host = document.createElement("div");
		host.className = "gui-composer-editor gui-composer-editor--session";
		host.setAttribute("data-composer-input", "");
		const textarea = document.createElement("textarea");
		textarea.value = "";
		host.appendChild(textarea);
		document.body.appendChild(host);
		expect(prefillComposer("nested", { scope: "host", sessionId: "session-1" })).toBe(true);
		expect(textarea.value).toBe("nested");
		// The live editor took it, so the draft fallback must not also fire.
		expect(localStorage.getItem(KEY)).toBeNull();
	});
});
