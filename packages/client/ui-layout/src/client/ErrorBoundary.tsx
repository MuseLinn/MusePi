import { type ErrorBoundaryProps, ErrorBoundary as GuiErrorBoundary } from "@musepi/client-core";
import type { ReactNode } from "react";
import { BootRecoveryActions } from "./StartupSplash";

/**
 * App-level error boundary (sleep/wake freeze fix, 2026-08-20).
 *
 * An uncaught error during a render with NO boundary unmounts the React
 * root — the window keeps showing its last frame, console stays alive, CPU
 * idles, but every click is dead. That is exactly the "主界面卡死无响应"
 * symptom reported after lid-close/wake, where the reconnect restore render
 * can hit data the crashed window never validated. Catch it here and offer
 * a recovery action (full reload → boot → reconnect) instead of a dead page.
 *
 * The face is the shared CrashScreen (client-core): reload + the boot
 * recovery actions (Export diagnostics / Restart app over shell IPC, so
 * they work with the daemon down) + the caught error's details. Every catch
 * is written to the renderer diagnostic ring before the face renders.
 * Region and slot scopes use {@link RegionBoundary} / the slot host's
 * per-entry guard instead of this root page.
 */
export function ErrorBoundary({ children }: { children: ReactNode }): ReactNode {
	return (
		<GuiErrorBoundary variant="page" scope="app" pageActions={<BootRecoveryActions />}>
			{children}
		</GuiErrorBoundary>
	);
}

/** One shell surface's crash boundary (session column, page destinations,
 *  settings): the rest of the window keeps working and the face retries in
 *  place. `resetKey` re-arms it when the surface's identity changes. */
export function RegionBoundary(props: Omit<ErrorBoundaryProps, "variant">): ReactNode {
	return <GuiErrorBoundary variant="region" {...props} />;
}
