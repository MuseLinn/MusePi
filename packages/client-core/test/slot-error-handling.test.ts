import { afterEach, describe, expect, it } from "bun:test";
import { dismissActionToastSource, getToasts } from "../src/lib/action-toast";
import { safeInternalUrl } from "../src/lib/notification-format";
import {
	isCompactSlot,
	reportSlotLoadError,
	resolvePluginDisplayName,
	summarizeSlotError,
} from "../src/lib/slot-host-engine";
import { type ExtensionItem, syncPluginLoadErrorToasts } from "../src/lib/slot-registry";

afterEach(() => {
	dismissActionToastSource("slot-load-error:demo-plugin:conversation.input.right");
	dismissActionToastSource("slot-load-error:C:/plugins/node_modules/broken-pkg/src/index.ts:panel.tab.broken");
	dismissActionToastSource("plugin-load-error:broken-pkg");
});

describe("slot error compact handling", () => {
	it("treats inline conversation.input.* seats (except dock) as compact slots", () => {
		expect(isCompactSlot("conversation.input.right")).toBe(true);
		expect(isCompactSlot("conversation.input.left")).toBe(true);
		expect(isCompactSlot("conversation.input.model")).toBe(true);
		expect(isCompactSlot("conversation.input.dock")).toBe(false);
		expect(isCompactSlot("panel.tab.browser")).toBe(false);
		expect(isCompactSlot("sidebar.panel.capability")).toBe(false);
	});

	it("summarizes multi-line errors cleanly within the budget", () => {
		expect(summarizeSlotError("\n  SyntaxError: Unexpected token\n    at foo.js:12:3")).toBe(
			"SyntaxError: Unexpected token",
		);
		const long = `Error: ${"x".repeat(200)}`;
		const summary = summarizeSlotError(long, 60);
		expect(summary.length).toBe(60);
		expect(summary.endsWith("…")).toBe(true);
	});

	it("keeps toast store clean after dismissing slot error source", () => {
		dismissActionToastSource("slot-load-error:demo-plugin:conversation.input.right");
		expect(getToasts().some(t => t.dedupeKey === "slot-load-error:demo-plugin:conversation.input.right")).toBe(false);
	});

	it("normalizes plugin path fallback and emits safe internal /capability URL", () => {
		const extPath = "C:/plugins/node_modules/broken-pkg/src/index.ts";
		const resolved = resolvePluginDisplayName(extPath, undefined, []);
		expect(resolved).toEqual({ pluginId: "broken-pkg", pluginName: "broken-pkg" });

		reportSlotLoadError({ extensionId: extPath, slot: "panel.tab.broken" }, "Error: ENOENT missing ui file");
		const toast = getToasts().find(t => t.dedupeKey === `slot-load-error:${extPath}:panel.tab.broken`);
		expect(toast).toBeDefined();
		expect(toast?.origin).toBe("app");
		expect(toast?.group).toBe("plugin-failure:broken-pkg");
		expect(toast?.meta?.pluginName).toBe("broken-pkg");
		expect(toast?.url).toBe("/capability?tab=plugins&plugin=broken-pkg");
		expect(safeInternalUrl(toast?.url)).toBe("/capability?tab=plugins&plugin=broken-pkg");
	});

	it("emits idempotent plugin loadError toasts and auto-dismisses on active recovery", () => {
		const broken: ExtensionItem = {
			id: "plugin-module:broken-pkg",
			kind: "plugin-module",
			name: "broken-pkg",
			displayName: "Broken Demo Plugin",
			packageName: "broken-pkg",
			path: "/tmp/broken-pkg/src/index.ts",
			source: { provider: "omp-plugins", providerName: "Plugins", level: "user" },
			state: "active",
			loadError: "Error: Cannot find module './missing'",
		};
		syncPluginLoadErrorToasts([broken]);
		const emitted = getToasts().find(t => t.dedupeKey === "plugin-load-error:broken-pkg");
		expect(emitted).toBeDefined();
		expect(emitted?.title).toContain("Broken Demo Plugin");
		expect(emitted?.origin).toBe("app");
		expect(emitted?.group).toBe("plugin-failure:broken-pkg");
		expect(emitted?.meta?.phase).toBe("entry-import");
		expect(safeInternalUrl(emitted?.url)).toBe("/capability?tab=plugins&plugin=broken-pkg");

		syncPluginLoadErrorToasts([{ ...broken, loadError: undefined, state: "active" }]);
		expect(getToasts().some(t => t.dedupeKey === "plugin-load-error:broken-pkg")).toBe(false);
	});
});
