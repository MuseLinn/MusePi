import { BlurText, motionDisabled, playPoof, playSpeedline, t, ThemeWallpaperLayer } from "@musepi/client-core";
import { PET_CHANGED_EVENT } from "@musepi/client-core/src/lib/companion-events";
import {
	readSplashMascot,
	resolveSplashMascotArt,
	SPLASH_MASCOT_EVENT,
	type SplashMascotValue,
} from "@musepi/client-core/src/lib/splash-mascot";
import { BrandMark } from "@musepi/client-ui-brand/BrandMark";
import { CompanionArt } from "@musepi/client-ui-composer/src/composer/CompanionArt";
import { StatusText } from "@musepi/client-ui-status/client";

export { BrandMark };
import type { CSSProperties, ReactNode } from "react";
import { useEffect, useMemo, useRef, useState } from "react";

/** Boot stage the shell is currently in. Owned by app.tsx boot(); the splash
 *  only names it so a slow start shows WHERE it is stuck rather than a
 *  featureless hold. `compose` covers the post-connect UI-ready gate: the
 *  daemon answered and the shell is mounting its navigation + first screen. */
export type BootPhase = "probe" | "spawn" | "gate" | "connect" | "compose";

/** Default gate for `useSlowBoot` when no per-phase budget applies. A warm
 *  daemon connects in ~150ms, so this never fires on the common path. */
const SLOW_BOOT_MS = 8_000;

/** Three display states, not a binary slow/fast split. `slow` is informational;
 *  only `stalled` may claim the daemon is stuck and offer recovery controls. */
export type BootStatus = "normal" | "slow" | "stalled";

export type BootTimings = {
	/** Budget per phase before the line turns informational. Phases cost
	 *  different amounts of work: spawning a daemon and running the version /
	 *  capability gate are far slower than a port probe or a WS handshake. */
	budgets: Record<BootPhase, number>;
	/** Extra time past a phase budget before that phase is called stalled. */
	stallExtraMs: number;
	/** Whole-boot backstop: a boot that keeps advancing through phases but
	 *  never finishes must still surface recovery eventually. */
	totalStallMs: number;
};

/** Production budgets, overridable in tests via `useBootStatus`'s third arg. */
export const BOOT_TIMINGS: BootTimings = {
	budgets: { probe: 8_000, spawn: 20_000, gate: 15_000, connect: 8_000, compose: 12_000 },
	stallExtraMs: 15_000,
	totalStallMs: 60_000,
};

/** The splash's own stage order — the order a normal launch actually walks
 *  (probe → spawn → connect → gate → compose), independent of the enum order
 *  above because `gate` runs after the socket answered. Each stage owns one
 *  note on the string; the bead only ever moves forward inside one launch. */
export const SPLASH_STAGES: readonly BootPhase[] = ["probe", "spawn", "connect", "gate", "compose"];

/** Note index for a boot phase (0 = first note). Unknown/empty phases sit on
 *  the first note — the splash never invents progress it was not told about. */
export function splashStageIndex(phase: BootPhase | undefined): number {
	if (!phase) return 0;
	const index = SPLASH_STAGES.indexOf(phase);
	return index < 0 ? 0 : index;
}

/** Next bead position for a stage target. Inside one launch the bead only
 *  moves forward (a gate retry re-entering `connect` never slides backwards);
 *  a fresh launch (target 0 / probe) resets it. */
export function advanceSplashStage(previous: number, target: number): number {
	return target <= 0 ? target : Math.max(previous, target);
}

/** Orb hand-off after the shell becomes ready: the booting particle orb
 *  cross-fades into the static brand sphere, and the splash stays mounted
 *  for exactly that long so the hand-off is seen rather than cut. */
export const SPLASH_HANDOFF_MS = 300;

/** Same key main.tsx appends uncaught renderer errors to. Read here at
 *  export time so a broken renderer can hand the trace to the shell even
 *  when the daemon connection never came up. */
const ERROR_LOG_KEY = "musepi-gui-error-log";

const PHASE_KEYS = {
	probe: "general.bootPhaseProbe",
	spawn: "general.bootPhaseSpawn",
	gate: "general.bootPhaseGate",
	connect: "general.bootPhaseConnect",
	compose: "general.bootPhaseCompose",
} as const;

export function bootPhaseLabel(phase: BootPhase): string {
	return t(PHASE_KEYS[phase]);
}

/**
 * Uncaught renderer errors recorded by main.tsx, oldest first. A missing or
 * corrupt ring is an empty history: this runs while the app is already
 * unhealthy, so it must never throw a second failure into the recovery UI.
 */
