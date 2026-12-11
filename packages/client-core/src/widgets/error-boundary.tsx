import type { ReactNode } from "react";
import { ErrorBoundary, type ErrorBoundaryProps } from "../components/common/error-boundary.js";

/**
 * Error boundary for widget rendering: a malformed data payload (or a
 * component bug) must never take down the whole transcript, board or pin
 * window. This is the shared boundary primitive pinned to its inline scope —
 * the face is the common `InlineError` (localized title, the error's own
 * message behind it, in-place retry), and every catch lands in the renderer
 * diagnostic ring like any other GUI crash. Wraps the shared registry
 * components everywhere they render.
 *
 * A function wrapper rather than a subclass: the shared primitive and this
 * module sit on an import cycle through the primitives barrel, and a class
 * `extends` evaluates its base at module init — the cycle left it in the
 * temporal dead zone when this module was the entry point.
 */
export function WidgetErrorBoundary(props: Omit<ErrorBoundaryProps, "variant" | "fallback">): ReactNode {
	return <ErrorBoundary variant="inline" {...props} />;
}
