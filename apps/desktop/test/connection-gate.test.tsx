import "./happy-dom-shim";
import { afterEach, describe, expect, test } from "bun:test";
import { setLocale, t } from "@musepi/client-core";
import type { ConnectionFacts } from "@musepi/client-core/src/lib/connection/state";
import { createTarget, localTarget } from "@musepi/client-core/src/lib/connection/targets";
import { ConnectionGate } from "@musepi/client-ui-connection/src/client/ConnectionGate";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

/**
 * The app-layer gate.
 *
 * The reducer suite proves the state model; this proves the surface actually
 * chosen for each state, because the reported bug lived in the gate — the
 * shell rendered 无法连接本地守护进程 whenever no client was open, whatever
 * the reason. A regression here must fail here, not only in the reducer.
 */

setLocale("zh-CN");

const mounted = new Set<Root>();

afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	document.body.innerHTML = "";
});

const facts = (overrides: Partial<ConnectionFacts> = {}): ConnectionFacts => ({
	connected: false,
	attempting: false,
	disconnectedByUser: false,
	lastAttemptFailed: false,
	hasTargets: true,
	...overrides,
});

function render(overrides: Partial<Parameters<typeof ConnectionGate>[0]> = {}): HTMLElement {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	mounted.add(root);
	const props: Parameters<typeof ConnectionGate>[0] = {
		facts: facts({ disconnectedByUser: true }),
		targets: [localTarget()],
		statuses: {},
		activeTargetId: "local",
		busyId: null,
		lastError: null,
		connectError: null,
		error: null,
		detect: async () => "",
		platform: "win32",
		onConnect: () => {},
		onAdd: () => {},
		onRemove: () => {},
		onCopy: () => {},
		...overrides,
	};
	act(() => root.render(<ConnectionGate {...props} />));
	return host;
}

const text = (host: HTMLElement): string => host.textContent ?? "";

