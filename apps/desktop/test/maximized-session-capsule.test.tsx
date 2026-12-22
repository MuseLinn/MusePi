import "./happy-dom-shim";
import { afterEach, describe, expect, it, mock } from "bun:test";
import { MaximizedSessionCapsule } from "@musepi/client-ui-conversation/src/client/MaximizedSessionCapsule";
import type { SessionEntry } from "@musepi/pi-wire";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const roots: Root[] = [];

function mount(node: ReturnType<typeof createElement>): void {
	const host = document.createElement("div");
	document.body.appendChild(host);
	// The capsule anchors to the maximized panel's box and renders nothing
	// until it can measure one — stand in for that panel with a fixed rect.
	const panel = document.createElement("div");
	panel.className = "gui-pane-right--maximized";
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
	document.body.appendChild(panel);
	const root = createRoot(host);
	roots.push(root);
	act(() => {
		root.render(node);
	});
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
		expect(statusStrip).not.toBeNull();
		expect(statusStrip?.textContent).toContain("正在读取 ChatView.tsx");
		expect(document.body.querySelector(".gui-max-capsule__drawer")).toBeNull();

		// Clicking restore button restores split view without expanding the drawer
		const restoreBtn = statusStrip?.querySelector<HTMLButtonElement>('button[aria-label="还原分栏"]');
		expect(restoreBtn).not.toBeNull();
		act(() => {
			restoreBtn?.click();
		});
		expect(onRestore).toHaveBeenCalledTimes(1);
		expect(document.body.querySelector(".gui-max-capsule__drawer")).toBeNull();

		// Clicking the status strip expands the in-place session drawer
		act(() => {
			statusStrip?.click();
		});
		const drawer = document.body.querySelector<HTMLElement>(".gui-max-capsule__drawer");
		expect(drawer).not.toBeNull();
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
		expect(document.body.querySelector(".gui-max-capsule__drawer")).toBeNull();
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
		expect(approvalBtn).not.toBeNull();
		act(() => {
			approvalBtn?.click();
		});
		expect(onRestore).toHaveBeenCalledTimes(1);

		// Stop button works while working
		const stopBtn = document.body.querySelector<HTMLButtonElement>('button[aria-label="停止生成"]');
		expect(stopBtn).not.toBeNull();
		act(() => {
			stopBtn?.click();
		});
		expect(onStop).toHaveBeenCalledTimes(1);

		// Typing and pressing Enter sends a message
		const input = document.body.querySelector<HTMLInputElement>(".gui-max-capsule__input");
		expect(input).not.toBeNull();
		act(() => {
			input!.focus();
			const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input!), "value")?.set;
			setter?.call(input, "继续执行下一步");
			input!.dispatchEvent(new Event("input", { bubbles: true }));
			input!.dispatchEvent(new Event("change", { bubbles: true }));
		});
		const sendBtn = document.body.querySelector<HTMLButtonElement>('button[aria-label="发送消息"]');
		expect(sendBtn).not.toBeNull();
		act(() => {
			input!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
		});
		expect(onSend).toHaveBeenCalledWith("继续执行下一步");
	});
});
