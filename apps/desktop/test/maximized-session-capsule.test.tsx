import "./happy-dom-shim";
import { afterEach, describe, expect, it, mock } from "bun:test";
import { MaximizedSessionCapsule } from "@musepi/client-ui-conversation/src/client/MaximizedSessionCapsule";
import type { SessionEntry } from "@musepi/pi-wire";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const roots: Root[] = [];

function mount(
	node: ReturnType<typeof createElement>,
	panelAttrs?: Record<string, string>,
	configurePanel?: (panel: HTMLDivElement) => void,
): HTMLDivElement {
	const host = document.createElement("div");
	document.body.appendChild(host);
	// The capsule anchors to the maximized panel's box and renders nothing
	// until it can measure one — stand in for that panel with a fixed rect.
	const panel = document.createElement("div");
	panel.className = "gui-pane-right--maximized";
	if (panelAttrs) {
		for (const [k, v] of Object.entries(panelAttrs)) panel.setAttribute(k, v);
	}
	panel.getBoundingClientRect = () =>
		({
			x: 100,
			y: 0,
			width: 800,
			height: 600,
			left: 100,
			top: 0,
			right: 900,
			bottom: 600,
			toJSON: () => ({}),
		}) as DOMRect;
	configurePanel?.(panel);
	document.body.appendChild(panel);
	const root = createRoot(host);
	roots.push(root);
	act(() => {
		root.render(node);
	});
	return panel;
}

afterEach(() => {
	while (roots.length > 0) {
		const root = roots.pop();
		act(() => {
			root?.unmount();
		});
	}
	document.body.innerHTML = "";
});
function makeEntries(): SessionEntry[] {
	return [
		{
			type: "message",
			id: "u1",
			message: { role: "user", content: "帮我检查右侧最大化时的悬浮胶囊" },
		} as unknown as SessionEntry,
		{
			type: "message",
			id: "a1",
			message: { role: "assistant", content: [{ type: "text", text: "已经整理好当前状态并支持展开查看。" }] },
		} as unknown as SessionEntry,
	];
}

