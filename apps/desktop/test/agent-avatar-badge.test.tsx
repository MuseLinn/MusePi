import "./happy-dom-shim"; // MUST be first: component module graphs touch DOM globals at evaluation time.
import { afterEach, describe, expect, it } from "bun:test";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";

/**
 * The pinned default expression and the crown badge on AgentAvatar.
 *
 * Composition order (OpenMausBot `stateForBot` parity): a valid pin wins
 * over the live `state` prop and over `signals`; an invalid pin is
 * automatic. The crown disc renders only when a host asks for it.
 */

const roots = new Set<Root>();

afterEach(async () => {
	for (const root of roots) await act(async () => root.unmount());
	roots.clear();
	document.body.innerHTML = "";
});

async function mount(element: ReactElement): Promise<HTMLElement> {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	roots.add(root);
	await act(async () => root.render(element));
	return container;
}

describe("AgentAvatar pinned mood", () => {
	it("a valid pin wins over the state prop", async () => {
		const container = await mount(
			<AgentAvatar state="working" pinnedMood="waiting" preset="hex" size={32} seed="s" />,
		);
		expect(container.querySelector(".gui-agent-avatar")?.getAttribute("data-agent-mood")).toBe("waiting");
	});

	it("a valid pin wins over live signals", async () => {
		const container = await mount(
			<AgentAvatar
				state="searching"
				signals={{ phase: "tool", activity: "searching" }}
				pinnedMood="composing"
				preset="aora"
				size={32}
				seed="s"
			/>,
		);
		expect(container.querySelector(".gui-agent-avatar")?.getAttribute("data-agent-mood")).toBe("composing");
		expect(container.querySelector("[data-aora-state]")?.getAttribute("data-aora-state")).toBe("composing");
	});

	it("an unknown pin is automatic (the state prop stands)", async () => {
		const container = await mount(
			<AgentAvatar state="working" pinnedMood="ecstatic" preset="hex" size={32} seed="s" />,
		);
		expect(container.querySelector(".gui-agent-avatar")?.getAttribute("data-agent-mood")).toBe("working");
	});

	it("no pin keeps today's derivation untouched", async () => {
		const container = await mount(<AgentAvatar state="solving" preset="hex" size={32} seed="s" />);
		expect(container.querySelector(".gui-agent-avatar")?.getAttribute("data-agent-mood")).toBe("solving");
	});
});

describe("AgentAvatar crown badge", () => {
	it("renders the crown disc only when asked", async () => {
		const crowned = await mount(<AgentAvatar state="listening" badge="crown" preset="hex" size={32} seed="s" />);
		expect(crowned.querySelector(".gui-agent-avatar-badge") === null).toBe(false);
		const plain = await mount(<AgentAvatar state="listening" preset="hex" size={32} seed="s" />);
		expect(plain.querySelector(".gui-agent-avatar-badge")).toBeNull();
	});

	it("the disc is a fixed 17px straddle at every face size (never scaled with the face)", async () => {
		for (const size of [20, 32, 72]) {
			const mounted = await mount(<AgentAvatar state="listening" badge="crown" preset="hex" size={size} seed="s" />);
			const badge = mounted.querySelector<HTMLElement>(".gui-agent-avatar-badge");
			expect(badge?.style.width).toBe("17px");
			expect(badge?.style.height).toBe("17px");
			// Straddling offsets: the disc overhangs the top/left edges.
			expect(badge?.style.top).toBe("-5px");
			expect(badge?.style.left).toBe("-5px");
			expect(badge?.querySelector("svg")?.getAttribute("width")).toBe("11");
		}
	});
});
