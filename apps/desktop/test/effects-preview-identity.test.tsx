import "./happy-dom-shim";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { setLocale } from "@musepi/client-core";
import { MockConversationPreview } from "@musepi/client-ui-conversation/src/client/MockConversationPreview";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

/**
 * Settings → 效果预览 must preview what the avatar toggle really does.
 *
 * The real chat has ONE identity island over the transcript and no per-row
 * avatars, so the mock previews exactly that: the island's orb follows
 * 显示头像 while the status text stays, and every row keeps an empty gutter.
 * A preview that still painted row avatars contradicted both the chat and the
 * setting's own description.
 */

const roots = new Set<Root>();

beforeEach(() => {
	setLocale("zh-CN");
});

afterEach(async () => {
	for (const root of roots) await act(async () => root.unmount());
	roots.clear();
	document.body.innerHTML = "";
	setLocale("en-US");
});

async function mount(showAvatars: boolean): Promise<{ host: HTMLElement; unmount: () => Promise<void> }> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	roots.add(root);
	await act(async () => {
		root.render(<MockConversationPreview showAvatars={showAvatars} />);
	});
	return {
		host,
		unmount: async () => {
			roots.delete(root);
			await act(async () => root.unmount());
			host.remove();
		},
	};
}

describe("effects preview identity", () => {
	it("renders one centered island over the mock conversation", async () => {
		const { host, unmount } = await mount(false);
		const identity = host.querySelector(".gui-effect-preview-identity");
		expect(identity !== null).toBe(true);
		expect(identity?.querySelectorAll(".gui-agent-island").length).toBe(1);
		expect(identity?.querySelector(".gui-agent-island-name")?.textContent).toBe("助手");
		expect(identity?.querySelector(".gui-agent-island-status")?.textContent).toBe("空闲");
		await unmount();
	});

	it("carries the same role reading as the real island", async () => {
		const { host, unmount } = await mount(true);
		const island = host.querySelector(".gui-agent-island");
		// Workbench lane: the name is the assistant, the tag names the lane.
		expect(island?.getAttribute("data-agent-role")).toBe("coder");
		expect(island?.querySelector(".gui-agent-role-tag")?.textContent).toBe("编码");
		// The role tag sits beside the name on the first line, and the state on
		// the second — the same hierarchy as the chat island.
		const line = island?.querySelector(".gui-agent-island-line");
		const lineOrder = Array.from(line?.children ?? []).map(child => child.className);
		expect(lineOrder.indexOf("gui-agent-role-tag")).toBe(lineOrder.indexOf("gui-agent-island-name") + 1);
		expect(island?.querySelector(".gui-agent-island-meta .gui-agent-island-status") !== null).toBe(true);
		await unmount();
	});

	it("draws the island orb at the real island's 28px", async () => {
		const { host, unmount } = await mount(true);
		const orb = host.querySelector<HTMLCanvasElement>(".gui-agent-island .gui-agent-avatar canvas");
		expect(orb?.style.width).toBe("28px");
		expect(orb?.style.height).toBe("28px");
		await unmount();
	});

	it("drops the island orb when the toggle is off, keeping the role and status", async () => {
		const { host, unmount } = await mount(false);
		expect(host.querySelector(".gui-agent-island .gui-agent-avatar") === null).toBe(true);
		expect(host.querySelector(".gui-agent-island-status")?.textContent).toBe("空闲");
		expect(host.querySelector(".gui-agent-island .gui-agent-role-tag")?.textContent).toBe("编码");
		await unmount();
	});

	it("draws the island orb when the toggle is on", async () => {
		const { host, unmount } = await mount(true);
		expect(host.querySelector(".gui-agent-island .gui-agent-avatar") !== null).toBe(true);
		await unmount();
	});

	it("never paints per-row avatars, in either toggle state", async () => {
		for (const on of [false, true]) {
			const { host, unmount } = await mount(on);
			expect(host.querySelectorAll(".tr-row .gui-user-avatar").length).toBe(0);
			expect(host.querySelectorAll(".tr-row .gui-agent-avatar").length).toBe(0);
			for (const gutter of host.querySelectorAll(".tr-row .tr-gutter")) {
				expect(gutter.childElementCount).toBe(0);
			}
			// The island is chrome above the rows, not a transcript row.
			expect(host.querySelector(".tr-row .gui-agent-island") === null).toBe(true);
			await unmount();
		}
	});
});
