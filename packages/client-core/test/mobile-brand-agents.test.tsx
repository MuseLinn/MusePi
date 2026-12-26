import { afterAll, afterEach, describe, expect, it, vi } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { WorkspaceSessionInfo } from "@musepi/pi-wire";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ConnectScreen } from "../src/components/shell/ConnectScreen";
import { nativeSessionPayload } from "../src/components/shell/HeaderBar";
import { MOBILE_ONBOARDING_DONE_KEY, MobileOnboarding } from "../src/components/shell/MobileOnboarding";
import { MobileSplitSidebar } from "../src/components/shell/MobileSplitSidebar";
import { MuseBrandMark } from "../src/components/shell/MuseBrandMark";
import { PullToRefresh } from "../src/components/shell/PullToRefresh";
import { type LaneIdentity, SessionsSheet } from "../src/components/shell/SessionsSheet";
import { WelcomeHint } from "../src/components/shell/WelcomeHint";
import { setLocale } from "../src/i18n/index.js";
import { setCachedBotPhoto } from "../src/lib/bot-photo";
import type { SessionClient } from "../src/lib/client";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let mountedRoot: Root | null = null;

afterEach(async () => {
	if (mountedRoot) await act(async () => mountedRoot?.unmount());
	mountedRoot = null;
	localStorage.clear();
	document.body.innerHTML = "";
	setLocale("en-US");
	delete window.Capacitor;
	delete window.harmonyNative;
	vi.restoreAllMocks();
});

afterAll(() => {
	GlobalRegistrator.unregister();
});

async function mountNode(node: React.ReactElement): Promise<HTMLDivElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	mountedRoot = root;
	await act(async () => {
		root.render(node);
		await Bun.sleep(10);
	});
	return host;
}

const SAMPLE_SESSIONS: WorkspaceSessionInfo[] = [
	{
		id: "wb-1",
		title: "Refactor auth middleware",
		cwd: "/Users/dev/Projects/MusePi",
		messageCount: 6,
		working: true,
		paused: false,
		live: true,
		updatedAt: Date.now() - 60_000,
	},
	{
		id: "wb-2",
		title: "Audit bundle budget",
		cwd: "/Users/dev/Projects/client-core",
		messageCount: 3,
		working: false,
		paused: false,
		live: true,
		updatedAt: Date.now() - 300_000,
	},
	{
		id: "bot-sess-1",
		title: "Summarize release notes",
		cwd: "/Users/dev/.musepi/bots/marvin",
		messageCount: 9,
		working: false,
		paused: false,
		live: true,
		kind: "bot",
		owner: { kind: "bot", id: "marvin" },
		ownerName: "Marvin",
		updatedAt: Date.now() - 120_000,
	},
];

const SAMPLE_IDENTITIES: LaneIdentity[] = [
	{
		id: "marvin",
		name: "Marvin",
		kind: "bot",
		color: "#7c3aed",
		avatar: "punk:marvin",
	},
	{
		id: "nova",
		name: "Nova",
		kind: "bot",
		color: "#14b8a6",
		avatar: "photo",
	},
];

function fakeClient(rpcOverrides?: Record<string, unknown>): SessionClient {
	return {
		rpc: async (method: string) => {
			if (rpcOverrides && method in rpcOverrides) return rpcOverrides[method];
			if (method === "sessionStatus.list") return { states: [] };
			return {};
		},
	} as unknown as SessionClient;
}

