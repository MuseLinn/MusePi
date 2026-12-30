/**
 * The one GUI error-boundary primitive (docs/gui/design.md §Error surfaces).
 *
 * Three scopes, one implementation:
 *  - `page`   — a root crash face (`CrashScreen`): the whole window is gone, so
 *    the face offers reload plus host-supplied shell actions (desktop passes
 *    Export diagnostics / Restart app). It must stay self-contained: no daemon
 *    RPC, no plugin registry — both may be exactly what crashed.
 *  - `region` — one surface of the shell (session column, a page destination,
 *    settings): the rest of the window keeps working, `resetKey` re-arms the
 *    boundary when the surface's identity changes (session switch).
 *  - `inline` — one slot/widget entry: siblings are unaffected, the face is a
 *    compact `InlineError` row with an in-place retry.
 *
 * Every catch is reported through {@link reportGuiError} (console + the
 * renderer diagnostic ring the boot screens export), so a boundary-caught
 * crash is traceable after the fact on the same ring uncaught window
 * errors feed.
 *
 * A custom `fallback` (node or render prop receiving `reset`) replaces the
 * built-in face; the slot host uses this for the chain owner fallback and for
 * the plugin-contributed `error.fallback` face.
 */
import { Reveal } from "@musepi/client-ui-primitives/src/client/Reveal";
import type { ErrorInfo, ReactNode } from "react";
import { Component, Fragment, useState } from "react";
import { t } from "../../i18n/index.js";
import "./error-boundary.css";

/** localStorage ring of uncaught renderer errors (main.tsx writes, the boot
 *  screens read). One key, one writer shape — see {@link reportGuiError}. */
export const GUI_ERROR_LOG_KEY = "musepi-gui-error-log";

/**
 * Record a renderer failure for later diagnosis: console trace plus a bounded
 * ring (100 entries, oldest dropped) in localStorage that survives reloads.
 * Never throws — this runs while the app is already unhealthy.
 */
export function reportGuiError(label: string, detail: string): void {
	console.error(`[gui] ${label}:`, detail);
	try {
		const parsed: unknown = JSON.parse(localStorage.getItem(GUI_ERROR_LOG_KEY) ?? "[]");
		const ring = Array.isArray(parsed) ? parsed.filter((line): line is string => typeof line === "string") : [];
		ring.push(`${new Date().toISOString()} ${label}: ${detail}`);
		while (ring.length > 100) ring.shift();
		localStorage.setItem(GUI_ERROR_LOG_KEY, JSON.stringify(ring));
	} catch {
		// Storage unavailable — the console trace above still stands.
	}
}

/** Full developer-facing text of a caught error: message, stack, component stack. */
export function formatGuiErrorDetails(error: Error, componentStack?: string | null | undefined): string {
	const head = `${error.name}: ${error.message}`;
	const stack = error.stack?.trim();
	const parts = [stack && !stack.startsWith(head) ? `${head}\n${stack}` : (stack ?? head)];
	if (componentStack?.trim()) parts.push(`Component stack:${componentStack.trim()}`);
	return parts.join("\n\n");
}

function copyText(text: string): void {
	try {
		void navigator.clipboard?.writeText(text).catch(() => undefined);
	} catch {
		// Clipboard unavailable (permissions/insecure context): the details
		// stay selectable in the fold, copying is a convenience only.
	}
}

function CopyDetailsButton({ text }: { text: string }): ReactNode {
	const [copied, setCopied] = useState(false);
	return (
		<button
			type="button"
			className="gui-crash-copy"
			onClick={() => {
				copyText(text);
				setCopied(true);
			}}
		>
			{copied ? t("general.guiCrashCopied") : t("general.guiCrashCopyDetails")}
		</button>
	);
}