describe("MaximizedSessionCapsule", () => {
	it("shows status summary in collapsed mode, restores on restore-button click without expanding, and expands on status-strip click", async () => {
		const onRestore = mock(() => {});
		mount(
			createElement(MaximizedSessionCapsule, {
				displayName: "MusePi",
				statusLabel: "正在读取 ChatView.tsx",
				statusKind: "working",
				working: true,
				pendingApprovals: 0,
				entries: makeEntries(),
				onSend: () => {},
				onStop: () => {},
				onRestore,
			}),
		);

		const statusStrip = document.body.querySelector<HTMLElement>(".gui-max-capsule__status");
		expect(statusStrip !== null).toBe(true);
		expect(statusStrip?.textContent).toContain("正在读取 ChatView.tsx");
		expect(document.body.querySelector(".gui-max-capsule__drawer") === null).toBe(true);

		// Clicking restore button restores split view without expanding the drawer
		const restoreBtn = statusStrip?.querySelector<HTMLButtonElement>('button[aria-label="还原分栏"]');
		expect(restoreBtn !== null).toBe(true);
		act(() => {
			restoreBtn?.click();
		});
		expect(onRestore).toHaveBeenCalledTimes(1);
		expect(document.body.querySelector(".gui-max-capsule__drawer") === null).toBe(true);

		// Clicking the status strip expands the in-place session drawer
		act(() => {
			statusStrip?.click();
		});
		const drawer = document.body.querySelector<HTMLElement>(".gui-max-capsule__drawer");
		expect(drawer !== null).toBe(true);
		expect(drawer?.textContent).toContain("帮我检查右侧最大化时的悬浮胶囊");
		expect(drawer?.textContent).toContain("已经整理好当前状态并支持展开查看。");

		// Pressing Escape collapses back to compact capsule; the drawer DOM is
		// retained briefly so the collapse morph can finish.
		act(() => {
			window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
		});
		expect(document.body.querySelector(".gui-max-capsule__morph--expanded") === null).toBe(true);
		await act(async () => {
			await Bun.sleep(320);
		});
		expect(document.body.querySelector(".gui-max-capsule__drawer") === null).toBe(true);
	});

	it("shows approval banner when pendingApprovals > 0 and triggers onSend / onStop from inline composer", () => {
		const onSend = mock(() => {});
		const onStop = mock(() => {});
		const onRestore = mock(() => {});
		mount(
			createElement(MaximizedSessionCapsule, {
				displayName: "MusePi",
				statusLabel: "等待批准",
				statusKind: "waiting",
				working: true,
				pendingApprovals: 2,
				entries: makeEntries(),
				onSend,
				onStop,
				onRestore,
			}),
		);

		const statusStrip = document.body.querySelector<HTMLElement>(".gui-max-capsule__status");
		expect(statusStrip?.textContent).toContain("等待批准 (2)");

		act(() => {
			statusStrip?.click();
		});
		const approvalBtn = document.body.querySelector<HTMLButtonElement>(".gui-max-capsule__approval-btn");
		expect(approvalBtn !== null).toBe(true);
		act(() => {
			approvalBtn?.click();
		});
		expect(onRestore).toHaveBeenCalledTimes(1);

		// Stop button works while working
		const stopBtn = document.body.querySelector<HTMLButtonElement>('button[aria-label="停止生成"]');
		expect(stopBtn !== null).toBe(true);
		act(() => {
			stopBtn?.click();
		});
		expect(onStop).toHaveBeenCalledTimes(1);

		// Typing and pressing Enter sends a message
		const input = document.body.querySelector<HTMLInputElement>(".gui-max-capsule__input");
		expect(input !== null).toBe(true);
		act(() => {
			input!.focus();
			const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input!), "value")?.set;
			setter?.call(input, "继续执行下一步");
			input!.dispatchEvent(new Event("input", { bubbles: true }));
			input!.dispatchEvent(new Event("change", { bubbles: true }));
		});
		const sendBtn = document.body.querySelector<HTMLButtonElement>('button[aria-label="发送消息"]');
		expect(sendBtn !== null).toBe(true);
		act(() => {
			input!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
		});
		expect(onSend).toHaveBeenCalledWith("继续执行下一步");
	});

	it("suppresses capsule when side-question surface is active in single or split column and recovers on tab switch", async () => {
		const panel = mount(
			createElement(MaximizedSessionCapsule, {
				displayName: "MusePi",
				statusLabel: "空闲",
				statusKind: "idle",
				working: false,
				pendingApprovals: 0,
				entries: makeEntries(),
				onSend: () => {},
				onStop: () => {},
				onRestore: () => {},
			}),
			{ "data-active-panel-surfaces": "ext:panel.tab.side-question" },
		);

		// Hidden from frame 1 — zero flash over the side-question composer
		expect(document.body.querySelector(".gui-max-capsule-host") === null).toBe(true);

		// Switching to a non-side-question tab restores the capsule
		await act(async () => {
			panel.setAttribute("data-active-panel-surfaces", "files");
			await Bun.sleep(40);
		});
		const shownHost = document.body.querySelector<HTMLElement>(".gui-max-capsule-host");
		expect(shownHost !== null).toBe(true);
		expect(shownHost?.getAttribute("data-state")).not.toBe("closing");

		// Verify clearance is written from the capsule's own offsetHeight and cleared on split-column suppression
		Object.defineProperty(shownHost!, "offsetHeight", { value: 78, configurable: true });
		await act(async () => {
			window.dispatchEvent(new Event("resize"));
			await Bun.sleep(40);
		});
		expect(panel.style.getPropertyValue("--gui-max-capsule-clearance")).toBe("92px");

		await act(async () => {
			panel.setAttribute("data-active-panel-surfaces", "files ext:panel.tab.side-question");
			await Bun.sleep(40);
		});
		const closingHost = document.body.querySelector<HTMLElement>(".gui-max-capsule-host");
		expect(closingHost?.getAttribute("data-state")).toBe("closing");
		expect(panel.style.getPropertyValue("--gui-max-capsule-clearance")).toBe("");

		await act(async () => {
			await Bun.sleep(300);
		});
		expect(document.body.querySelector(".gui-max-capsule-host") === null).toBe(true);
	});

	it("falls back to suppressing when data-active-panel-surfaces is absent and [data-btw-panel] is mounted", () => {
		mount(
			createElement(MaximizedSessionCapsule, {
				displayName: "MusePi",
				statusLabel: "空闲",
				statusKind: "idle",
				working: false,
				pendingApprovals: 0,
				entries: makeEntries(),
				onSend: () => {},
				onStop: () => {},
				onRestore: () => {},
			}),
			undefined,
			panel => {
				const btw = document.createElement("div");
				btw.setAttribute("data-btw-panel", "");
				panel.appendChild(btw);
			},
		);

		expect(document.body.querySelector(".gui-max-capsule-host") === null).toBe(true);
	});

	it("uses --pane-max-* target rect while morphing and ignores bubbling child transitionend events", async () => {
		let rectReads = 0;
		const panel = mount(
			createElement(MaximizedSessionCapsule, {
				displayName: "MusePi",
				statusLabel: "空闲",
				statusKind: "idle",
				working: false,
				pendingApprovals: 0,
				entries: makeEntries(),
				onSend: () => {},
				onStop: () => {},
				onRestore: () => {},
			}),
			{ "data-active-panel-surfaces": "files" },
			el => {
				el.classList.add("gui-pane-right--morphing");
				el.style.setProperty("--pane-max-left", "240px");
				el.style.setProperty("--pane-max-top", "48px");
				el.style.setProperty("--pane-max-width", "960px");
				el.style.setProperty("--pane-max-height", "720px");
				el.getBoundingClientRect = () => {
					rectReads += 1;
					return {
						x: 100,
						y: 0,
						width: 400,
						height: 600,
						left: 100,
						top: 0,
						right: 500,
						bottom: 600,
						toJSON: () => ({}),
					} as DOMRect;
				};
			},
		);

		const host = document.body.querySelector<HTMLElement>(".gui-max-capsule-host");
		expect(host?.style.left).toBe("240px");
		expect(host?.style.width).toBe("960px");
		expect(rectReads).toBe(0);

		const child = document.createElement("button");
		panel.appendChild(child);
		await act(async () => {
			const evt = new Event("transitionend", { bubbles: true });
			Object.defineProperty(evt, "propertyName", { value: "opacity" });
			child.dispatchEvent(evt);
			await Bun.sleep(40);
		});
		expect(rectReads).toBe(0);
	});

	it("fires onExited promptly when closing while already suppressed", () => {
		const onExited = mock(() => {});
		const host = document.createElement("div");
		document.body.appendChild(host);
		const panel = document.createElement("div");
		panel.className = "gui-pane-right--maximized";
		panel.setAttribute("data-active-panel-surfaces", "ext:panel.tab.side-question");
		document.body.appendChild(panel);
		const root = createRoot(host);
		roots.push(root);
		const baseProps = {
			displayName: "MusePi",
			statusLabel: "空闲",
			statusKind: "idle" as const,
			working: false,
			pendingApprovals: 0,
			entries: makeEntries(),
			onExited,
			onSend: () => {},
			onStop: () => {},
			onRestore: () => {},
		};
		act(() => {
			root.render(createElement(MaximizedSessionCapsule, { ...baseProps, open: true }));
		});
		expect(document.body.querySelector(".gui-max-capsule-host") === null).toBe(true);
		act(() => {
			root.render(createElement(MaximizedSessionCapsule, { ...baseProps, open: false }));
		});
		expect(onExited).toHaveBeenCalledTimes(1);
	});
});
