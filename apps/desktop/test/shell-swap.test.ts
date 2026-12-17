import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { contributedPanelActive } from "../src/lib/rail-peek";
import { committedContributedDestination, settingsReturnDestination } from "../src/lib/shell-swap";

const appSource = readFileSync(join(import.meta.dir, "../src/app.tsx"), "utf8");

/** Text between two literal anchors, failing loudly when either moved away. */
function section(startAnchor: string, endAnchor: string): string {
	const start = appSource.indexOf(startAnchor);
	const end = appSource.indexOf(endAnchor, start + startAnchor.length);
	expect(start).toBeGreaterThan(-1);
	expect(end).toBeGreaterThan(start);
	return appSource.slice(start, end);
}

describe("committedContributedDestination", () => {
	it("releases the lane the swap started from when the target page lands", () => {
		// Bot lane → task center: the latch stays through the 150 ms blur-out,
		// then clears together with the target's page flag. Clearing at swap
		// start showed the workbench for the leave window.
		expect(committedContributedDestination({ startedWith: "bot", current: "bot" })).toBeNull();
	});

	it("keeps a lane picked while the leave frame is in flight", () => {
		// Swap started with no lane; the user clicked bot before the timer fired.
		// The stale commit must not clear the newer pick.
		expect(committedContributedDestination({ startedWith: null, current: "bot" })).toBe("bot");
		// Same protection when the swap started from another lane.
		expect(committedContributedDestination({ startedWith: "prboard", current: "bot" })).toBe("bot");
	});

	it("latches a page-only plugin destination together with its page flag", () => {
		// PR board owns a whole-column page, no second-tier panel; its rail row
		// reads active from the latch, which is set at commit (not during leave).
		expect(committedContributedDestination({ startedWith: "bot", current: "bot", targetId: "prboard" })).toBe(
			"prboard",
		);
		expect(committedContributedDestination({ startedWith: null, current: null, targetId: "prboard" })).toBe(
			"prboard",
		);
	});

	it("clears a page-only latch when leaving it for a built-in page", () => {
		expect(committedContributedDestination({ startedWith: "prboard", current: "prboard" })).toBeNull();
	});

	it("is a no-op with no lane and no target", () => {
		expect(committedContributedDestination({ startedWith: null, current: null })).toBeNull();
	});
});

describe("settingsReturnDestination", () => {
	it("restores the lane that was active before Settings took the surface", () => {
		expect(settingsReturnDestination({ saved: "bot", current: null })).toBe("bot");
		expect(settingsReturnDestination({ saved: null, current: null })).toBeNull();
	});

	it("never overrides a destination an explicit navigation already set", () => {
		expect(settingsReturnDestination({ saved: "bot", current: "prboard" })).toBe("prboard");
	});
});

describe("contributedPanelActive", () => {
	const destinations = [{ id: "bot", panelId: "bot" }, { id: "prboard" }, { id: "empty", panelId: "" }];

	it("counts a contributed destination that declares a panel", () => {
		expect(contributedPanelActive(destinations, "bot")).toBe(true);
	});

	it("does not count a page-only plugin destination", () => {
		// PR board latches its contributed id for the rail row but owns no panel;
		// counting it suppressed the header spacer and overlapped the controls.
		expect(contributedPanelActive(destinations, "prboard")).toBe(false);
		expect(contributedPanelActive(destinations, "empty")).toBe(false);
	});

	it("is false without an active latch or a matching descriptor", () => {
		expect(contributedPanelActive(destinations, null)).toBe(false);
		expect(contributedPanelActive(destinations, "gone")).toBe(false);
	});
});

describe("shell swap wiring (apps/desktop/src/app.tsx)", () => {
	it("keeps the destination latch through viewSwap's leave frame and commits it once", () => {
		const body = section("viewSwapRef.current = (", "useEffect(() => {\n\t\tif (capabilityOpen");
		// No eager clear before the 150 ms timer.
		expect(body).not.toContain("setContributedDestinationId(null)");
		expect(body).not.toMatch(/setContributedDestinationId\([^c]/);
		// The commit reconciles it in the same tick as the target's page flags.
		expect(body).toContain(
			"setContributedDestinationId(current =>\n\t\t\t\tcommittedContributedDestination({ startedWith, current, targetId: destinationId }),",
		);
		expect(body.indexOf('setPrBoardOpen(to === "prboard")')).toBeLessThan(
			body.indexOf("committedContributedDestination({ startedWith, current, targetId: destinationId })"),
		);
	});

	it("PR board is selected without latching early; the swap commit sets the latch", () => {
		const body = section(
			"const selectContributedDestination = (id: string): void => {",
			"selectContributedRef.current",
		);
		const prboard = body.slice(body.indexOf("if (id === MAIN_PRBOARD_KEY)"), body.indexOf("closeSettings();"));
		expect(prboard).toContain('viewSwapRef.current("prboard", MAIN_PRBOARD_KEY)');
		expect(prboard).not.toContain("setContributedDestinationId");
	});

	it("header panel visibility follows a declared panelId, not the bare latch", () => {
		expect(appSource).toContain("contributedPanelActive(contributedDestinations, contributedDestinationId)");
		expect(appSource).not.toContain("capabilityPanelVisible || contributedDestinationId !== null");
	});

	it("settings releases the outgoing lane at commit, not at request time", () => {
		const body = section("const openSettings = useCallback(", "const closeSettings = useCallback(");
		expect(body).not.toContain("setContributedDestinationId(null)");
		expect(body).toContain("committedContributedDestination({ startedWith, current })");
		expect(body.indexOf("setSettingsOpen(true)")).toBeLessThan(
			body.indexOf("committedContributedDestination({ startedWith, current })"),
		);
		// In-shell switches (overview cards/quick links) must always emit a
		// row request: SettingsView only consumes the section after mount from
		// initialRow, so skipping it for plain targets left the pane on the old
		// page (the Bot overview card dead-click regression).
		const switchBlock = body.slice(
			body.indexOf('if (action === "switch"'),
			body.indexOf("// Blur the current surface out"),
		);
		expect(switchBlock).toContain("setSettingsRow({");
	});

	it("Settings Back restores the pre-settings destination; explicit navigation clears it", () => {
		const body = section("const openSettings = useCallback(", "const closeSettings = useCallback(");
		expect(body).toContain("settingsReturnDestinationRef.current = startedWith");
		const close = section("const closeSettings = useCallback(", "viewSwapRef.current = (");
		expect(close).toContain("restoreDestination");
		expect(close).toContain("settingsReturnDestination({ saved: restore, current })");
		expect(appSource).toContain("onBack: () => closeSettings(true)");
		const swap = section("viewSwapRef.current = (", "useEffect(() => {\n\t\tif (capabilityOpen");
		expect(swap.indexOf("settingsReturnDestinationRef.current = null")).toBeGreaterThan(-1);
		expect(swap.indexOf("settingsReturnDestinationRef.current = null")).toBeLessThan(
			swap.indexOf("const startedWith = contributedDestinationId"),
		);
	});
});
