import "./happy-dom-shim"; // MUST be first: component module graphs touch DOM globals at evaluation time.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { getLocaleSnapshot, setLocale, type TranslationKey, t } from "@musepi/client-core";
import { SURFACE_HIDDEN_KEY, surfaceById } from "@musepi/client-core/src/lib/surfaces/registry";
import { RightRail } from "@musepi/client-ui-layout/src/client/RightRail";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

/**
 * The rail is a shell-level destination and stays on screen before a session
 * exists (welcome scene). What it must NOT offer there are the surfaces whose
 * every readout is session-scoped: those would open onto a placeholder page.
 */

const originalLocale = getLocaleSnapshot();
const mounted: Array<{ host: HTMLDivElement; root: Root }> = [];

beforeEach(() => {
	localStorage.removeItem(SURFACE_HIDDEN_KEY);
	setLocale("en-US");
});

afterEach(() => {
	while (mounted.length > 0) {
		const entry = mounted.pop();
		if (!entry) continue;
		act(() => entry.root.unmount());
		entry.host.remove();
	}
	document.body.innerHTML = "";
	localStorage.clear();
	setLocale(originalLocale);
});

function renderRail(sessionId: string | null, lane?: "workbench" | "bot"): HTMLElement {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	mounted.push({ host, root });
	act(() => {
		root.render(
			createElement(RightRail, {
				rpc: null,
				sessionId,
				cwd: "C:\\proj",
				rightPanelOpen: false,
				terminalOpen: false,
				onSelect: () => {},
				...(lane ? { lane } : {}),
				// git/notes/trajectory surfaces are plugin tabs now: the rail
				// only offers them while their contribution is available.
				extTabs: [
					{ slot: "panel.tab.files", extensionId: "fixture", code: "" },
					{ slot: "panel.tab.git", extensionId: "fixture", code: "" },
					{ slot: "panel.tab.notes", extensionId: "fixture", code: "" },
					{ slot: "panel.tab.trajectory", extensionId: "fixture", code: "" },
					{ slot: "panel.tab.review", extensionId: "fixture", code: "" },
					{ slot: "panel.tab.jobs", extensionId: "fixture", code: "" },
					{ slot: "panel.tab.artifacts", extensionId: "fixture", code: "" },
				],
			}),
		);
	});
	return host;
}

function railLabels(host: HTMLElement): Set<string> {
	const labels = new Set<string>();
	for (const button of host.querySelectorAll<HTMLButtonElement>(".gui-right-rail-group .gui-right-rail-btn")) {
		const label = button.getAttribute("aria-label");
		if (label) labels.add(label);
	}
	return labels;
}

function surfaceLabel(id: string): string {
	return t((surfaceById(id)?.label ?? id) as TranslationKey);
}

describe("right-rail session gating", () => {
	it("offers session-scoped surfaces only while a session exists", () => {
		const withSession = railLabels(renderRail("session-1"));
		expect(withSession.has(surfaceLabel("context"))).toBe(true);
		expect(withSession.has(surfaceLabel("trajectory"))).toBe(true);
		expect(withSession.has(surfaceLabel("agents"))).toBe(true);

		const welcome = railLabels(renderRail(null));
		expect(welcome.has(surfaceLabel("context"))).toBe(false);
		expect(welcome.has(surfaceLabel("trajectory"))).toBe(false);
		expect(welcome.has(surfaceLabel("agents"))).toBe(false);
	});

	it("shows no second plug entry for registry-backed surfaces, in either lane", () => {
		// git/jobs/review/trajectory render their body from a plugin tab, but
		// the rail entry is the registry surface (own glyph, lane gating).
		// A launchable plug twin showed the same face twice — and in the bot
		// lane it reopened the workbench panes W152 had hidden.
		for (const lane of ["workbench", "bot"] as const) {
			const labels = railLabels(renderRail("session-1", lane));
			for (const slot of ["panel.tab.git", "panel.tab.jobs", "panel.tab.review", "panel.tab.trajectory"]) {
				expect(labels.has(slot)).toBe(false);
			}
		}
		const bot = railLabels(renderRail("session-1", "bot"));
		for (const id of ["git", "trajectory", "review"]) {
			expect(bot.has(surfaceLabel(id))).toBe(false);
		}
		for (const id of ["files", "browser", "agents"]) {
			expect(bot.has(surfaceLabel(id))).toBe(true);
		}
		// `notes` and `review` are secondary surfaces: they fold into the
		// overflow menu when rail height is tight instead of crowding the primary axis.
		expect(bot.has(surfaceLabel("notes"))).toBe(false);
		const workbench = railLabels(renderRail("session-1", "workbench"));
		for (const id of ["git", "trajectory", "context"]) {
			expect(workbench.has(surfaceLabel(id))).toBe(true);
		}
		expect(workbench.has(surfaceLabel("review"))).toBe(false);
		expect(workbench.has(surfaceLabel("notes"))).toBe(false);
	});

	it("keeps workspace surfaces on the welcome scene", () => {
		const welcome = railLabels(renderRail(null));
		// `files` is contributed by the file-workspace plugin tab, not the
		// registry, so this harness only sees the built-in workspace views.
		for (const id of ["git", "browser"]) {
			expect(welcome.has(surfaceLabel(id))).toBe(true);
		}
		expect(welcome.has(surfaceLabel("notes"))).toBe(false);
	});
});
