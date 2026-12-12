/**
 * The designed avatar set follows live status.
 *
 * Linn cannot check this on his own machine (it is on an older build), so the
 * contract is pinned here instead: every preset that renders from `AgentSignals`
 * must reach a state the seven-state orb cannot name. The sphere (r22 body),
 * Aora and the orb are the three that read the contract; the ball must change
 * between a search and a write, not merely "working".
 */
import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { AVATAR_PRESETS } from "@musepi/client-ui-composer/src/composer/avatar-presets";
import { orbStateFromSignals } from "@musepi/client-core/src/lib/agent-signals";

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

function preset(id: string) {
	const found = AVATAR_PRESETS.find(candidate => candidate.id === id);
	if (!found) throw new Error(`no preset ${id}`);
	return found;
}

describe("designed avatar presets read AgentSignals", () => {
	it("the r22 companion has a signals path, not just an orb fallback", () => {
		// Without this the designed set only ever saw listening/working/
		// composing/waiting — the faces it was drawn for were unreachable.
		expect(typeof preset("pet").renderSignals).toBe("function");
		expect(typeof preset("aora").renderSignals).toBe("function");
	});

	it("a search and a write draw different faces", async () => {
		const html = (activity: "searching" | "writing") => {
			const rendered = preset("pet").renderSignals!({ phase: "tool", working: true, activity }, 32, "seed");
			return rendered;
		};
		const searching = await mount(<div>{html("searching")}</div>);
		const searchMarkup = searching.innerHTML;
		const writing = await mount(<div>{html("writing")}</div>);
		const writeMarkup = writing.innerHTML;
		expect(searchMarkup).not.toBe(writeMarkup);
		// Both draw, and neither collapses to an empty slot.
		expect(searchMarkup).toContain("gui-pet");
		expect(writeMarkup).toContain("gui-pet");
	});

	it("Aora reaches tool-specific states from the same signals", () => {
		const aora = preset("aora");
		const reading = aora.renderSignals!(
			{ phase: "tool", working: true, activity: "reading" },
			32,
			"seed",
		) as ReactElement;
		const aoraState = (reading.props as { signals?: { activity?: string } }).signals?.activity;
		expect(aoraState).toBe("reading");
	});

	it("the orb projection the presets share names the tool, not just work", () => {
		expect(orbStateFromSignals({ phase: "tool", working: true, activity: "reading" })).toBe("searching");
		expect(orbStateFromSignals({ phase: "tool", working: true, activity: "writing" })).toBe("composing");
	});
});
