/**
 * Zero-video procedural cold-start splash curtain (Variant C: comic poof reveal).
 *
 * Reuses `@musepi/client-core`'s `playSpeedline` and `playPoof` primitives so
 * the opening reveal shares the exact visual vocabulary as message landing:
 * - Plays once per `SPLASH_VERSION` (returning launches skip straight to work).
 * - Replayable anytime via `window.dispatchEvent(new CustomEvent(PLAY_SPLASH_EVENT))`.
 * - Click / pointerdown or Escape skips immediately without blocking boot/RPC.
 * - Under `motionDisabled()` collapses to a short fade with zero particle nodes.
 */

import { motionDisabled, playPoof, playSpeedline, t } from "@musepi/client-core";
import { markSplashSeen, PLAY_SPLASH_EVENT, splashPending } from "@musepi/client-core/src/lib/onboarding";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";

type SplashPhase = "intro" | "parting" | "leaving";

const SPEEDLINE_AT_MS = 160;
const POOF_PART_AT_MS = 340;
const AUTO_DONE_AT_MS = 880;
const SKIP_FADE_MS = 140;

export function SplashCurtain({ autoPlay }: { autoPlay?: boolean } = {}): ReactNode {
	const [active, setActive] = useState<boolean>(() => autoPlay ?? splashPending());
	const [phase, setPhase] = useState<SplashPhase>("intro");
	const [runId, setRunId] = useState(0);
	const markRef = useRef<HTMLDivElement | null>(null);
	const timersRef = useRef<number[]>([]);
	const handlesRef = useRef<Array<{ cancel(): void }>>([]);

	const clearScheduled = useCallback((): void => {
		for (const id of timersRef.current) window.clearTimeout(id);
		timersRef.current = [];
		for (const handle of handlesRef.current) {
			try {
				handle.cancel();
			} catch {
				// ignore already-settled handles
			}
		}
		handlesRef.current = [];
	}, []);

	const dismiss = useCallback((): void => {
		clearScheduled();
		markSplashSeen();
		setPhase("leaving");
		timersRef.current.push(
			window.setTimeout(() => {
				setActive(false);
				setPhase("intro");
			}, SKIP_FADE_MS),
		);
	}, [clearScheduled]);

	useEffect(() => {
		const onReplay = (): void => {
			clearScheduled();
			setPhase("intro");
			setActive(true);
			setRunId(n => n + 1);
		};
		window.addEventListener(PLAY_SPLASH_EVENT, onReplay);
		return () => window.removeEventListener(PLAY_SPLASH_EVENT, onReplay);
	}, [clearScheduled]);

	useEffect(() => {
		if (!active) return;
		clearScheduled();
		setPhase("intro");

		if (motionDisabled()) {
			markSplashSeen();
			setPhase("leaving");
			timersRef.current.push(
				window.setTimeout(() => {
					setActive(false);
					setPhase("intro");
				}, SKIP_FADE_MS),
			);
			return () => clearScheduled();
		}

		timersRef.current.push(
			window.setTimeout(() => {
				const mark = markRef.current;
				if (!mark) return;
				handlesRef.current.push(
					playSpeedline(mark, {
						scale: 1.55,
						durationMs: 360,
						borderRadiusPx: 22,
						zIndex: 1318,
					}),
				);
			}, SPEEDLINE_AT_MS),
		);

		timersRef.current.push(
			window.setTimeout(() => {
				const mark = markRef.current;
				if (mark) {
					handlesRef.current.push(
						playPoof(mark, {
							mode: "vanish",
							variant: "poof-dense",
							scale: 1.65,
							durationMs: 480,
							zIndex: 1320,
						}),
					);
				}
				setPhase("parting");
			}, POOF_PART_AT_MS),
		);

		timersRef.current.push(
			window.setTimeout(() => {
				markSplashSeen();
				setActive(false);
				setPhase("intro");
			}, AUTO_DONE_AT_MS),
		);

		return () => clearScheduled();
	}, [active, runId, clearScheduled]);

	useEffect(() => {
		if (!active) return;
		const onKey = (event: KeyboardEvent): void => {
			if (event.key === "Escape") {
				event.stopPropagation();
				event.stopImmediatePropagation();
				dismiss();
			}
		};
		document.addEventListener("keydown", onKey, true);
		return () => document.removeEventListener("keydown", onKey, true);
	}, [active, dismiss]);

	if (!active) return null;

	return (
		<div
			className="mp-splash-curtain"
			data-splash-curtain="true"
			data-phase={phase}
			aria-label={t("settings.onboardingSplashSkip")}
			onPointerDown={dismiss}
		>
			<div className="mp-splash-emblem">
				<div ref={markRef} className="mp-splash-mark" aria-hidden="true">
					π
				</div>
				<span className="mp-splash-wordmark">MusePi</span>
			</div>
			<span className="mp-splash-skip">{t("settings.onboardingSplashSkip")}</span>
		</div>
	);
}
