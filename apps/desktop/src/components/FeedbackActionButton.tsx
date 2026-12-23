/**
 * FeedbackActionButton — standard action button with built-in idle / loading /
 * success / error state machine and MorphIcon spring transitions.
 *
 * Use for any verifiable or transient action (connection test, copy, verify,
 * sync) so buttons never silently trigger without tactile visual feedback.
 */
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
	successIcon?: MorphIconSource;
	errorIcon?: MorphIconSource;
	disabled?: boolean;
	resetMs?: number;
	className?: string;
	title?: string;
	dataAttrs?: Record<`data-${string}`, string>;
	onAction: () => Promise<ActionFeedbackResult | boolean | void> | ActionFeedbackResult | boolean | void;
	onResult?: (phase: "success" | "error", message?: string) => void;
}

export function FeedbackActionButton({
	idleLabel,
	loadingLabel = "处理中…",
	successLabel = "已完成",
	errorLabel = "失败",
	idleIcon,
	successIcon = CheckIconData,
	errorIcon = TriangleAlertIconData,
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

	return (
		<button
			type="button"
			className={`gui-btn gui-feedback-btn${phase !== "idle" ? ` gui-feedback-btn--${phase}` : ""}${className ? ` ${className}` : ""}`}
			disabled={disabled || phase === "loading"}
			title={title}
			aria-busy={phase === "loading"}
			{...dataAttrs}
			onClick={() => void handleClick()}
		>
			<MorphIcon
				icon={icon}
				size={14}
				spring="snappy"
				reducedMotion="user"
				className={`h-3.5 w-3.5 shrink-0${phase === "loading" ? " animate-spin" : ""}`}
			/>
			<span>{label}</span>
		</button>
	);
}
