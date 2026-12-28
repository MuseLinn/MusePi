import "./happy-dom-shim";
import { afterEach, describe, expect, it, vi } from "bun:test";
import { GuiSessionStore } from "@musepi/client-core/src/lib/session-store";
import {
	SharedComposerEditorHost,
	SharedComposerEditorSlot,
} from "@musepi/client-ui-composer/src/composer/shared-editor-host";
import { ChatView } from "@musepi/client-ui-conversation/src/client/ChatView";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { Composer } from "../src/components/Composer";
import type { RpcClient } from "../src/lib/rpc";

const rpc = {
	request: async (method: string) => {
		if (method.startsWith("models.list")) return [];
		if (method === "git.branches") return { error: "not a repository" };
		return {};
	},
	addEventListener: () => () => {},
} as unknown as RpcClient;

function renderChat(store: GuiSessionStore | null) {
	return (
		<ChatView
			store={store}
			rpc={rpc}
			renderComposer={props => <Composer {...props} />}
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
	localStorage.clear();
});

describe("SharedComposerEditorHost", () => {
	it("preserves the exact .gui-ta-stack and CodeMirror .cm-editor DOM node across welcome -> session flip", async () => {
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);

		await act(async () => root.render(renderChat(null)));
		const stackBefore = host.querySelector<HTMLElement>(".gui-ta-stack");
		const editorBefore = host.querySelector<HTMLElement>(".musepi-composer-editor");
		const cmBefore = host.querySelector<HTMLElement>(".cm-editor");
		expect(stackBefore !== null).toBe(true);
		expect(editorBefore !== null).toBe(true);
		expect(cmBefore !== null).toBe(true);
		expect(editorBefore?.className).toContain("gui-composer-editor--welcome");
		expect(host.querySelectorAll(".gui-ta-stack")).toHaveLength(1);
		expect(host.querySelectorAll(".cm-editor")).toHaveLength(1);

		const store = new GuiSessionStore("shared-editor-s1", { entries: [], cursor: 0 }, "C:/workspace");
		await act(async () => root.render(renderChat(store)));

		const stackAfter = host.querySelector<HTMLElement>(".gui-ta-stack");
		const editorAfter = host.querySelector<HTMLElement>(".musepi-composer-editor");
		const cmAfter = host.querySelector<HTMLElement>(".cm-editor");
		expect(stackAfter).toBe(stackBefore);
		expect(editorAfter).toBe(editorBefore);
		expect(cmAfter).toBe(cmBefore);
		expect(editorAfter?.className).toContain("gui-composer-editor--session");
		expect(editorAfter?.hasAttribute("data-composer-input")).toBe(true);
		expect(host.querySelectorAll(".gui-ta-stack")).toHaveLength(1);
		expect(host.querySelectorAll(".cm-editor")).toHaveLength(1);
		// Must stay a direct child of the session composer frame so pill/grid CSS matches.
		expect(stackAfter?.parentElement?.classList.contains("gui-composer-frame")).toBe(true);

		// Unmount cleanly with zero NotFoundError from moved portal node.
		await act(async () => root.unmount());
		host.remove();
		store.dispose();
	});

	it("defers docked SessionInfoCard mount across welcome -> session flip until next frame", async () => {
		vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 0, 1200, 600));
		const origRaf = globalThis.requestAnimationFrame;
		const origCancel = globalThis.cancelAnimationFrame;
		const rafQueue = new Map<number, FrameRequestCallback>();
		let seq = 0;
		globalThis.requestAnimationFrame = cb => {
			const id = ++seq;
			rafQueue.set(id, cb);
			return id;
		};
		globalThis.cancelAnimationFrame = id => {
			rafQueue.delete(id);
		};

		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		const store = new GuiSessionStore("defer-info-s1", { entries: [], cursor: 0 }, "C:/workspace");
		try {
			await act(async () => root.render(renderChat(null)));
			expect(host.querySelector(".gui-session-info--dock") === null).toBe(true);

			await act(async () => root.render(renderChat(store)));
			// Frame 0: seat exists to preserve flex layout, heavy card body waits 1 frame.
			expect(host.querySelector(".gui-session-info-seat") !== null).toBe(true);
			expect(host.querySelector(".gui-session-info--dock") === null).toBe(true);

			// Flush rAF: docked card mounts cleanly on Frame 1.
			await act(async () => {
				for (const [, cb] of [...rafQueue]) {
					rafQueue.clear();
					cb(16);
				}
			});
			expect(host.querySelector(".gui-session-info--dock") !== null).toBe(true);
		} finally {
			globalThis.requestAnimationFrame = origRaf;
			globalThis.cancelAnimationFrame = origCancel;
			await act(async () => root.unmount());
			host.remove();
			store.dispose();
		}
	});

	it("hides the native model capsule and shows runtime-managed model notice when pendingEngine is ACP", async () => {
		const { HeroComposer } = await import("@musepi/client-ui-composer/src/composer/HeroComposer");
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		try {
			await act(async () =>
				root.render(
					<HeroComposer
						rpc={rpc}
						onSubmit={() => {}}
						project="C:/workspace"
						presetModelId="deepseek/deepseek-v4.1-flash"
						externalEngine="local:opencode"
					/>,
				),
			);
			const badge = host.querySelector<HTMLElement>("[data-hero-external-engine-model]");
			expect(badge?.getAttribute("data-hero-external-engine-model")).toBe("local:opencode");
			expect(host.textContent).not.toContain("DeepSeek V4.1 Flash");
		} finally {
			await act(async () => root.unmount());
			host.remove();
		}
	});

	it("uses atomic moveBefore when supported and forwards handles to the active skin only", async () => {
		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);

		const moveCalls: Node[] = [];
		const origMoveBefore = (HTMLElement.prototype as HTMLElement & { moveBefore?: unknown }).moveBefore;
		(HTMLElement.prototype as HTMLElement & { moveBefore?: (child: Node, ref: Node | null) => void }).moveBefore =
			function (this: HTMLElement, child: Node, ref: Node | null) {
				moveCalls.push(child);
				this.insertBefore(child, ref);
			};

		const heroRefs: Array<unknown> = [];
		const sessionRefs: Array<unknown> = [];
		const noop = () => {};

		function Harness({ hero }: { hero: boolean }) {
			return (
				<SharedComposerEditorHost>
					{hero ? (
						<div key="hero" className="slot-hero">
							<SharedComposerEditorSlot
								variant="welcome"
								editorRef={h => heroRefs.push(h)}
								value="草稿"
								className="gui-composer-editor--welcome"
								placeholder="welcome"
								spellCheck={false}
								onChange={noop}
								onKeyDown={noop}
								onPaste={noop}
								onDragOver={noop}
								onDrop={noop}
								marks={[]}
								resolveMention={() => null}
								onMentionClick={noop}
							/>
						</div>
					) : (
						<div key="session" className="slot-session">
							<SharedComposerEditorSlot
								variant="session"
								editorRef={h => sessionRefs.push(h)}
								value="草稿"
								className="gui-composer-editor--session"
								placeholder="session"
								spellCheck={false}
								onChange={noop}
								onKeyDown={noop}
								onPaste={noop}
								onDragOver={noop}
								onDrop={noop}
								marks={[]}
								resolveMention={() => null}
								onMentionClick={noop}
							/>
						</div>
					)}
				</SharedComposerEditorHost>
			);
		}

		try {
			await act(async () => root.render(<Harness hero />));
			const stackBefore = container.querySelector<HTMLElement>(".gui-ta-stack");
			const cmBefore = container.querySelector<HTMLElement>(".cm-editor");
			expect(stackBefore?.parentElement?.className).toBe("slot-hero");
			expect(heroRefs.some(Boolean)).toBe(true);
			// Initial attach is detached, so moveBefore must NOT be called before connected.
			expect(moveCalls).toHaveLength(0);

			await act(async () => root.render(<Harness hero={false} />));
			const stackAfter = container.querySelector<HTMLElement>(".gui-ta-stack");
			const cmAfter = container.querySelector<HTMLElement>(".cm-editor");
			expect(stackAfter).toBe(stackBefore);
			expect(cmAfter).toBe(cmBefore);
			expect(stackAfter?.parentElement?.className).toBe("slot-session");
			// 1 rescue move to the connected parking slot + 1 move into slot-session.
			expect(moveCalls).toHaveLength(2);
			expect(moveCalls[0]).toBe(stackBefore);
			expect(moveCalls[1]).toBe(stackBefore);
			expect(sessionRefs.at(-1)).toBeTruthy();
			expect(heroRefs.at(-1)).toBeNull();
		} finally {
			if (origMoveBefore === undefined) {
				delete (HTMLElement.prototype as HTMLElement & { moveBefore?: unknown }).moveBefore;
			} else {
				(HTMLElement.prototype as HTMLElement & { moveBefore?: unknown }).moveBefore = origMoveBefore;
			}
			await act(async () => root.unmount());
			container.remove();
		}
	});
});