export function readRendererErrorLog(
	storage: Pick<Storage, "getItem"> | null = typeof localStorage === "undefined" ? null : localStorage,
): string[] {
	if (!storage) return [];
	try {
		const parsed: unknown = JSON.parse(storage.getItem(ERROR_LOG_KEY) ?? "[]");
		if (!Array.isArray(parsed)) return [];
		return parsed.filter((line): line is string => typeof line === "string").slice(-100);
	} catch {
		return [];
	}
}

export type DiagnosticsExportResult = { ok: true; path: string } | { ok: false; error: string };

/** Ask the shell to bundle logs + system info + the renderer error ring.
 *  Resolves the absolute report path the shell actually wrote. */
export async function exportDiagnostics(): Promise<DiagnosticsExportResult> {
	const bridge = window.electronAPI;
	if (!bridge?.diagnosticsExport) return { ok: false, error: t("general.bootDiagnosticsUnavailable") };
	try {
		return await bridge.diagnosticsExport({ errors: readRendererErrorLog() });
	} catch (err) {
		return { ok: false, error: err instanceof Error ? err.message : String(err) };
	}
}

/** Relaunch through the shell's quit path (owned daemon torn down first).
 *  False when there is no Electron shell to ask. */
export async function restartApplication(): Promise<boolean> {
	const bridge = window.electronAPI;
	if (!bridge?.appRestart) return false;
	await bridge.appRestart();
	return true;
}

/**
 * Slow-boot gate: true once `enabled` has stayed set for `delayMs`. A changed
 * `resetKey` (the boot phase) starts a fresh window, and a retry (enabled
 * false → true) does the same. Time spent in one state is never charged to
 * the next one.
 */
export function useSlowBoot(enabled: boolean, delayMs: number = SLOW_BOOT_MS, resetKey?: string): boolean {
	const [slow, setSlow] = useState(false);
	useEffect(() => {
		setSlow(false);
		if (!enabled) return;
		const timer = setTimeout(() => setSlow(true), delayMs);
		return () => clearTimeout(timer);
	}, [enabled, delayMs, resetKey]);
	return slow;
}

/**
 * Per-phase watchdog. Both thresholds restart when the phase changes, so a
 * slow-but-progressing boot never accumulates into a false "daemon stuck".
 * The whole-boot timer is the only phase-independent backstop.
 */
export function useBootStatus(booting: boolean, phase: BootPhase, timings: BootTimings = BOOT_TIMINGS): BootStatus {
	const budget = timings.budgets[phase];
	const slow = useSlowBoot(booting, budget, phase);
	const phaseStalled = useSlowBoot(booting, budget + timings.stallExtraMs, phase);
	const totalStalled = useSlowBoot(booting, timings.totalStallMs);
	return totalStalled || phaseStalled ? "stalled" : slow ? "slow" : "normal";
}

/**
 * Dismissal scheduler for the splash layer. While `settled` is false the
 * splash stays mounted (it may be the boot screen, or the opaque gate over a
 * mounted shell whose first screen is not paint-ready yet). Once `settled`
 * flips true the layer stays for one SPLASH_HANDOFF_MS cross-fade — the
 * hand-off from the particle orb to the static brand sphere — and then
 * unmounts. A boot that restarts (`settled` false again) cancels a pending
 * dismissal immediately.
 */
export function useSplashDismiss(settled: boolean): { mounted: boolean; fading: boolean } {
	const [done, setDone] = useState(false);
	useEffect(() => {
		if (!settled) {
			setDone(false);
			return;
		}
		const timer = setTimeout(() => setDone(true), SPLASH_HANDOFF_MS);
		return () => clearTimeout(timer);
	}, [settled]);
	return { mounted: !settled || !done, fading: settled && !done };
}

/**
 * Recovery controls shared by the splash and the connect-failure page: the
 * same two actions must work before a daemon connection exists, which is
 * why both are shell IPC calls and not daemon RPCs.
 */