describe("Official MusePi brand orb (MuseBrandMark) replaces all legacy pi icons", () => {
	it("renders orb and badge variants with unique SVG gradient IDs and zero external images or canvases", async () => {
		const host = await mountNode(
			createElement(
				"div",
				null,
				createElement(MuseBrandMark, { size: 48, variant: "orb" }),
				createElement(MuseBrandMark, { size: 32, variant: "badge" }),
			),
		);

		const marks = [...host.querySelectorAll("[data-brand-mark]")];
		expect(marks.length).toBe(2);
		expect(marks[0]?.getAttribute("data-brand-mark")).toBe("orb");
		expect(marks[1]?.getAttribute("data-brand-mark")).toBe("badge");
		expect(host.querySelectorAll("canvas").length).toBe(0);
		expect(host.querySelectorAll("img").length).toBe(0);
		expect(host.textContent ?? "").not.toContain("π");

		// Gradient IDs are scoped per instance so multiple marks never clash.
		const gradIds = [...host.querySelectorAll("radialGradient, linearGradient")].map(el => el.getAttribute("id"));
		expect(gradIds.length).toBe(12);
		expect(new Set(gradIds).size).toBe(12);
	});

	it("renders a single flagship orb emblem on ConnectScreen with zero legacy pi glyphs or broken img links", async () => {
		localStorage.setItem(MOBILE_ONBOARDING_DONE_KEY, "1");
		const host = await mountNode(
			createElement(ConnectScreen, {
				defaultName: "Pixel 9",
				error: null,
				onConnect: () => {},
				localRuntimeAutoProbe: false,
			}),
		);

		expect(host.querySelectorAll('.sh-connect-emblem [data-brand-mark="orb"]').length).toBe(1);
		expect(host.querySelectorAll('img[src*="favicon"]').length).toBe(0);
		expect(host.textContent ?? "").not.toContain("π");
	});

	it("replaces every legacy pi glyph across MobileOnboarding brand header, slide 1, and slide 3", async () => {
		const host = await mountNode(createElement(MobileOnboarding, { onComplete: () => {} }));
		expect(host.querySelectorAll('.mobo-brand [data-brand-mark="badge"]').length).toBe(1);
		expect(host.querySelectorAll('.mobo-sat--orb [data-brand-mark="orb"]').length).toBe(1);
		expect(host.textContent ?? "").not.toContain("π");

		// Advance to slide 3 (notification cards).
		await act(async () => {
			host.querySelector<HTMLButtonElement>(".mobo-next")?.click();
		});
		await act(async () => {
			host.querySelector<HTMLButtonElement>(".mobo-next")?.click();
		});
		expect(host.querySelectorAll('.mobo-card-icon--orb [data-brand-mark="orb"]').length).toBe(2);
		expect(host.textContent ?? "").not.toContain("π");
	});

	it("uses MuseBrandMark in WelcomeHint and PullToRefresh with zero legacy pi marks", async () => {
		const host = await mountNode(
			<div>
				<WelcomeHint hostLabel="workstation" projectLabel="MusePi" />
				<PullToRefresh onRefresh={() => {}}>
					<div>Body</div>
				</PullToRefresh>
			</div>,
		);

		expect(host.querySelectorAll('.sh-welcome-brand [data-brand-mark="orb"]').length).toBe(1);
		expect(host.querySelectorAll('.ptr-emblem [data-brand-mark="orb"]').length).toBe(1);
		expect(host.textContent ?? "").not.toContain("π");
	});
});

describe("Workbench & Bot AgentAvatar + All/Workbench/Bot lane switcher", () => {
	it("filters lanes and renders real AgentAvatar + 1-tap unstarted bots in MobileSplitSidebar", async () => {
		const openedBots: string[] = [];
		const selectedSessions: string[] = [];
		setCachedBotPhoto("nova", "data:image/png;base64,AAAA");
		try {
			const host = await mountNode(
				createElement(MobileSplitSidebar, {
					open: true,
					sessions: SAMPLE_SESSIONS,
					focusedSessionId: "wb-1",
					hostPillLabel: "All devices",
					hostRowName: "studio-pc",
					client: fakeClient(),
					laneIdentities: SAMPLE_IDENTITIES,
					onOpenDevices: () => {},
					onOpenSettings: () => {},
					onSelectSession: id => selectedSessions.push(id),
					onNewSession: () => {},
					onOpenBot: id => openedBots.push(id),
					onRefresh: () => {},
				}),
			);

			// Top-left brand uses official MuseBrandMark badge (no legacy pi).
			expect(host.querySelectorAll('.ms-brand-mark [data-brand-mark="badge"]').length).toBe(1);
			expect(host.textContent ?? "").not.toContain("π");

			// All lane shows Workbench working/idle + Bot session + unstarted Bot orphan.
			expect(host.querySelectorAll(".ms-session-avatar .gui-agent-avatar").length).toBe(4);
			expect(host.querySelectorAll('[data-split-session-id="wb-1"]').length).toBe(1);
			expect(host.querySelectorAll('[data-split-session-id="wb-2"]').length).toBe(1);
			expect(host.querySelectorAll('[data-split-session-id="bot-sess-1"]').length).toBe(1);
			expect(host.querySelectorAll('[data-split-orphan-id="bot:nova"]').length).toBe(1);
			// Nova's uploaded photo avatar renders directly inside the orphan row.
			expect(host.querySelectorAll('[data-split-orphan-id="bot:nova"] img.gui-agent-avatar-photo').length).toBe(1);

			// Switch to Workbench lane: hides bot session & bot orphan.
			const laneRadios = (): HTMLButtonElement[] => [
				...host.querySelectorAll<HTMLButtonElement>('[data-split-lane-switcher] [role="radio"]'),
			];
			expect(laneRadios().map(btn => btn.textContent?.trim())).toEqual(["All", "Workbench", "Bot"]);

			await act(async () => {
				laneRadios()[1]?.click();
			});
			expect(host.querySelectorAll('[data-split-session-id="wb-1"]').length).toBe(1);
			expect(host.querySelectorAll('[data-split-session-id="wb-2"]').length).toBe(1);
			expect(host.querySelectorAll('[data-split-session-id="bot-sess-1"]').length).toBe(0);
			expect(host.querySelectorAll('[data-split-orphan-id="bot:nova"]').length).toBe(0);

			// Switch to Bot lane: shows only bots + unstarted bot orphan, 1-tap opens Nova.
			await act(async () => {
				laneRadios()[2]?.click();
			});
			expect(host.querySelectorAll('[data-split-session-id="wb-1"]').length).toBe(0);
			expect(host.querySelectorAll('[data-split-session-id="bot-sess-1"]').length).toBe(1);
			expect(host.querySelectorAll('[data-split-orphan-id="bot:nova"]').length).toBe(1);

			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-split-orphan-id="bot:nova"]')?.click();
			});
			expect(openedBots).toEqual(["nova"]);
			expect(selectedSessions).toEqual([]);
		} finally {
			if (mountedRoot) await act(async () => mountedRoot?.unmount());
			mountedRoot = null;
			setCachedBotPhoto("nova", null);
		}
	});

	it("filters lanes and renders real AgentAvatar + 1-tap unstarted bots in SessionsSheet", async () => {
		const openedBots: string[] = [];
		setCachedBotPhoto("nova", "data:image/png;base64,BBBB");
		try {
			await mountNode(
				createElement(SessionsSheet, {
					client: fakeClient(),
					sessions: SAMPLE_SESSIONS,
					currentId: "wb-1",
					onSelect: () => {},
					open: true,
					onClose: () => {},
					laneIdentities: SAMPLE_IDENTITIES,
					onOpenBot: id => openedBots.push(id),
				}),
			);

			const card = document.querySelector(".ss-card");
			expect(card === null).toBe(false);
			if (!card) return;

			// Every Workbench row, Bot row, and Bot orphan renders a real AgentAvatar.
			expect(card.querySelectorAll(".ss-item-avatar-wrap .gui-agent-avatar").length).toBe(4);
			expect(card.querySelectorAll('[data-lane-identity="bot:nova"] img.gui-agent-avatar-photo').length).toBe(1);

			const laneRadios = (): HTMLButtonElement[] => [
				...card.querySelectorAll<HTMLButtonElement>('[data-sessions-lane-switcher] [role="radio"]'),
			];
			expect(laneRadios().map(btn => btn.textContent?.trim())).toEqual(["All", "Workbench", "Bot"]);

			// Switch to Workbench -> only 2 workbench sessions remain.
			await act(async () => {
				laneRadios()[1]?.click();
			});
			expect(card.querySelectorAll(".ss-item").length).toBe(2);
			expect(card.querySelectorAll('[data-lane-identity="bot:nova"]').length).toBe(0);

			// Switch to Bot -> Bot session + unstarted Bot orphan; 1-tap opens Nova.
			await act(async () => {
				laneRadios()[2]?.click();
			});
			expect(card.querySelectorAll(".ss-item").length).toBe(2);
			const novaBtn = card.querySelector<HTMLButtonElement>('[data-lane-identity="bot:nova"] .ss-item-main');
			expect(novaBtn === null).toBe(false);
			await act(async () => {
				novaBtn?.click();
			});
			expect(openedBots).toEqual(["nova"]);
		} finally {
			if (mountedRoot) await act(async () => mountedRoot?.unmount());
			mountedRoot = null;
			setCachedBotPhoto("nova", null);
		}
	});
});

