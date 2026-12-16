import * as React from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { App } from "./app";
import { ErrorBoundary } from "./components/common/error-boundary.js";
import { ensureLiquidGlass } from "./lib/liquid-glass";
import { initTooltips } from "./lib/tooltips";
import "./styles/tokens.css";
import "./styles/liquid-glass.css";
import "./styles/composer-editor.css";
import "./styles/base.css";
import "./styles/overlay-fallback.css";
import * as i18n from "./i18n";
import * as agentRole from "./lib/agent-role";

// Desktop web entry (index.html). The Capacitor shell redirects to mobile.html
// (see the inline script in index.html), so this bundle never touches
// Capacitor plugins — mobile-only logic lives in ./mobile.tsx.

// Slot-host contract: compiled extension components (daemon
// extension-artifact-compiler) reference React through window.MusePiReact so
// they bind to the HOST's react instance. The peer-client bundle IS a React
// host (it renders the session), so it exposes its instance the same way the
// GUI's slot-host does. The compat slot host (injected by `musepi serve`)
// then blob-imports extension components against this instance.
// The react namespace carries no createPortal (react-dom does); add it so a
// plugin that portals its popover stops crashing on open.
(window as unknown as { MusePiReact?: unknown }).MusePiReact = { ...React, createPortal };

// Compiled widget renderers (registerWidget) read the shared locale through
// `window.MusePiHostModules.i18n`; publish it here so peer/mobile boards show
// the plugin cards' text in the user's language instead of the fallback.
const hostModules = (window as unknown as { MusePiHostModules?: Record<string, unknown> }).MusePiHostModules ?? {};
(window as unknown as { MusePiHostModules: Record<string, unknown> }).MusePiHostModules = {
	...hostModules,
	i18n,
	"agent-role": agentRole,
};

// The compat slot-host registry (dsh-desktop plugin parity): the injected
// serve script calls register() for each compiled extension component; the
// bundle's Transcript / CompatSlotHost read get()/getForSlot() to render
// them. Initialized here so the page is the host even before the injection
// script runs; peers in a plain browser have no registry (nothing is ever
// registered) and render the built-ins.
if (!(globalThis as { MusePiCompatHost?: unknown }).MusePiCompatHost) {
	const bySlot = new Map<string, Array<{ entryKinds: string[]; Component: unknown; extensionId: string }>>();
	(globalThis as { MusePiCompatHost?: unknown }).MusePiCompatHost = {
		register(slot: string, entryKinds: string[], Component: unknown, extensionId: string): void {
			let list = bySlot.get(slot);
			if (!list) {
				list = [];
				bySlot.set(slot, list);
			}
			// Replace, never append: remounting the same extension (every
			// reconnect re-runs the mount) must not double the slot.
			const existing = list.findIndex(entry => entry.extensionId === extensionId);
			if (existing >= 0) list.splice(existing, 1);
			list.push({ entryKinds, Component, extensionId });
		},
		getForSlot(slot: string): unknown[] {
			return (bySlot.get(slot) ?? []).map(({ Component, extensionId, entryKinds }) => ({
				Component,
				extensionId,
				entryKinds,
			}));
		},
		get(slot: string, kind: string): unknown {
			const hit = (bySlot.get(slot) ?? []).find(
				item => item.entryKinds.includes(kind) || item.entryKinds.length === 0,
			);
			return hit ? { Component: hit.Component, extensionId: hit.extensionId } : undefined;
		},
		reset(): void {
			bySlot.clear();
		},
	};
}

initTooltips();
ensureLiquidGlass();
const root = document.getElementById("root");
if (!root) throw new Error("missing #root element");
createRoot(root).render(
	<ErrorBoundary variant="page">
		<App />
	</ErrorBoundary>,
);