export function BootRecoveryActions({
	restartVariant = "primary",
}: {
	restartVariant?: "primary" | "secondary";
} = {}): ReactNode {
	const [busy, setBusy] = useState<"export" | "restart" | null>(null);
	const [status, setStatus] = useState<{ text: string; failed: boolean } | null>(null);

	const runExport = async (): Promise<void> => {
		setBusy("export");
		setStatus(null);
		const result = await exportDiagnostics();
		setBusy(null);
		setStatus(
			result.ok
				? { text: t("general.bootDiagnosticsSaved", { path: result.path }), failed: false }
				: { text: t("general.bootDiagnosticsFailed", { error: result.error }), failed: true },
		);
	};

	const runRestart = async (): Promise<void> => {
		setBusy("restart");
		setStatus(null);
		try {
			if (!(await restartApplication())) {
				setBusy(null);
				setStatus({ text: t("general.bootRestartUnavailable"), failed: true });
				return;
			}
			// The process is exiting; keep the controls disabled until it does.
			setStatus({ text: t("general.bootRestarting"), failed: false });
		} catch (err) {
			// The IPC rejected: the shell is still alive, so re-enable the
			// controls instead of leaving them disabled forever.
			setBusy(null);
			setStatus({
				text: t("general.bootRestartFailed", { error: err instanceof Error ? err.message : String(err) }),
				failed: true,
			});
		}
	};

	return (
		<>
			<button className="gui-btn" type="button" disabled={busy !== null} onClick={() => void runExport()}>
				{t("general.bootExportDiagnostics")}
			</button>
			<button
				className={restartVariant === "primary" ? "gui-btn gui-btn-primary" : "gui-btn"}
				type="button"
				disabled={busy !== null}
				onClick={() => void runRestart()}
			>
				{t("general.bootRestartApp")}
			</button>
			{status && (
				<p className={status.failed ? "gui-error" : "gui-note"} role="status">
					{status.text}
				</p>
			)}
		</>
	);
}

function isMotionReduced(): boolean {
	if (typeof window === "undefined") return false;
	if (document.documentElement.classList.contains("gui-motion-off")) return true;
	try {
		return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
	} catch {
		return false;
	}
}

/** Subscribes to the stored startup splash mascot and companion changes so
 *  switching either updates the splash / Settings preview live. */
export function useSplashMascot(override?: SplashMascotValue): SplashMascotValue {
	const [value, setValue] = useState<SplashMascotValue>(() => override ?? readSplashMascot());
	useEffect(() => {
		if (override !== undefined) {
			setValue(override);
			return;
		}
		const refresh = (): void => setValue(readSplashMascot());
		refresh();
		window.addEventListener(SPLASH_MASCOT_EVENT, refresh);
		window.addEventListener(PET_CHANGED_EVENT, refresh);
		window.addEventListener("storage", refresh);
		return () => {
			window.removeEventListener(SPLASH_MASCOT_EVENT, refresh);
			window.removeEventListener(PET_CHANGED_EVENT, refresh);
			window.removeEventListener("storage", refresh);
		};
	}, [override]);
	return override ?? value;
}

/** Shared splash mascot renderer (used by both StartupSplash and the live
 *  preview inside Settings → 通用). Supports the animated BrandMark, the active
 *  companion, or any explicit pixel / vector / spritesheet companion. */
export function SplashMascotView({
	mascot,
	size = 80,
	paused = false,
}: {
	mascot?: SplashMascotValue;
	size?: number;
	paused?: boolean;
}): ReactNode {
	const value = useSplashMascot(mascot);
	const resolved = useMemo(() => resolveSplashMascotArt(value), [value]);
	const [reduced, setReduced] = useState<boolean>(() => isMotionReduced());
	useEffect(() => {
		setReduced(isMotionReduced());
	}, []);
	if (resolved.kind === "brand") {
		return <BrandMark />;
	}
	const descriptor = resolved.descriptor;
	const isBuiltinSphere =
		descriptor.mode === "vector" && descriptor.kind === "builtin" && descriptor.renderer !== "aora";
	const spriteScale = size / 118;
	return (
		<CompanionArt
			mood={paused ? "rest" : "working"}
			state={paused ? "idle" : "working"}
			art={descriptor}
			size={Math.round(size * 0.94)}
			scale={descriptor.mode === "sprite" ? spriteScale : undefined}
			frozen={paused || reduced}
			gloss={isBuiltinSphere ? true : undefined}
			accessory={isBuiltinSphere ? "headphones" : undefined}
			tier="full"
		/>
	);
}

/**
 * MusePi's own startup score.
 *
 * Under the wordmark runs one fine string carrying a single gold bead and five
 * small notes — the real boot stages in launch order. The bead comes to rest
 * on the note for the stage being worked on (never a percentage or a ring);
 * moving to another stage is a continuous glide that only ever travels
 * forward, so a daemon retry or a late phase callback can never read as
 * rewinding progress. While the stage is pending the bead breathes to show
 * the wait is alive; `stalled` stills it and offers the recovery controls.
 * `ready` hands the particle orb off to the brand sphere as the layer fades.
 */
