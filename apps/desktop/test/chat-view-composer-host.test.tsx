import "./happy-dom-shim";
import { afterEach, describe, expect, it, vi } from "bun:test";
import { seedAgentRole } from "@musepi/client-core/src/lib/agent-role";
import { invalidateGitStatus } from "@musepi/client-core/src/lib/git-status-cache";
import { GuiSessionStore } from "@musepi/client-core/src/lib/session-store";
import { ChatView } from "@musepi/client-ui-conversation/src/client/ChatView";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { RpcClient } from "../src/lib/rpc";

const rpc = {
	request: async (method: string) => {
		if (method.startsWith("models.list")) return [];
		if (method === "git.branches") return { error: "not a repository" };
		return {};
	},
	addEventListener: () => () => {},
} as unknown as RpcClient;

function view(store: GuiSessionStore | null) {
	return (
		<ChatView
			store={store}
			rpc={rpc}
			onSend={() => {}}
			onStop={() => {}}
			onDecideApproval={() => {}}
			busy={false}
			project="C:/workspace"
			onProject={() => {}}
			onSubmitNewSession={() => {}}
			rightPanelOpen={false}
			terminalOpen={false}
			focusMode={false}
			onToggleFocus={() => {}}
			sessionInfoOpen
			onToggleSessionInfo={() => {}}
		/>
	);
}

afterEach(() => {
	vi.restoreAllMocks();
	invalidateGitStatus();
	localStorage.clear();
});

/**
 * The welcome and session scenes are two cards, but the composer is one host
 * node that lives under the scenes layer (Checkpoint: `apps/desktop/src/lib/`
 * has no second composer wrapper). These assertions are the contract the
 * pending Composer + variant merge must preserve: a scene flip may move the
 * node, never remount it.
 */
