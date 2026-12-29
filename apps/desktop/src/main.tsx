import { reportGuiError } from "@musepi/client-core";
import { applyInterfaceLayoutToDocument } from "@musepi/client-core/src/lib/interface-layout";
import { applyPerfTierAttribute } from "@musepi/client-core/src/lib/perf-tier";
import { applyPrismSpectrumAttributes } from "@musepi/client-core/src/lib/pet-stage";
import { initPointerLightAutoBind } from "@musepi/client-core/src/lib/pointer-light-bus";
import { installStrictInputFocusGuard } from "@musepi/client-core/src/lib/strict-input-focus";
import { initTooltips } from "@musepi/client-core/src/lib/tooltips";
import { setShortcutPlatform } from "@musepi/client-ui-primitives";
import { createRoot } from "react-dom/client";
import { App } from "./app";
import { shellPlatform } from "./lib/electron";
import "@musepi/client-core/src/styles/tokens.css";
import "@musepi/client-core/src/styles/generated/layout-tokens.css";
import "@musepi/client-core/src/styles/generated/motion-tokens.css";
import "@musepi/client-core/src/styles/composer-editor.css";
import "@musepi/client-core/src/styles/base.css";
import "@musepi/client-core/src/components/shell/shell.css";
import "@musepi/client-core/src/components/transcript/transcript.css";
import "@musepi/client-core/src/components/agents/agents.css";
import "@musepi/client-core/src/tool-render/tool-render.css";
import "@musepi/client-core/src/styles/fonts.css";
import "./styles/gui.css";
import "@musepi/client-ui-theme/skins.css";
import "./styles/gui-taskcenter.css";
import "@musepi/client-core/src/styles/overlay-fallback.css";
import "./styles/tailwind.out.css";

// ── Renderer error capture (掉线诊断): a renderer-side failure kills the
// daemon WebSocket with it (the "前后端掉线" report); without a trace the
// drop is a black box. Keep a bounded ring of uncaught errors/rejections
// in localStorage so the broken state (blank sidebar, streaming 错位) can
// be traced after the fact. main.cjs auto-reloads the window on
// render-process-gone; this log survives the reload.
// The ring writer is shared with the error boundaries (client-core
// reportGuiError): one key, one entry shape, cap 100.
function captureRenderError(kind: "error" | "rejection", detail: string): void {
	reportGuiError(`uncaught ${kind}`, detail);
}
window.addEventListener("error", event => {
	// Electron's webview teardown reports "Invalid guestInstanceId" through
	// the C++ callback boundary on EVERY uncaught report channel even though
	// the page-side containment (managed-browser-host.ts) already swallowed
	// the propagating throw. Benign tab-churn noise — keep it out of the
	// diagnostic ring so a real failure is not buried in it.
	if (/Invalid guestInstanceId/.test(event.message ?? "")) return;
	captureRenderError("error", event.message);
});
window.addEventListener("unhandledrejection", event => {
	const reason = event.reason;
	captureRenderError(
		"rejection",
		reason instanceof Error ? `${reason.message}\n${reason.stack ?? ""}` : String(reason),
	);
});

// Shortcut labels are platform-dependent (⌘ vs Ctrl) and live in the shared
// primitives package, which cannot reach into this shell to ask. Declared once
// here, before the first render, so every label the UI paints agrees.
setShortcutPlatform(shellPlatform());

// Unified tooltip layer: replace native `title` tooltips (clipped at the
// window edge in Electron) with one clamped floating tooltip.
initTooltips();
applyInterfaceLayoutToDocument();
applyPerfTierAttribute();
applyPrismSpectrumAttributes();
initPointerLightAutoBind();
installStrictInputFocusGuard();

const root = document.getElementById("root");
if (!root) throw new Error("missing #root element");
createRoot(root).render(<App />);
