import { afterEach, describe, expect, it, vi } from "bun:test";
import { COLLAB_PROTO, formatCollabLink } from "@musepi/collab-proto";
import type { AgentSnapshot, SessionHeader, SessionState } from "@musepi/pi-wire";
import { renderToStaticMarkup } from "react-dom/server";
import { HeaderBar } from "../src/components/shell/HeaderBar";
import { PeerClient } from "../src/lib/client";

const LINK = formatCollabLink("wss://relay.example.com", "roomroomroom1234", new Uint8Array(32), new Uint8Array(16));
const HEADER: SessionHeader = { type: "session", id: "s1", timestamp: "2026-06-12T00:00:00Z", cwd: "/work" };
const STATE: SessionState = { isStreaming: false, queuedMessageCount: 0, cwd: "/work", participants: [] };

function liveClient(): PeerClient {
	const client = new PeerClient(LINK, "tester");
	client.applyFrameForTest({
		t: "welcome",
		proto: COLLAB_PROTO,
		header: HEADER,
		state: STATE,
		agents: [] as AgentSnapshot[],
		entryCount: 0,
	});
	return client;
}

const props = (client: PeerClient) => ({
	client,
	railOpen: false,
	onToggleRail: () => {},
	onLeave: () => {},
	activePanel: null as "board" | "scheduled" | "files" | "dock" | null,
	onSelectPanel: () => {},
	currentLink: LINK,
	onSwitchTo: () => {},
	sessions: null,
	focusedSessionId: null,
	onSelectSession: () => {},
	onNewSession: () => {},
});

function mockMatchMedia(matches: boolean): void {
	// bun:test has no DOM — provide a minimal window.matchMedia for the
	// HeaderBar's `typeof window === "undefined"` guard and initial state.
	(globalThis as Record<string, unknown>).window = {
		matchMedia: () => ({
			matches,
			addEventListener: () => {},
			removeEventListener: () => {},
		}),
	};
}

afterEach(() => {
	vi.restoreAllMocks();
	delete (globalThis as Record<string, unknown>).window;
});

describe("HeaderBar narrow-phone panel collapse (≤520px)", () => {
	it("wide layout keeps Board inline and groups the secondary panels behind the panels menu", () => {
		const client = liveClient();
		mockMatchMedia(false);
		const html = renderToStaticMarkup(<HeaderBar {...props(client)} />);
		// Board stays inline; Task Center and the other secondary panels live in the grouped panels menu.
		expect(html).toContain('title="Board"');
		expect(html).toContain('title="Panels"');
		expect(html).not.toContain('title="Task Center"');
		expect(html).not.toContain('title="Workspace"');
		// No collapsed menu.
		expect(html).not.toContain("sh-panel-menu-pop");
	});

	it("narrow layout collapses the four panel buttons into one panels menu", () => {
		const client = liveClient();
		mockMatchMedia(true);
		const html = renderToStaticMarkup(<HeaderBar {...props(client)} />);
		// The collapsed trigger is present, and the four wide buttons are gone.
		expect(html).toContain('title="Panels"');
		expect(html).not.toContain('title="Board"');
		expect(html).not.toContain('title="Task Center"');
	});
});
