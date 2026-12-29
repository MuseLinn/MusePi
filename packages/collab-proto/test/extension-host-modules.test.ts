import { describe, expect, it } from "bun:test";
import { EXTENSION_HOST_MODULES, matchExtensionHostModule } from "../src/extension-host-modules";

describe("extension host module table", () => {
	it("keeps keys unique", () => {
		const keys = EXTENSION_HOST_MODULES.map(entry => entry.key);
		expect(new Set(keys).size).toBe(keys.length);
	});

	it("declares exactly one match rule per entry", () => {
		for (const entry of EXTENSION_HOST_MODULES) {
			const rules = [
				"path" in entry ? entry.path : undefined,
				"specifier" in entry ? entry.specifier : undefined,
			].filter(value => value !== undefined);
			expect(rules).toHaveLength(1);
		}
	});

	it("matches relative imports at any depth, with or without extension", () => {
		expect(matchExtensionHostModule("../lib/prompt-dialog")).toBe("prompt-dialog");
		expect(matchExtensionHostModule("../../lib/action-toast.ts")).toBe("action-toast");
		expect(matchExtensionHostModule("../lib/use-floating-menu.tsx")).toBe("floating-menu");
		expect(matchExtensionHostModule("..\\lib\\file-workspace")).toBe("file-workspace");
	});

	it("matches sibling imports inside lib to the same module identity", () => {
		expect(matchExtensionHostModule("./managed-browser-host", "D:/app/src/lib/managed-browser-bridge.ts")).toBe(
			"managed-browser-host",
		);
		expect(matchExtensionHostModule("./managed-browser-host", "D:/app/src/components/other.tsx")).toBeUndefined();
	});

	it("does not match a longer sibling module name", () => {
		expect(matchExtensionHostModule("../lib/action-toast-extra")).toBeUndefined();
		expect(matchExtensionHostModule("../lib/prompt-dialogues")).toBeUndefined();
	});

	it("matches bare specifiers exactly", () => {
		expect(matchExtensionHostModule("@musepi/client-core")).toBe("client-core");
		expect(matchExtensionHostModule("@musepi/client-core/index.js")).toBe("client-core");
		expect(matchExtensionHostModule("@musepi/client-core/src/i18n")).toBe("i18n");
		expect(matchExtensionHostModule("@musepi/client-core/src/i18n/index")).toBe("i18n");
		expect(matchExtensionHostModule("@musepi/client-core/src/i18n/index.js")).toBe("i18n");
	});

	it("matches the shared agent-role module and only its exact identity", () => {
		// W431: the bot-lane panel's deep import and the shell's import must
		// resolve to one shared host module, or each carries a private seed map.
		expect(matchExtensionHostModule("@musepi/client-core/src/lib/agent-role")).toBe("agent-role");
		expect(matchExtensionHostModule("../lib/agent-role", "D:/app/packages/other/src/panel.tsx")).toBe("agent-role");
		expect(matchExtensionHostModule("./agent-role", "D:/app/packages/client-core/src/lib/agent-identity.ts")).toBe(
			"agent-role",
		);
		expect(matchExtensionHostModule("@musepi/client-core/src/lib/agent-role-extra")).toBeUndefined();
		expect(matchExtensionHostModule("../lib/agent-role-extra")).toBeUndefined();
	});

	it("matches client-core's own relative i18n imports", () => {
		const importer = "D:/app/packages/client-core/src/components/demo.tsx";
		expect(matchExtensionHostModule("../i18n/index.js", importer)).toBe("i18n");
		expect(matchExtensionHostModule("../i18n", importer)).toBe("i18n");
		expect(matchExtensionHostModule("../i18n/index.ts", importer)).toBe("i18n");
	});

	it("keeps relative i18n imports outside client-core in the bundle", () => {
		expect(
			matchExtensionHostModule("../i18n/index.js", "D:/app/packages/other/src/components/demo.tsx"),
		).toBeUndefined();
		expect(matchExtensionHostModule("../i18n/index.js", "D:/app/src/components/demo.tsx")).toBeUndefined();
		expect(
			matchExtensionHostModule("../i18n-extra", "D:/app/packages/client-core/src/components/demo.tsx"),
		).toBeUndefined();
		expect(
			matchExtensionHostModule("../theme", "D:/app/packages/client-core/src/components/demo.tsx"),
		).toBeUndefined();
	});

	it("does not match a bare specifier by suffix or prefix", () => {
		expect(matchExtensionHostModule("@musepi/client-core/src/i18n/extra")).toBeUndefined();
		expect(matchExtensionHostModule("@musepi/client-core-extra")).toBeUndefined();
		expect(matchExtensionHostModule("@musepi/client-core/src/other")).toBeUndefined();
	});

	it("leaves pure helpers in the plugin bundle", () => {
		expect(matchExtensionHostModule("../lib/leaf-walk")).toBeUndefined();
		expect(matchExtensionHostModule("react")).toBeUndefined();
	});

	it("matches the shared slot modules each under its own key", () => {
		// The desktop shim path and the three client-core subpaths are four
		// distinct host module namespaces (the shim re-exports the same
		// instances), so each owns its key instead of four match rules
		// sharing the shim's "slot-host" key.
		expect(matchExtensionHostModule("../../lib/slot-host", "D:/app/src/plugins/panel/page.tsx")).toBe("slot-host");
		expect(matchExtensionHostModule("@musepi/client-core/src/lib/slot-host-engine")).toBe("slot-host-engine");
		expect(matchExtensionHostModule("@musepi/client-core/src/lib/slot-registry")).toBe("slot-registry");
		expect(matchExtensionHostModule("@musepi/client-core/src/lib/slot-core")).toBe("slot-core");
	});

	it("matches the shared renderer modules the shell keeps out of plugin bundles", () => {
		// Each of these drags a heavy shared stack (markdown→math/diagram,
		// brand icons→icon/UI barrels, avatars→Aora engine, locale dictionaries)
		// into a compiled plugin when bundled. They resolve to the host's one
		// instance instead, by path suffix for client-core modules and by package
		// specifier for the sibling packages.
		expect(matchExtensionHostModule("@musepi/client-core/src/components/transcript/Transcript")).toBe("transcript");
		expect(matchExtensionHostModule("@musepi/client-core/src/components/transcript/Markdown")).toBe(
			"transcript-markdown",
		);
		expect(matchExtensionHostModule("@musepi/client-core/src/components/model-brand-icon")).toBe("model-brand-icon");
		expect(matchExtensionHostModule("@musepi/client-core/src/components/source-glyph")).toBe("source-glyph");
		expect(matchExtensionHostModule("@musepi/client-locale/use-locale")).toBe("i18n-use-locale");
		expect(matchExtensionHostModule("@musepi/client-locale")).toBe("i18n");
		expect(matchExtensionHostModule("@musepi/client-locale/client")).toBe("i18n");
		expect(
			matchExtensionHostModule("./sprite", "D:/app/packages/client/ui-primitives/src/client/oc-icons/Icon.tsx"),
		).toBe("oc-icons-sprite");
		expect(matchExtensionHostModule("@dnd-kit/core")).toBe("dnd-kit-core");
		expect(matchExtensionHostModule("./index.js", "D:/app/packages/client/locale/src/client/release-notes.ts")).toBe(
			"i18n",
		);
		expect(matchExtensionHostModule("@musepi/client-ui-composer/src/composer/AgentAvatar")).toBe(
			"composer-agent-avatar",
		);
		expect(matchExtensionHostModule("@musepi/client-ui-composer/src/composer/avatar-presets")).toBe(
			"composer-avatars",
		);
		expect(matchExtensionHostModule("@musepi/client-ui-composer/src/composer/AoraAvatar")).toBe(
			"composer-aora-avatar",
		);
		expect(
			matchExtensionHostModule("./AoraAvatar", "D:/app/packages/client/ui-composer/src/composer/CompanionArt.tsx"),
		).toBe("composer-aora-avatar");
		expect(matchExtensionHostModule("@musepi/client-ui-composer/src/composer/SketchPad")).toBe("sketch-pad");
		expect(matchExtensionHostModule("@musepi/client-core/src/components/transcript/math")).toBe("transcript-math");
		expect(matchExtensionHostModule("@musepi/client-core/src/lib/btw-store")).toBe("btw-store");
		expect(matchExtensionHostModule("@musepi/client-core/src/lib/notification-requests")).toBe(
			"notification-requests",
		);
		expect(matchExtensionHostModule("@musepi/client-core/src/lib/dev-server-announced")).toBe("dev-server-announced");
		expect(matchExtensionHostModule("../lib/markdown-docx")).toBe("markdown-docx");
		expect(matchExtensionHostModule("../lib/file-preview-loaders")).toBe("file-preview-loaders");
		expect(matchExtensionHostModule("@musepi/client-core/src/tool-render/ToolView.tsx")).toBe("tool-view");
		expect(matchExtensionHostModule("@musepi/client-core/src/tool-render/tools/task.tsx")).toBe("tool-task");
		expect(matchExtensionHostModule("@musepi/client-core/src/lib/send-flight")).toBe("send-flight");
		expect(
			matchExtensionHostModule(
				"../../lib/send-flight",
				"D:/app/packages/client-core/src/components/transcript/Transcript.tsx",
			),
		).toBe("send-flight");
		expect(matchExtensionHostModule("@musepi/client-core/src/lib/send-flight-extra")).toBeUndefined();
	});
});
