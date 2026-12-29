import { afterEach, describe, expect, it } from "bun:test";
import { COLLAB_PROTO, formatCollabLink } from "@musepi/collab-proto";
import type { AgentSnapshot, SessionHeader, SessionState, WorkspaceSessionInfo } from "@musepi/pi-wire";
import { renderToStaticMarkup } from "react-dom/server";
import { deleteLaneIdentity, HeaderBar, nativeSessionPayload } from "../src/components/shell/HeaderBar";
import { setLocale } from "../src/i18n/index.js";
import { PeerClient } from "../src/lib/client";

const LINK = formatCollabLink("wss://relay.example.com", "roomroomroom1234", new Uint8Array(32), new Uint8Array(16));
const HEADER: SessionHeader = { type: "session", id: "s1", timestamp: "2026-06-12T00:00:00Z", cwd: "/work" };

function state(overrides: Partial<SessionState> = {}): SessionState {
	return { isStreaming: false, queuedMessageCount: 0, cwd: "/work", participants: [], ...overrides };
}

function clientWith(stateOverrides: Partial<SessionState> = {}): PeerClient {
	const client = new PeerClient(LINK, "tester");
	client.applyFrameForTest({
		t: "welcome",
		proto: COLLAB_PROTO,
		header: HEADER,
		state: state(stateOverrides),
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
	(globalThis as Record<string, unknown>).window = {
		matchMedia: () => ({ matches, addEventListener: () => {}, removeEventListener: () => {} }),
	};
}

afterEach(() => {
	setLocale("en-US");
	delete (globalThis as Record<string, unknown>).window;
});

describe("deleteLaneIdentity RPC contract", () => {
	it("addresses bot.delete and group.delete by { id }, not the display kind key", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		const client = {
			rpc: async (method: string, params?: Record<string, unknown>) => {
				calls.push({ method, params });
				return { ok: true };
			},
		};
		await deleteLaneIdentity(client, "bot", "bob");
		await deleteLaneIdentity(client, "group", "design-room");
		expect(calls).toEqual([
			{ method: "bot.delete", params: { id: "bob" } },
			{ method: "group.delete", params: { id: "design-room" } },
		]);
	});
});

describe("HeaderBar bot session title", () => {
	it("names a bot session by its bot owner, never by a stored session title", () => {
		mockMatchMedia(false);
		const sessions: WorkspaceSessionInfo[] = [
			{
				id: "b1",
				title: "帮我清理一下缓存",
				cwd: "/work",
				messageCount: 1,
				working: false,
				paused: false,
				live: true,
				kind: "bot",
				owner: { kind: "bot", id: "alice" },
				ownerName: "Alice",
				updatedAt: 1,
			},
		];
		const html = renderToStaticMarkup(
			<HeaderBar {...props(clientWith())} sessions={sessions} focusedSessionId="b1" />,
		);
		expect(html).toContain("Alice");
		expect(html).not.toContain("帮我清理一下缓存");
	});

	it("names a group session by its ownerName and includes ownerName, unread, failed, and lane in nativeSessionPayload", () => {
		mockMatchMedia(false);
		const sessions: WorkspaceSessionInfo[] = [
			{
				id: "g1",
				title: "Sprint sync",
				cwd: "/work",
				messageCount: 3,
				working: false,
				paused: false,
				live: true,
				kind: "group",
				owner: { kind: "group", id: "room-1" },
				ownerName: "Core Team",
				updatedAt: 1,
			},
		];
		const html = renderToStaticMarkup(
			<HeaderBar {...props(clientWith())} sessions={sessions} focusedSessionId="g1" />,
		);
		expect(html).toContain("Core Team");

		const parsed = JSON.parse(
			nativeSessionPayload(sessions, "g1", [], 0, [], {}, new Map([["g1", { unread: true, failed: true }]])),
		) as { sessions: Array<Record<string, unknown>> };
		expect(parsed.sessions[0]).toMatchObject({
			id: "g1",
			ownerName: "Core Team",
			unread: true,
			failed: true,
			lane: "group",
		});
	});
});

describe("HeaderBar renders reader copy, not wire vocabulary", () => {
	it("labels the phase dot instead of printing the phase id", () => {
		mockMatchMedia(false);
		const html = renderToStaticMarkup(<HeaderBar {...props(clientWith())} />);
		// `welcome` with no entries lands on the live phase.
		expect(html).toContain('title="Connected"');
		expect(html).not.toContain('title="live"');
	});

	it("labels the thinking level with the ladder's own words", () => {
		mockMatchMedia(false);
		const html = renderToStaticMarkup(<HeaderBar {...props(clientWith({ thinkingLevel: "xhigh" }))} />);
		expect(html).toContain("Maximum");
		// The raw rung id must not reach the chip's text node.
		expect(html).not.toContain(">xhigh<");
	});

	it("keeps an unknown thinking level readable rather than relabelling it", () => {
		mockMatchMedia(false);
		const html = renderToStaticMarkup(<HeaderBar {...props(clientWith({ thinkingLevel: "turbo" }))} />);
		expect(html).toContain(">turbo<");
	});

	it("labels participant roles instead of printing host/peer", () => {
		mockMatchMedia(false);
		const html = renderToStaticMarkup(
			<HeaderBar
				{...props(
					clientWith({
						participants: [
							{ name: "Ada", role: "host" },
							{ name: "Bo", role: "peer" },
						],
					}),
				)}
			/>,
		);
		expect(html).toContain("Ada · Computer");
		expect(html).toContain("Bo · Peer");
		expect(html).not.toContain("Ada · host");
		expect(html).not.toContain("Bo · peer");
	});

	it("follows the active locale for the same chip", () => {
		mockMatchMedia(false);
		setLocale("zh-CN");
		const html = renderToStaticMarkup(<HeaderBar {...props(clientWith({ thinkingLevel: "low" }))} />);
		expect(html).toContain("低");
	});
});

describe("HeaderBar mobile session list entry", () => {
	// isMobileSurface: (hover: none) + innerWidth < 1100 — mock both.
	function mockMobileSurface(): void {
		(globalThis as Record<string, unknown>).window = {
			innerWidth: 390,
			matchMedia: () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }),
		};
	}

	const SESSIONS = [{ id: "s1" }, { id: "s2" }] as unknown as WorkspaceSessionInfo[];

	it("renders the session switch inside the island when sessions exist", () => {
		setLocale("en-US");
		mockMobileSurface();
		const html = renderToStaticMarkup(
			<HeaderBar {...props(clientWith())} sessions={SESSIONS} focusedSessionId="s1" />,
		);
		expect(html).toContain("gui-agent-island-switch");
		expect(html).toContain('aria-label="Sessions"');
	});

	it("renders no session switch without a session list", () => {
		setLocale("en-US");
		mockMobileSurface();
		const html = renderToStaticMarkup(<HeaderBar {...props(clientWith())} sessions={null} focusedSessionId="s1" />);
		expect(html).toContain("gui-agent-island");
		expect(html).not.toContain("gui-agent-island-switch");
		expect(html).not.toContain('aria-label="Sessions"');
	});

	it("hides the switch on the settings panel (the desktop title button's gate)", () => {
		setLocale("en-US");
		mockMobileSurface();
		const html = renderToStaticMarkup(
			<HeaderBar {...props(clientWith())} sessions={SESSIONS} focusedSessionId="s1" activePanel="settings" />,
		);
		expect(html).not.toContain("gui-agent-island-switch");
	});
});