export function StartupSplash({
	phase,
	status,
	slow = false,
	ready = false,
	mascot,
}: {
	phase?: BootPhase;
	/** Three-level status from `useBootStatus`. */
	status?: BootStatus;
	/** Compatibility alias: the boolean view maps to `stalled`. */
	slow?: boolean;
	ready?: boolean;
	/** Optional override for previews/tests; defaults to localStorage preference. */
	mascot?: SplashMascotValue;
} = {}): ReactNode {
	const level: BootStatus = status ?? (slow ? "stalled" : "normal");
	const targetStage = phase ? splashStageIndex(phase) : 0;
	// `stage` is the note the bead rests on. It starts at the phase the splash
	// mounted with and advances monotonically inside one launch; a fresh launch
	// (phase back to probe/empty) resets it.
	const [stage, setStage] = useState(targetStage);
	useEffect(() => {
		setStage(previous => advanceSplashStage(previous, targetStage));
	}, [targetStage]);
	const orbSphereRef = useRef<HTMLDivElement | null>(null);
	const poofHandlesRef = useRef<Array<{ cancel(): void }>>([]);
	const poofFiredRef = useRef(false);
	useEffect(() => {
		if (!ready) {
			poofFiredRef.current = false;
			for (const handle of poofHandlesRef.current) {
				try {
					handle.cancel();
				} catch {
					// already settled
				}
			}
			poofHandlesRef.current = [];
			return;
		}
		if (poofFiredRef.current || motionDisabled()) return;
		const orb = orbSphereRef.current;
		if (!orb) return;
		poofFiredRef.current = true;
		// Billow over the revealed workbench on every cold startup hand-off:
		// do NOT cancel on unmount so the cloud completes naturally after the
		// splash cross-fades out at SPLASH_HANDOFF_MS.
		poofHandlesRef.current = [
			playSpeedline(orb, {
				scale: 1.5,
				durationMs: 300,
				borderRadiusPx: 40,
				zIndex: 1318,
			}),
			playPoof(orb, {
				mode: "vanish",
				variant: "poof-dense",
				scale: 1.65,
				durationMs: 440,
				zIndex: 1320,
			}),
		];
	}, [ready]);
	const notice =
		level === "slow" ? t("general.bootPhaseSlow") : level === "stalled" ? t("general.bootTakingLongerThan") : null;
	const state = ready ? "ready" : level === "stalled" ? "stalled" : level === "slow" ? "slow" : "booting";
	const beadPosition = `${(stage / (SPLASH_STAGES.length - 1)) * 100}%`;
	return (
		<div
			className="gui-splash"
			data-splash-phase={phase ?? ""}
			data-splash-stage={stage}
			data-splash-state={state}
			style={{ background: "var(--bg)", isolation: "isolate" }}
		>
			<ThemeWallpaperLayer surface="home" />
			<div className="gui-splash-inner" style={{ position: "relative", zIndex: 2 }}>
				{/* Render the animated mascot (BrandMark by default, or active/picked
				 *  companion) framed by a compositor-only halo & rotating arc. */}
				<div className={`gui-splash-orb${ready ? " gui-splash-orb--ready" : ""}`}>
					<div className="gui-splash-orb-halo" aria-hidden="true" />
					<div className="gui-splash-orb-ring" aria-hidden="true" />
					<div ref={orbSphereRef} className="gui-splash-orb-sphere">
						<SplashMascotView mascot={mascot} size={80} paused={level === "stalled"} />
					</div>
				</div>
				<BlurText text="MusePi" className="gui-splash-wordmark" stepMs={55} />
				{/* The string: one hairline track, a gold trail that grows with the
				 *  reached notes, and the bead that rests on the current stage. All
				 *  motion is finite or transition-driven (the splash can outlive its
				 *  intro). Decorative for AT — the status line below names the stage. */}
				<div
					className="gui-splash-string"
					aria-hidden="true"
					style={{ "--gui-splash-pos": beadPosition } as CSSProperties}
				>
					<div className="gui-splash-string-track">
						<span className="gui-splash-string-trail" />
						{SPLASH_STAGES.map((key, index) => (
							<span
								key={key}
								className={`gui-splash-string-note${index <= stage ? " gui-splash-string-note--reached" : ""}`}
								data-note={key}
								style={
									{ "--gui-splash-note": `${(index / (SPLASH_STAGES.length - 1)) * 100}%` } as CSSProperties
								}
							/>
						))}
						<span className="gui-splash-string-bead" />
					</div>
				</div>
				{/* Native indeterminate progress stays for assistive tech: no
				 *  `value`, so it never claims a percentage. */}
				<progress className="gui-splash-progress-native" aria-label={t("settings.loading")} />
				{/* Both lines are fixed status slots: phase → phase and notice →
				 *  notice cross-fade in place, never a hard text swap or a jump. */}
				<div className="gui-splash-status">
					<StatusText className="gui-note" text={phase ? bootPhaseLabel(phase) : null} />
					<StatusText className={`gui-note${level === "stalled" ? " gui-error" : ""}`} text={notice} />
				</div>
				{level === "stalled" && (
					<div className="gui-splash-recovery">
						<BootRecoveryActions />
					</div>
				)}
			</div>
		</div>
	);
}
