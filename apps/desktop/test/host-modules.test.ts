import "./happy-dom-shim";
import { beforeEach, describe, expect, it } from "bun:test";
import * as path from "node:path";
import { t as clientCoreT, listNotificationHistory } from "@musepi/client-core";
import { peekAgentRoleSeed, seedAgentRole } from "@musepi/client-core/src/lib/agent-role";
import { EXTENSION_HOST_MODULES } from "@musepi/collab-proto/extension-host-modules";
import { compileComponentModule } from "../../../packages/coding-agent/src/daemon/extension-artifact-compiler";
import "../src/components/Composer";
import { exposeHostModules } from "../src/lib/host-modules";
import * as slotHost from "../src/lib/slot-host";
import { SlotComponentHost } from "../src/lib/slot-host";

type HostWindow = {
	MusePiHostModules?: Record<string, unknown>;
	MusePiPromptDialog?: unknown;
	MusePiManagedBrowserHost?: unknown;
};

function hostWindow(): HostWindow {
	return window as unknown as HostWindow;
}

function hostModule(key: string): Record<string, unknown> | undefined {
	return hostWindow().MusePiHostModules?.[key] as Record<string, unknown> | undefined;
}

describe("host module table", () => {
	beforeEach(() => {
		exposeHostModules();
	});

	it("publishes exactly the contract keys on window.MusePiHostModules", () => {
		const exposed = hostWindow().MusePiHostModules;
		expect(exposed === undefined).toBe(false);
		// One key may declare several import spellings (e.g. slot-host's
		// desktop path plus its client-core subpaths); the published table
		// holds each key once.
		expect(Object.keys(exposed ?? {}).sort()).toEqual(
			[...new Set(EXTENSION_HOST_MODULES.map(entry => entry.key))].sort(),
		);
	});

	it("binds an instance for every contract key", () => {
		for (const { key } of EXTENSION_HOST_MODULES) {
			expect(hostModule(key) === undefined).toBe(false);
		}
	});

	it("registers slot-host's own plugin surface", () => {
		expect(typeof hostModule("slot-host")?.SlotComponentHost).toBe("function");
		expect(hostModule("slot-host")?.SlotComponentHost).toBe(SlotComponentHost);
	});

	it("registers every slot-host export a compiled plugin can reach", () => {
		// A compiled plugin's `import { x } from "../../lib/slot-host"` becomes
		// `MusePiHostModules["slot-host"].x`, so an export left out of the table
		// reads as `undefined` and throws at first render instead of at import.
		// React is the one deliberate exception — it arrives through
		// `window.MusePiReact`.
		const viaWindowReact = new Set(["hostReactBindings", "hostReactDOMBindings", "hostReactDOMClientBindings"]);
		const registered = hostModule("slot-host") ?? {};
		const missing = Object.keys(slotHost).filter(name => !viaWindowReact.has(name) && !(name in registered));
		expect(missing).toEqual([]);
	});

	it("shares the agent-role seed store with compiled plugins", async () => {
		// Regression (W431): the compiled bot-lane panel seeds the session it
		// just created via `seedAgentRole`, and the shell decides the lane with
		// `peekAgentRoleSeed`. While `lib/agent-role` was bundled into the
		// plugin, both got private seed maps: the panel's seed was invisible to
		// the shell (`peek` → undefined), so the freshly created bot chat's
		// first frames fell back to `coder` and the lane sync had no seed.
		expect(hostModule("agent-role")?.seedAgentRole).toBe(seedAgentRole);
		expect(hostModule("agent-role")?.peekAgentRoleSeed).toBe(peekAgentRoleSeed);
		seedAgentRole("w431-seeded-session", { id: "bot", ownerId: "w431-bot" });
		expect(peekAgentRoleSeed("w431-seeded-session")).toEqual({ id: "bot", ownerId: "w431-bot" });
		// The compiled panel must bind that one instance instead of bundling a
		// copy: its import resolves to window.MusePiHostModules["agent-role"].
		const { code } = await compileComponentModule(path.resolve("src/plugins/bot-lane/panel.tsx"));
		expect(code).toContain('missing "agent-role"');
	}, 60_000);

	it("shares the notification history store instance with compiled plugins", () => {
		// The bell and inbox are compiled plugins: their deep import of
		// notification-history must resolve to THIS instance (the host table),
		// not a bundled copy initialized from a localStorage snapshot — a copy
		// left the bell showing an empty/stale centre while the inbox (and the
		// deck) held the real notes.
		expect(hostModule("notification-history")?.listNotificationHistory).toBe(listNotificationHistory);
	});

	it("exposes the plugin-facing hooks and stores", () => {
		expect(typeof hostModule("prompt-dialog")?.useConfirm).toBe("function");
		expect(typeof hostModule("floating-menu")?.useFloatingMenu).toBe("function");
		expect(typeof hostModule("action-toast")?.pushActionToast).toBe("function");
		expect(typeof hostModule("file-workspace")?.filePreviewBuffers).toBe("object");
	});

	it("shares the update UX store and tooltip runtime", () => {
		expect(hostWindow().MusePiHostModules).toHaveProperty("update-ux");
		expect(hostWindow().MusePiHostModules).toHaveProperty("tooltips");
		expect(typeof hostModule("update-ux")?.subscribeUpdateUx).toBe("function");
		expect(typeof hostModule("tooltips")?.initTooltips).toBe("function");
	});

	it("shares the Monaco runtime and LSP state", () => {
		expect(typeof hostModule("monaco-runtime")?.loadMonaco).toBe("function");
		expect(typeof hostModule("monaco-runtime")?.observeMonacoTheme).toBe("function");
		expect(typeof hostModule("monaco-lsp")?.revealEditorLocation).toBe("function");
	});

	it("shares voice, panel maximize state, and suggestion contributors", () => {
		expect(typeof hostModule("voice")?.speak).toBe("function");
		expect(typeof hostModule("panel-maximize")?.getPanelMaximized).toBe("function");
		expect(typeof hostModule("suggestions")?.loadSuggestions).toBe("function");
	});

	it("keeps the pre-table globals as aliases of the same objects", () => {
		expect(hostWindow().MusePiPromptDialog).toBe(hostModule("prompt-dialog"));
		expect(hostWindow().MusePiManagedBrowserHost).toBe(hostModule("managed-browser-host"));
	});

	it("shares the client-core namespace and its locale state", () => {
		const clientCore = hostModule("client-core");
		const i18n = hostModule("i18n");
		expect(clientCore?.t).toBe(clientCoreT);
		expect(i18n?.t).toBe(clientCoreT);
		expect(typeof i18n?.setLocale).toBe("function");

		const setLocale = i18n?.setLocale as (locale: string) => void;
		const translate = clientCore?.t as (key: "settings.cancel") => string;
		try {
			setLocale("zh-CN");
			expect(translate("settings.cancel")).toBe("取消");
		} finally {
			setLocale("en-US");
		}
		expect(translate("settings.cancel")).toBe("Cancel");
	});

	it("compiles the chat page against the host's shared modules instead of bundling them", async () => {
		const { code } = await compileComponentModule(path.resolve("src/plugins/chat-view/page.tsx"));
		expect(code).toContain('missing "slot-host-engine"');
		expect(code).toContain('missing "slot-registry"');
		expect(code).toContain('missing "slot-core"');
		// The desktop Composer wrapper is no longer imported by the page: the
		// host injects it via ChatViewProps.renderComposer, so the artifact
		// carries only the package fallback composers. Shared store sheaths
		// (prompt-dialog) must still bind the host instance, not bundle one.
		expect(code).toContain('missing "client-core"');
		expect(code).not.toContain("ConfirmContext");
	}, 60_000);

	it("compiles the panel against shared maximize state", async () => {
		const { code } = await compileComponentModule(path.resolve("src/plugins/panel/page.tsx"));
		expect(code).toContain('missing "panel-maximize"');
	}, 60_000);

	it("compiles the file workspace page against the shared Monaco LSP state", async () => {
		const { code } = await compileComponentModule(path.resolve("src/plugins/file-workspace/page.tsx"));
		// The Monaco runtime itself now rides the client-core external; the
		// page's own host binding is the LSP state module.
		expect(code).toContain('missing "monaco-lsp"');
		expect(code).toContain('missing "client-core"');
	}, 60_000);
});
