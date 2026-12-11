import { ErrorBoundary } from "../components/common/error-boundary.js";

/**
 * Error boundary for widget rendering: a malformed data payload (or a
 * component bug) must never take down the whole transcript, board or pin
 * window. This is the shared boundary primitive pinned to its inline scope —
 * the face is the common `InlineError` (localized title, the error's own
 * message behind it, in-place retry), and every catch lands in the renderer
 * diagnostic ring like any other GUI crash. Wraps the shared registry
 * components everywhere they render.
 */
export class WidgetErrorBoundary extends ErrorBoundary {
	protected override defaultVariant = "inline" as const;
}