describe("ChatView composer host", () => {
	it("keeps the host and the composer wrap mounted across a scene flip", async () => {
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);

		await act(async () => root.render(view(null)));
		const composerHost = host.querySelector<HTMLElement>(".gui-composer-host");
		const wrapBefore = host.querySelector<HTMLElement>(".gui-composer-wrap");
		expect(composerHost === null).toBe(false);
		expect(wrapBefore === null).toBe(false);
		expect(host.querySelectorAll(".gui-composer-host")).toHaveLength(1);

		const store = new GuiSessionStore("session-1", { entries: [], cursor: 0 }, "C:/workspace");
		await act(async () => root.render(view(store)));

		const composerHostAfter = host.querySelector<HTMLElement>(".gui-composer-host");
		const wrapAfter = host.querySelector<HTMLElement>(".gui-composer-wrap");
		// Same DOM nodes, not replacements: the flight is a transform on the node
		// the browser already has, and a remount here would restart the editor.
		expect(composerHostAfter).toBe(composerHost);
		expect(wrapAfter).toBe(wrapBefore);
		expect(host.querySelectorAll(".gui-composer-host")).toHaveLength(1);
		expect(host.querySelectorAll(".gui-composer-wrap")).toHaveLength(1);
		expect(composerHostAfter?.getAttribute("data-mode")).toBe("session");
		expect(wrapAfter?.className).toContain("gui-composer-wrap--floating");
		// Synchronous scene mount: `.gui-scene-chat` must appear on the SAME commit
		// as `store` flipping null -> store (no 2-commit useEffect waterfall).
		expect(host.querySelector(".gui-scene-chat") !== null).toBe(true);

		await act(async () => root.unmount());
		host.remove();
		store.dispose();
	});

	it("does not trigger focus-mode height animation on Welcome -> Session flip", async () => {
		const animateCalls: Array<{ keyframes: Keyframe[]; el: Element }> = [];
		const origAnimate = Element.prototype.animate;
		Element.prototype.animate = function (
			this: Element,
			keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
		): Animation {
			animateCalls.push({ el: this, keyframes: Array.isArray(keyframes) ? keyframes : [] });
			return {
				playbackRate: 1,
				startTime: 0,
				currentTime: 0,
				finished: new Promise(() => {}),
				pause() {},
				play() {},
				cancel() {},
			} as unknown as Animation;
		};
		try {
			const host = document.createElement("div");
			document.body.appendChild(host);
			const root = createRoot(host);
			await act(async () => root.render(view(null)));
			animateCalls.length = 0;

			const store = new GuiSessionStore("session-no-height-morph", { entries: [], cursor: 0 }, "C:/workspace");
			await act(async () => root.render(view(store)));

			const hasHeightKeyframe = animateCalls.some(c => c.keyframes.some(frame => Object.hasOwn(frame, "height")));
			expect(hasHeightKeyframe).toBe(false);

			await act(async () => root.unmount());
			host.remove();
			store.dispose();
		} finally {
			Element.prototype.animate = origAnimate;
		}
	});

	/**
	 * Bot first-open lane guard: the role row (`session.list`) lands a tick
	 * after the switch, so without a seed the first frame renders the
	 * workbench lane (coder fallback) — bubble layout, Canvas switcher,
	 * session-info toggle and tool cards all take the wrong branch for one
	 * frame. `openBotChat`/`BotLaneLanding` seed the bot role by session id
	 * before the switch; these pin both sides of that contract. The rpc here
	 * never answers `session.list`, so whatever renders is the synchronous
	 * (seed-or-fallback) answer, exactly the frame in question.
	 */
	const pendingRowRpc = {
		request: (method: string) => {
			if (method === "session.list") return new Promise<never>(() => {});
			return Promise.resolve(method.startsWith("models.list") ? [] : {});
		},
		addEventListener: () => () => {},
	} as unknown as RpcClient;

	function botView(store: GuiSessionStore) {
		return (
			<ChatView
				store={store}
				rpc={pendingRowRpc}
				onSend={() => {}}
				onStop={() => {}}
				onDecideApproval={() => {}}
				busy={false}
				project="C:/workspace"
				onProject={() => {}}
				onSubmitNewSession={() => {}}
				rightPanelOpen={false}
				terminalOpen={false}
				focusMode={false}
				onToggleFocus={() => {}}
				sessionInfoOpen
				onToggleSessionInfo={() => {}}
			/>
		);
	}

	it("renders the bot lane on the first frame when the role is seeded", async () => {
		seedAgentRole("bot-session-seeded", { id: "bot", ownerId: "bot-1" });
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		const store = new GuiSessionStore("bot-session-seeded", { entries: [], cursor: 0 }, "C:/workspace");
		await act(async () => root.render(botView(store)));

		expect(host.querySelector("[data-agent-role]")?.getAttribute("data-agent-role")).toBe("bot");
		// Workbench-only chrome must not flash: Canvas switcher and the
		// session-info toggle have no seat in the bot lane.
		expect(host.querySelector(".gui-surface-mode") === null).toBe(true);
		expect(host.querySelector(".gui-chat-info-toggle") === null).toBe(true);

		await act(async () => root.unmount());
		host.remove();
		store.dispose();
	});

	it("falls back to the coder lane first frame when nothing was seeded", async () => {
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		const store = new GuiSessionStore("plain-session-unseeded", { entries: [], cursor: 0 }, "C:/workspace");
		await act(async () => root.render(botView(store)));

		// This is the documented residual for unseeded entries (deep links,
		// collab opens): the row corrects the lane when it lands, but the
		// first frame is the workbench. Seeded bot opens must not regress
		// into this state (previous test).
		expect(host.querySelector("[data-agent-role]")?.getAttribute("data-agent-role")).toBe("coder");
		expect(host.querySelector(".gui-surface-mode") !== null).toBe(true);

		await act(async () => root.unmount());
		host.remove();
		store.dispose();
	});

	it("keeps gui-composer-wrap--hero and rightPanelOpen in empty-home focus mode", async () => {
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);

		await act(async () =>
			root.render(
				<ChatView
					store={null}
					rpc={rpc}
					onSend={() => {}}
					onStop={() => {}}
					onDecideApproval={() => {}}
					busy={false}
					project="C:/workspace"
					onProject={() => {}}
					onSubmitNewSession={() => {}}
					rightPanelOpen
					terminalOpen={false}
					focusMode
					onToggleFocus={() => {}}
					sessionInfoOpen
					onToggleSessionInfo={() => {}}
				/>,
			),
		);

		const wrap = host.querySelector<HTMLElement>(".gui-composer-wrap");
		expect(wrap?.className).toContain("gui-composer-wrap--hero");
		expect(wrap?.className).not.toContain("gui-composer-wrap--bottom-anchor");
		expect(host.querySelector(".gui-welcome")?.getAttribute("data-focused")).toBe("1");
		const rail = host.querySelector<HTMLElement>(".gui-right-rail");
		expect(rail?.className).not.toContain("gui-right-rail--closed");
		const railCollapseBtn = host.querySelector<HTMLButtonElement>(".gui-right-rail-collapse");
		expect(railCollapseBtn?.getAttribute("data-collapsed")).toBe("false");

		const store = new GuiSessionStore("session-focus-1", { entries: [], cursor: 0 }, "C:/workspace");
		await act(async () =>
			root.render(
				<ChatView
					store={store}
					rpc={rpc}
					onSend={() => {}}
					onStop={() => {}}
					onDecideApproval={() => {}}
					busy={false}
					project="C:/workspace"
					onProject={() => {}}
					onSubmitNewSession={() => {}}
					rightPanelOpen
					terminalOpen={false}
					focusMode
					onToggleFocus={() => {}}
					sessionInfoOpen
					onToggleSessionInfo={() => {}}
				/>,
			),
		);

		const sessionWrap = host.querySelector<HTMLElement>(".gui-composer-wrap");
		expect(sessionWrap?.className).toContain("gui-composer-wrap--bottom-anchor");
		expect(host.querySelector(".gui-composer--focused") !== null).toBe(true);
		const sessionRail = host.querySelector<HTMLElement>(".gui-right-rail");
		expect(sessionRail?.className).not.toContain("gui-right-rail--closed");
		const railCollapseBtnSession = host.querySelector<HTMLButtonElement>(".gui-right-rail-collapse");
		expect(railCollapseBtnSession?.getAttribute("data-collapsed")).toBe("false");

		await act(async () => root.unmount());
		host.remove();
		store.dispose();
	});
});