export interface InlineErrorProps {
	/** Heading line; defaults to the generic inline title. Slot mounts pass
	 *  the contributor's label/id so the face names what failed. */
	title?: string | undefined;
	/** One-line human message (the error's message), shown under the title. */
	message?: string | undefined;
	/** Developer details behind a fold (stack + component stack). */
	details?: string | undefined;
	/** In-place retry: remounts the failed subtree. Omitted for load failures
	 *  with nothing to remount in place. */
	onRetry?: (() => void) | undefined;
	/** Region faces fill their surface instead of hugging one row. */
	region?: boolean | undefined;
	className?: string | undefined;
}

/**
 * The compact crash face for region/inline scopes and slot load failures.
 * Same visual language as the transcript error banner (docs/gui/design.md):
 * a `!` mark, title and message carry the severity, no alarm panel.
 */
export function InlineError({ title, message, details, onRetry, region, className = "" }: InlineErrorProps): ReactNode {
	const [detailsOpen, setDetailsOpen] = useState(false);
	return (
		<div
			className={`gui-inline-error${region ? " gui-inline-error--region" : ""}${className ? ` ${className}` : ""}`}
			role="alert"
		>
			<span className="gui-inline-error-mark" aria-hidden="true" />
			<div className="gui-inline-error-body">
				<div className="gui-inline-error-title">{title ?? t("general.guiInlineErrorTitle")}</div>
				{message ? <div className="gui-inline-error-message">{message}</div> : null}
				{details ? (
					<div className="gui-inline-error-details">
						<button
							type="button"
							className="gui-inline-error-toggle"
							aria-expanded={detailsOpen}
							onClick={() => setDetailsOpen(value => !value)}
						>
							{t("general.guiCrashDetails")}
						</button>
						<CopyDetailsButton text={details} />
						<Reveal open={detailsOpen}>
							<pre>{details}</pre>
						</Reveal>
					</div>
				) : null}
			</div>
			{onRetry ? (
				<button type="button" className="gui-inline-error-retry" onClick={onRetry}>
					{t("general.guiCrashRetry")}
				</button>
			) : null}
		</div>
	);
}

export interface CrashScreenProps {
	error: Error;
	componentStack?: string | undefined;
	/** Extra shell actions under the reload button (desktop: Export
	 *  diagnostics / Restart app). Shell IPC only — never daemon RPC. */
	actions?: ReactNode;
	/** Override the reload action (tests, shells without a page to reload). */
	onReload?: (() => void) | undefined;
}

/** The root crash page. Self-contained by contract: bundled copy and native
 *  reload only, plus whatever shell actions the host passes in. */
export function CrashScreen({ error, componentStack, actions, onReload }: CrashScreenProps): ReactNode {
	const [detailsOpen, setDetailsOpen] = useState(false);
	const details = formatGuiErrorDetails(error, componentStack);
	return (
		<div className="gui-crash-screen" role="alert">
			<div className="gui-crash-card">
				<div className="gui-crash-brand">
					<span className="gui-crash-mark" aria-hidden="true">
						π
					</span>
					{t("settings.musepi")}
				</div>
				<h1 className="gui-crash-title">{t("general.guiCrashTitle")}</h1>
				<p className="gui-crash-description">{t("general.guiCrashDescription")}</p>
				{error.message ? <p className="gui-crash-message">{error.message}</p> : null}
				<div className="gui-crash-actions">
					<button
						type="button"
						className="gui-crash-btn gui-crash-btn--primary"
						onClick={onReload ?? (() => window.location.reload())}
					>
						{t("general.guiCrashRetry")}
					</button>
					{actions}
				</div>
				<div className="gui-crash-details">
					<button
						type="button"
						className="gui-crash-toggle"
						aria-expanded={detailsOpen}
						onClick={() => setDetailsOpen(value => !value)}
					>
						{t("general.guiCrashDetails")}
					</button>
					<CopyDetailsButton text={details} />
					<Reveal open={detailsOpen}>
						<pre>{details}</pre>
					</Reveal>
				</div>
			</div>
		</div>
	);
}

/** What a render-prop fallback receives: the caught error plus the in-place
 *  reset (remount the subtree without reloading the window). */
export interface GuiErrorFallbackInfo {
	error: Error;
	componentStack: string;
	reset: () => void;
}

