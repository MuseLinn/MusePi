import { describe, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { COLLAB_PROTO, formatCollabLink } from "@musepi/collab-proto";
import type { AgentSnapshot, SessionHeader, SessionState } from "@musepi/pi-wire";
import type { KeyboardEvent } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Composer, shouldSubmitOnEnter } from "../src/components/shell/Composer";
import type { PeerSnapshot } from "../src/lib/client";
import { PeerClient } from "../src/lib/client";

// react-dom/server's legacy browser build reads `window` while rendering;
// the bunfig preload only warms react-dom/client's detection, so SSR suites
// rendering a component with live client state need a DOM present. Register
// happy-dom for this file (the same GlobalRegistrator pattern the desktop
// suites use); the shouldSubmitOnEnter cases below are pure and unaffected.
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

const LINK = formatCollabLink("wss://relay.example.com", "roomroomroom1234", new Uint8Array(32), new Uint8Array(16));

const HEADER: SessionHeader = { type: "session", id: "s1", timestamp: "2026-06-12T00:00:00Z", cwd: "/work" };
const STATE: SessionState = { isStreaming: true, queuedMessageCount: 0, cwd: "/work", participants: [] };

/** Seed a live client through the real frame path (Composer subscribes to the client now). */
function clientWithAsk(uiRequest: PeerSnapshot["uiRequest"]): PeerClient {
	const client = new PeerClient(LINK, "tester");
	client.applyFrameForTest({
		t: "welcome",
		proto: COLLAB_PROTO,
		header: HEADER,
		state: STATE,
		agents: [] as AgentSnapshot[],
		entryCount: 0,
	});
	if (uiRequest) client.applyFrameForTest({ t: "ui-request", request: uiRequest });
	return client;
}

describe("Composer host UI requests", () => {
	it("renders selectable ask responses for mobile peers", () => {
		const html = renderToStaticMarkup(
			<Composer
				client={clientWithAsk({
					reqId: 1,
					kind: "select",
					title: "Continue?",
					options: ["Yes", { label: "No", description: "Stop here" }],
					selectionMarker: "radio",
				})}
			/>,
		);

		expect(html).toContain("Continue?");
		expect(html).toContain("Yes");
		expect(html).toContain("Stop here");
	});

	it("renders a submit field for custom ask responses", () => {
		const html = renderToStaticMarkup(
			<Composer client={clientWithAsk({ reqId: 2, kind: "editor", title: "Other", prefill: "draft" })} />,
		);

		expect(html).toContain("Other");
		expect(html).toContain("draft");
		expect(html).toContain("Submit");
	});

	it("keeps the editor submit enabled for whitespace-only drafts", () => {
		const html = renderToStaticMarkup(
			<Composer client={clientWithAsk({ reqId: 3, kind: "editor", title: "Other", prefill: "   " })} />,
		);

		const submit = { found: false, disabled: false };
		new HTMLRewriter()
			.on("button", {
				element(el) {
					if (el.getAttribute("title") === "Submit response") {
						submit.found = true;
						submit.disabled = el.hasAttribute("disabled");
					}
				},
			})
			.transform(html);

		expect(submit.found).toBe(true);
		expect(submit.disabled).toBe(false);
	});
});

type KeyEvt = KeyboardEvent<HTMLTextAreaElement>;

function keydown(key: string, opts: { shiftKey?: boolean; isComposing?: boolean } = {}): KeyEvt {
	return {
		key,
		shiftKey: opts.shiftKey ?? false,
		nativeEvent: { isComposing: opts.isComposing ?? false },
	} as KeyEvt;
}

describe("shouldSubmitOnEnter IME guard", () => {
	it("submits on a plain Enter with no composition", () => {
		expect(shouldSubmitOnEnter(keydown("Enter"), false)).toBe(true);
	});

	it("does not submit while nativeEvent.isComposing is true", () => {
		expect(shouldSubmitOnEnter(keydown("Enter", { isComposing: true }), false)).toBe(false);
	});

	it("does not submit while the WebKit composing ref is still set", () => {
		expect(shouldSubmitOnEnter(keydown("Enter"), true)).toBe(false);
	});

	it("does not submit on Shift+Enter (newline)", () => {
		expect(shouldSubmitOnEnter(keydown("Enter", { shiftKey: true }), false)).toBe(false);
	});

	it("ignores non-Enter keys", () => {
		expect(shouldSubmitOnEnter(keydown("a"), false)).toBe(false);
	});
});
