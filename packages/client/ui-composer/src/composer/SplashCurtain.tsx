/**
 * Zero-video procedural comic-poof splash replay curtain (Variant C).
 *
 * Cold startup loading exit now plays the poof reveal directly inside
 * `StartupSplash` when `ready` flips true (so there is never a double splash).
 * This curtain renders the real MusePi `BrandMark` (or the user's configured
 * splash mascot) and stays available on demand via `PLAY_SPLASH_EVENT`
 * (`musepi-play-splash`).
 * - Click / pointerdown or Escape skips immediately without blocking boot/RPC.
 * - Under `motionDisabled()` collapses to a short fade with zero particle nodes.
 */

import { motionDisabled, playPoof, playSpeedline, t } from "@musepi/client-core";
import { markSplashSeen, PLAY_SPLASH_EVENT } from "@musepi/client-core/src/lib/onboarding";
import { readSplashMascot, resolveSplashMascotArt } from "@musepi/client-core/src/lib/splash-mascot";
import { BrandMark } from "@musepi/client-ui-brand/BrandMark";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CompanionArt } from "./CompanionArt";

type SplashPhase = "intro" | "parting" | "leaving";

const SPEEDLINE_AT_MS = 160;
const POOF_PART_AT_MS = 340;
const AUTO_DONE_AT_MS = 880;
const SKIP_FADE_MS = 140;

export function SplashCurtain({ autoPlay = false }: { autoPlay?: boolean } = {}): ReactNode {
	const [active, setActive] = useState<boolean>(autoPlay);
	const [phase, setPhase] = useState<SplashPhase>("intro");
	const [runId, setRunId] = useState(0);
	const markRef = useRef<HTMLDivElement | null>(null);
	const timersRef = useRef<number[]>([]);
	const handlesRef = useRef<Array<{ cancel(): void }>>([]);

	const resolvedMascot = useMemo(
		() => (active ? resolveSplashMascotArt(readSplashMascot()) : { kind: "brand" as const }),
		[active],
	);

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
						borderRadiusPx: 42,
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

	const isBuiltinSphere =
		resolvedMascot.kind === "companion" &&
		resolvedMascot.descriptor.mode === "vector" &&
		resolvedMascot.descriptor.kind === "builtin" &&
		resolvedMascot.descriptor.renderer !== "aora";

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
					{resolvedMascot.kind === "brand" ? (
						<BrandMark />
					) : (
						<CompanionArt
							mood="working"
							state="working"
							art={resolvedMascot.descriptor}
							size={80}
							scale={resolvedMascot.descriptor.mode === "sprite" ? 84 / 118 : undefined}
							gloss={isBuiltinSphere ? true : undefined}
							accessory={isBuiltinSphere ? "headphones" : undefined}
							tier="full"
						/>
					)}
				</div>
				<span className="mp-splash-wordmark">MusePi</span>
			</div>
			<span className="mp-splash-skip">{t("settings.onboardingSplashSkip")}</span>
		</div>
	);
}