describe("HarmonyOS nativeSessionPayload avatar enrichment", () => {
	it("includes optional avatar, color, and photoUrl on sessions and orphans while preserving legacy fields", () => {
		const raw = nativeSessionPayload(SAMPLE_SESSIONS, "wb-1", [SAMPLE_IDENTITIES[1]!], 2, SAMPLE_IDENTITIES, {
			nova: "data:image/png;base64,NOVA",
		});
		const parsed = JSON.parse(raw) as {
			current: string;
			canCreateGroup: boolean;
			sessions: Array<Record<string, unknown>>;
			orphans: Array<Record<string, unknown>>;
		};

		expect(parsed.current).toBe("wb-1");
		expect(parsed.canCreateGroup).toBe(true);

		const wbRow = parsed.sessions.find(row => row.id === "wb-1");
		expect(wbRow?.lane).toBe("project");
		expect(wbRow?.working).toBe(true);
		expect(wbRow?.avatar).toBeUndefined();

		const botRow = parsed.sessions.find(row => row.id === "bot-sess-1");
		expect(botRow?.lane).toBe("bot");
		expect(botRow?.ownerId).toBe("marvin");
		expect(botRow?.avatar).toBe("punk:marvin");
		expect(botRow?.color).toBe("#7c3aed");

		expect(parsed.orphans).toEqual([
			{
				id: "nova",
				name: "Nova",
				lane: "bot",
				avatar: "photo",
				color: "#14b8a6",
				photoUrl: "data:image/png;base64,NOVA",
			},
		]);
	});
});

describe("MobileOnboarding GPU-only ambient animation reduced-motion contract", () => {
	it("pauses every ambient infinite animation under both .gui-motion-off and prefers-reduced-motion", () => {
		const css = fs.readFileSync(path.resolve(import.meta.dir, "../src/styles/mobile-onboarding.css"), "utf8");
		for (const keyframe of ["mobo-aurora-breathe", "mobo-card-float", "mobo-sat-breathe", "mobo-grid-dot-pulse"]) {
			expect(css).toContain(`@keyframes ${keyframe}`);
		}
		const motionOffSection = css.slice(css.indexOf(".gui-motion-off .mobo-stage"));
		const reducedSection = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
		for (const selector of [".mobo-aurora::before", ".mobo-card", ".mobo-sat", ".mobo-grid-dots > i"]) {
			expect(motionOffSection).toContain(selector);
			expect(reducedSection).toContain(selector);
		}
	});
});
