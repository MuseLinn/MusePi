/**
 * FeedbackActionButton — standard action button with built-in idle / loading /
 * success / error state machine and MorphIcon spring transitions.
 *
 * Built on `@musepi/client-ui-primitives`'s `Button` so every feedback button
 * inherits locked 14px icon slots, single-line labels, and pointer-tracking
 * edge glow on secondary surfaces.
 */
import { Button, type ButtonSize, type ButtonVariant } from "@musepi/client-ui-primitives";
import {
	Check as CheckIconData,
	LoaderCircle as LoaderCircleIconData,
	TriangleAlert as TriangleAlertIconData,
} from "lucide";
import { MorphIcon } from "morphicons/react";
import { type ComponentProps, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { triggerSensoryFeedback } from "../lib/visual-effects";

type MorphIconSource = ComponentProps<typeof MorphIcon>["icon"];

type ActionFeedbackPhase = "idle" | "loading" | "success" | "error";

interface ActionFeedbackResult {
	ok: boolean;
	message?: string;
}

export interface FeedbackActionButtonProps {
	idleLabel: string;
	loadingLabel?: string;
	successLabel?: string;
	errorLabel?: string;
	idleIcon: MorphIconSource;
	/** Optional custom leading node rendered only during `idle` (e.g. a bot avatar). */
	idleNode?: Exclude<ReactNode, string | number>;
	successIcon?: MorphIconSource;
	errorIcon?: MorphIconSource;
	variant?: ButtonVariant;
	size?: ButtonSize;
	disabled?: boolean;
	resetMs?: number;
	className?: string;
	title?: string;
	dataAttrs?: Record<`data-${string}`, string>;
	onAction: () => Promise<ActionFeedbackResult | boolean | void> | ActionFeedbackResult | boolean | void;
	onResult?: (phase: "success" | "error", message?: string) => void;
}

function inferVariantFromClassName(className: string): ButtonVariant {
	if (/\bgui-btn(?:-primary|--primary)\b/.test(className)) return "primary";
	if (/\bgui-btn(?:-ghost|--ghost)\b/.test(className)) return "ghost";
	if (/\bgui-btn(?:-danger|--danger)\b/.test(className)) return "danger";
	return "secondary";
}

function inferSizeFromClassName(className: string): ButtonSize {
	if (/\bgui-btn--small\b/.test(className)) return "xs";
	if (/\bgui-btn--sm\b/.test(className)) return "sm";
	return "md";
}

function stripLegacyButtonClasses(className: string): string {
	return className
		.split(/\s+/)
		.filter(
			token =>
				token &&
				token !== "gui-btn" &&
				token !== "gui-btn-primary" &&
				token !== "gui-btn--primary" &&
				token !== "gui-btn-ghost" &&
				token !== "gui-btn--ghost" &&
				token !== "gui-btn--danger" &&
				token !== "gui-btn--sm" &&
				token !== "gui-btn--small",
		)
		.join(" ");
}

export function FeedbackActionButton({
	idleLabel,
	loadingLabel = "处理中…",
	successLabel = "已完成",
	errorLabel = "失败",
	idleIcon,
	idleNode,
	successIcon = CheckIconData,
	errorIcon = TriangleAlertIconData,
	variant,
	size,
	disabled = false,
	resetMs = 2600,
	className = "",
	title,
	dataAttrs,
	onAction,
	onResult,
}: FeedbackActionButtonProps): ReactNode {
	const [phase, setPhase] = useState<ActionFeedbackPhase>("idle");
	const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const mountedRef = useRef(true);

	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
			if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
		};
	}, []);

	const scheduleReset = useCallback(() => {
		if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
		if (resetMs <= 0) return;
		resetTimerRef.current = setTimeout(() => {
			if (mountedRef.current) setPhase("idle");
		}, resetMs);
	}, [resetMs]);

	const handleClick = useCallback(async () => {
		if (disabled || phase === "loading") return;
		if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
		setPhase("loading");
		try {
			const res = await onAction();
			if (!mountedRef.current) return;
			const ok = typeof res === "boolean" ? res : res && typeof res === "object" ? res.ok : true;
			const message = res && typeof res === "object" ? res.message : undefined;
			const next: "success" | "error" = ok ? "success" : "error";
			setPhase(next);
			triggerSensoryFeedback(ok ? "complete" : "error");
			onResult?.(next, message);
			scheduleReset();
		} catch (err) {
			if (!mountedRef.current) return;
			const message = err instanceof Error ? err.message : String(err);
			setPhase("error");
			triggerSensoryFeedback("error");
			onResult?.("error", message);
			scheduleReset();
		}
	}, [disabled, phase, onAction, onResult, scheduleReset]);

	const icon =
		phase === "loading"
			? LoaderCircleIconData
			: phase === "success"
				? successIcon
				: phase === "error"
					? errorIcon
					: idleIcon;
	const label =
		phase === "loading"
			? loadingLabel
			: phase === "success"
				? successLabel
				: phase === "error"
					? errorLabel
					: idleLabel;

	const resolvedVariant = variant ?? inferVariantFromClassName(className);
	const resolvedSize = size ?? inferSizeFromClassName(className);
	const extraClass = stripLegacyButtonClasses(className);

	return (
		<Button
			variant={resolvedVariant}
			size={resolvedSize}
			className={`gui-feedback-btn${phase !== "idle" ? ` gui-feedback-btn--${phase}` : ""}${extraClass ? ` ${extraClass}` : ""}`}
			disabled={disabled || phase === "loading"}
			title={title}
			aria-busy={phase === "loading"}
			leadingIcon={
				phase === "idle" && idleNode !== undefined ? (
					idleNode
				) : (
					<MorphIcon
						icon={icon}
						size={14}
						spring="snappy"
						reducedMotion="user"
						className={phase === "loading" ? "animate-spin" : undefined}
					/>
				)
			}
			{...dataAttrs}
			onClick={() => void handleClick()}
		>
			{label}
		</Button>
	);
}