export type GuiErrorFallback = ReactNode | ((info: GuiErrorFallbackInfo) => ReactNode);

export interface ErrorBoundaryProps {
	children: ReactNode;
	/** Which built-in face renders when no `fallback` is supplied. */
	variant?: "page" | "region" | "inline" | undefined;
	/** Custom face. A node renders as-is; a function receives error + reset. */
	fallback?: GuiErrorFallback | undefined;
	/** When provided, changing it clears a caught error (the surface this
	 *  boundary guards became a different surface — a session switch, a
	 *  recompiled plugin module). Unchanged identity keeps the face up. */
	resetKey?: string | number | null | undefined;
	/** Names the guarded surface in the built-in face title and the report. */
	label?: string | undefined;
	/** Report scope tag (slot name, `session`, `app`, …). */
	scope?: string | undefined;
	pageActions?: ReactNode;
	onError?: ((error: Error, info: ErrorInfo) => void) | undefined;
}

interface ErrorBoundaryState {
	error: Error | null;
	failed: boolean;
	componentStack: string;
	seenResetKey: string | number | null | undefined;
	attempt: number;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
	/** Subclasses (WidgetErrorBoundary) pin their default variant. */
	protected defaultVariant: "page" | "region" | "inline" = "region";

	constructor(props: ErrorBoundaryProps) {
		super(props);
		this.state = { error: null, failed: false, componentStack: "", seenResetKey: props.resetKey, attempt: 0 };
	}

	static getDerivedStateFromProps(
		props: ErrorBoundaryProps,
		state: ErrorBoundaryState,
	): Partial<ErrorBoundaryState> | null {
		if (props.resetKey !== undefined && props.resetKey !== state.seenResetKey) {
			// Healthy subtree: record the new identity without incrementing `attempt`,
			// otherwise switching `resetKey` (e.g. session changes on RegionBoundary)
			// tears down and remounts the entire chat shell on every switch.
			if (!state.failed) return { seenResetKey: props.resetKey };
			return {
				seenResetKey: props.resetKey,
				error: null,
				failed: false,
				componentStack: "",
				attempt: state.attempt + 1,
			};
		}
		return null;
	}

	static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
		return { error: error instanceof Error ? error : new Error(String(error)), failed: true };
	}

	override componentDidCatch(error: Error, info: ErrorInfo): void {
		const caught = error instanceof Error ? error : new Error(String(error));
		this.setState({ componentStack: info.componentStack ?? "" });
		const scope = this.props.scope ?? this.props.variant ?? this.defaultVariant;
		reportGuiError(
			`boundary (${scope}${this.props.label ? ` · ${this.props.label}` : ""})`,
			formatGuiErrorDetails(caught, info.componentStack),
		);
		this.props.onError?.(caught, info);
	}

	reset = (): void => {
		this.setState(state => ({ error: null, failed: false, componentStack: "", attempt: state.attempt + 1 }));
	};

	override render(): ReactNode {
		const { error, failed } = this.state;
		if (!failed || error === null) {
			// Keyed by attempt: a retry remounts the subtree fresh instead of
			// reviving fibers React already tore down.
			return <Fragment key={this.state.attempt}>{this.props.children}</Fragment>;
		}
		const { fallback } = this.props;
		if (typeof fallback === "function") {
			return (fallback as (info: GuiErrorFallbackInfo) => ReactNode)({
				error,
				componentStack: this.state.componentStack,
				reset: this.reset,
			});
		}
		if (fallback !== undefined) return fallback;
		const variant = this.props.variant ?? this.defaultVariant;
		if (variant === "page") {
			return (
				<CrashScreen error={error} componentStack={this.state.componentStack} actions={this.props.pageActions} />
			);
		}
		return (
			<InlineError
				title={this.props.label}
				message={error.message || undefined}
				details={formatGuiErrorDetails(error, this.state.componentStack)}
				onRetry={this.reset}
				region={variant === "region"}
			/>
		);
	}
}