describe("connection gate", () => {
	test("a deliberate disconnect chooses the manager, not the failure page", () => {
		const host = render({ facts: facts({ disconnectedByUser: true }) });
		expect(host.querySelector('[data-connection-state="disconnected-by-user"]') === null).toBe(false);
		expect(host.querySelector(".gui-conn") === null).toBe(false);
		expect(text(host)).toContain(t("settings.connectionDisconnected"));
		expect(text(host)).not.toContain(t("settings.cannotReachLocalDaemon"));
		expect(text(host)).not.toContain(t("general.bootExportDiagnostics"));
		expect(text(host)).not.toContain(t("general.bootRestartApp"));
	});

	test("a deliberate disconnect wins over a stale failure from an earlier attempt", () => {
		const host = render({ facts: facts({ disconnectedByUser: true, lastAttemptFailed: true }) });
		expect(host.querySelector('[data-connection-state="disconnected-by-user"]') === null).toBe(false);
		expect(text(host)).not.toContain(t("settings.cannotReachLocalDaemon"));
	});

	test("a failed attempt chooses the failure page with its diagnostics", () => {
		const host = render({
			facts: facts({ lastAttemptFailed: true }),
			connectError: "ECONNREFUSED 127.0.0.1:8300",
		});
		expect(host.querySelector('[data-connection-state="unreachable"]') === null).toBe(false);
		expect(text(host)).toContain(t("settings.cannotReachLocalDaemon"));
		expect(text(host)).toContain("127.0.0.1:8300");
		expect(text(host)).toContain("ECONNREFUSED");
		expect(text(host)).toContain(t("general.bootExportDiagnostics"));
		// The list is still there: a failure never replaces the endpoints.
		expect(host.querySelectorAll(".gui-conn-row").length).toBe(1);
	});

	test("a first launch is its own calm state, never an error", () => {
		const host = render({ facts: facts({ hasTargets: false }) });
		expect(host.querySelector('[data-connection-state="unconfigured"]') === null).toBe(false);
		expect(text(host)).toContain(t("settings.connectionUnconfigured"));
		expect(text(host)).not.toContain(t("settings.cannotReachLocalDaemon"));
		expect(text(host)).not.toContain(t("general.bootExportDiagnostics"));
	});

	test("an attempt in flight names its row and keeps the failure actions away", () => {
		const host = render({ facts: facts({ attempting: true }), busyId: "local" });
		expect(host.querySelector('[data-connection-state="starting"]') === null).toBe(false);
		expect(host.querySelector('.gui-conn-row[data-status="connecting"]') === null).toBe(false);
		expect(text(host)).not.toContain(t("settings.cannotReachLocalDaemon"));
	});

	test("a live client keeps the manager and marks the current row", () => {
		const host = render({ facts: facts({ connected: true }) });
		expect(host.querySelector('[data-connection-state="connected"]') === null).toBe(false);
		expect(host.querySelector('.gui-conn-status[data-status="connected"]') === null).toBe(false);
		expect(text(host)).not.toContain(t("settings.cannotReachLocalDaemon"));
	});

	test("a launch that failed on an unparseable stored endpoint lands on the failure surface", () => {
		// End to end for the reported crash path: a stored `ftp://nope` used to
		// throw inside boot's `try`, skip `recordBootOutcome`, and leave the gate
		// deriving `disconnected-by-user` — a calm manager whose row said
		// 尚未尝试 after a launch that never connected. Boot now settles the
		// failure, and this is the surface that follows.
		const bad = createTarget({ id: "bad", label: "Nope", url: "ftp://nope", kind: "manual" });
		const host = render({
			facts: facts({ lastAttemptFailed: true }),
			targets: [localTarget(), bad],
			activeTargetId: "bad",
			connectError: "Invalid URL",
			statuses: { bad: { lastAttemptAt: 1_700_000_000_000, lastError: "Invalid URL" } },
		});
		expect(host.querySelector('[data-connection-state="unreachable"]') === null).toBe(false);
		expect(text(host)).toContain(t("settings.cannotReachLocalDaemon"));
		expect(text(host)).toContain("Invalid URL");
		expect(text(host)).toContain(t("general.bootExportDiagnostics"));
		// The attempted row carries its own error instead of claiming 尚未尝试.
		expect(host.querySelector('.gui-conn-row[data-status="failed"]') === null).toBe(false);
	});

	test("renders a top window-drag band, official BrandMark, and lightweight recovery mode on unreachable", () => {
		const wsl = createTarget({ id: "wsl-1", label: "WSL", url: "ws://127.0.0.1:63527", kind: "wsl" });
		const encodedIpcError =
			"Error invoking remote method 'daemon-start': Error: daemon exited during startup (bun.exe, code 1): %0Aerror%3A+listen+EADDRINUSE%3A+address+already+in+use+127.0.0.1%3A8300%0A";
		const host = render({
			facts: facts({ lastAttemptFailed: true }),
			targets: [localTarget(), wsl],
			connectError: encodedIpcError,
		});
		// Top frameless drag band + official vector BrandMark (no legacy π badge).
		expect(host.querySelector('.gui-conn-drag-bar[data-gui-window-drag="band"]') === null).toBe(false);
		expect(host.querySelector("svg.gui-brand-mark-svg") === null).toBe(false);
		expect(host.querySelector(".gui-brand-mark") === null).toBe(true);
		// Recovery mode omits redundant instance CRUD (edit/delete/add) when targets exist.
		expect(host.querySelector(".gui-conn-add") === null).toBe(true);
		expect(host.querySelector(`button[aria-label="${t("settings.edit")}"]`) === null).toBe(true);
		expect(host.querySelector(`button[aria-label="${t("general.remove")}"]`) === null).toBe(true);
		// Percent-encoded EADDRINUSE error is summarized cleanly with collapsible decoded detail.
		expect(text(host)).toContain("127.0.0.1:8300");
		expect(text(host)).toContain("EADDRINUSE");
		expect(host.querySelector(".gui-conn-gate-error-details pre.gui-conn-gate-error-pre") === null).toBe(false);
		expect(host.querySelector("pre.gui-conn-gate-error-pre")?.textContent).not.toContain("%3A");
	});

	test("shows spinner feedback on the connecting row button", () => {
		const host = render({ facts: facts({ attempting: true }), busyId: "local" });
		expect(host.querySelector('.gui-conn-connect[data-busy="true"] .gui-conn-spinner') === null).toBe(false);
	});
});
