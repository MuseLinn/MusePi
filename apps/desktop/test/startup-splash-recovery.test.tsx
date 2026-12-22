import "./happy-dom-shim"; // MUST be first: the component graph defines DOM-bound modules at evaluation time.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { getLocaleSnapshot, setLocale, t } from "@musepi/client-core";
import {
	advanceSplashStage,
	BOOT_TIMINGS,
	type BootPhase,
	BootRecoveryActions,
	type BootStatus,
	type BootTimings,
	bootPhaseLabel,
	exportDiagnostics,
	readRendererErrorLog,
	restartApplication,
	SPLASH_HANDOFF_MS,
	SPLASH_STAGES,
	StartupSplash,
	splashStageIndex,
	useBootStatus,
	useSlowBoot,
	useSplashDismiss,
} from "@musepi/client-ui-layout/src/client/StartupSplash";
import { StatusText } from "@musepi/client-ui-status/client";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";

const ERROR_LOG_KEY = "musepi-gui-error-log";
const PHASES: BootPhase[] = ["probe", "spawn", "gate", "connect", "compose"];

const originalLocale = getLocaleSnapshot();
setLocale("en-US");
afterAll(() => setLocale(originalLocale === "zh-CN" ? "zh-CN" : "en-US"));

type ElectronBridge = NonNullable<Window["electronAPI"]>;

/** Install a partial bridge; the real one is only present inside the shell. */
function installBridge(partial: Partial<ElectronBridge>): void {
	(window as unknown as { electronAPI?: Partial<ElectronBridge> }).electronAPI = partial;
}

function fakeStorage(raw: string | null): Pick<Storage, "getItem"> {
	return { getItem: () => raw };
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
	// Every timing assertion below advances a fake clock. Wall-clock sleeps let a
	// loaded scheduler overshoot a budget and read a healthy boot as stalled —
	// the flake two workers hit — so time only moves when a test says so.
	vi.useFakeTimers();
	localStorage.removeItem(ERROR_LOG_KEY);
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
});

afterEach(() => {
	act(() => root.unmount());
	host.remove();
	delete (window as unknown as { electronAPI?: Partial<ElectronBridge> }).electronAPI;
	vi.useRealTimers();
});

/** Advance the fake clock inside `act`, so the timers' state updates flush as
 *  part of the same React batch instead of landing between assertions. */
async function tick(ms: number): Promise<void> {
	await act(async () => {
		vi.advanceTimersByTime(ms);
	});
}

describe("startup splash stages", () => {
	it("gives every boot stage its own label and shows the current one", () => {
		const labels = PHASES.map(phase => bootPhaseLabel(phase));
		expect(new Set(labels).size).toBe(PHASES.length);

		const html = renderToStaticMarkup(<StartupSplash phase="spawn" />);
		expect(html).toContain(labels[PHASES.indexOf("spawn")]);
		expect(html).toContain('role="status"');
	});

	it("stays brand-only before the slow-start gate opens", () => {
		const html = renderToStaticMarkup(<StartupSplash phase="probe" />);
		expect(html).not.toContain("gui-btn");
		expect(html).toContain("<progress");
	});

	it("offers both recovery actions once the start is slow", () => {
		const html = renderToStaticMarkup(<StartupSplash phase="gate" slow />);
		expect(html).toContain(t("general.bootTakingLongerThan"));
		expect(html).toContain(t("general.bootExportDiagnostics"));
		expect(html).toContain(t("general.bootRestartApp"));
		expect(html.match(/<button/g)?.length).toBe(2);
	});

	it("slow is informational: no stuck claim, no recovery controls", () => {
		const html = renderToStaticMarkup(<StartupSplash phase="gate" status="slow" />);
		expect(html).toContain(t("general.bootPhaseSlow"));
		expect(html).not.toContain(t("general.bootTakingLongerThan"));
		expect(html).not.toContain("gui-btn");
	});

	it("reserves the stuck claim and recovery controls for stalled", () => {
		const html = renderToStaticMarkup(<StartupSplash phase="gate" status="stalled" />);
		expect(html).toContain(t("general.bootTakingLongerThan"));
		expect(html).toContain("gui-error");
		expect(html.match(/<button/g)?.length).toBe(2);
	});

	it("keeps both status lines in fixed slots even when there is no notice", () => {
		const html = renderToStaticMarkup(<StartupSplash phase="probe" />);
		expect(html.match(/gui-status-text-stack/g)?.length).toBe(2);
		expect(html).toContain('role="status"');
	});

	it("maps the launch-order stages to string notes, including the compose gate", () => {
		expect([...SPLASH_STAGES]).toEqual(["probe", "spawn", "connect", "gate", "compose"]);
		expect(SPLASH_STAGES.map(phase => splashStageIndex(phase))).toEqual([0, 1, 2, 3, 4]);
		// Unknown / absent phases sit on the first note — no invented progress.
		expect(splashStageIndex(undefined)).toBe(0);
		expect(splashStageIndex("nope" as BootPhase)).toBe(0);
	});

	it("advances the bead forward only, and resets for a fresh launch", () => {
		expect(advanceSplashStage(0, 1)).toBe(1);
		expect(advanceSplashStage(2, 1)).toBe(2); // gate retry re-entering connect never rewinds
		expect(advanceSplashStage(3, 4)).toBe(4);
		expect(advanceSplashStage(4, 0)).toBe(0); // phase back to probe = new launch
	});

	it("renders one note per real stage and marks the reached ones", () => {
		const html = renderToStaticMarkup(<StartupSplash phase="gate" />);
		expect(html.match(/gui-splash-string-note(?!-)/g)?.length).toBe(SPLASH_STAGES.length);
		expect(html.match(/gui-splash-string-note--reached/g)?.length).toBe(4);
		expect(html).toContain('data-note="probe"');
		expect(html).toContain('data-note="compose"');
		expect(html).toContain('data-splash-phase="gate"');
		expect(html).toContain('data-splash-stage="3"');
		expect(html).toContain('data-splash-state="booting"');
		expect(html).toContain("--gui-splash-pos:75%");
	});

	it("never paints a fake percentage: the native progress is indeterminate and the string is stage-addressed", () => {
		const html = renderToStaticMarkup(<StartupSplash phase="compose" status="slow" />);
		// No value attribute — the hidden native progress stays indeterminate.
		expect(/<progress[^>]*\svalue=/.test(html)).toBe(false);
		expect(html).not.toContain("aria-valuenow");
		expect(html).not.toContain("%</");
		expect(html).toContain('data-splash-stage="4"');
		expect(html).toContain('data-splash-state="slow"');
		expect(html.match(/gui-splash-string-note--reached/g)?.length).toBe(5);
	});

	it("publishes the state the visuals key on (booting / slow / stalled / ready)", () => {
		expect(renderToStaticMarkup(<StartupSplash phase="probe" />)).toContain('data-splash-state="booting"');
		expect(renderToStaticMarkup(<StartupSplash phase="probe" status="slow" />)).toContain('data-splash-state="slow"');
		expect(renderToStaticMarkup(<StartupSplash phase="probe" status="stalled" />)).toContain(
			'data-splash-state="stalled"',
		);
		expect(renderToStaticMarkup(<StartupSplash phase="compose" ready />)).toContain('data-splash-state="ready"');
	});

	it("offers recovery for a stalled compose gate with the same two actions", () => {
		const html = renderToStaticMarkup(<StartupSplash phase="compose" status="stalled" />);
		expect(html).toContain(t("general.bootPhaseCompose"));
		expect(html).toContain(t("general.bootTakingLongerThan"));
		expect(html).toContain(t("general.bootExportDiagnostics"));
		expect(html).toContain(t("general.bootRestartApp"));
		expect(html.match(/<button/g)?.length).toBe(2);
	});
});

describe("useSlowBoot", () => {
	function Probe({ enabled, delayMs, resetKey }: { enabled: boolean; delayMs: number; resetKey?: string }) {
		const slow = useSlowBoot(enabled, delayMs, resetKey);
		return <span data-slow={slow ? "1" : "0"} />;
	}

	const slowFlag = (): string | null => host.querySelector("[data-slow]")?.getAttribute("data-slow") ?? null;

	it("flips only after the delay and resets when the boot ends", async () => {
		act(() => root.render(<Probe enabled delayMs={30} />));
		expect(slowFlag()).toBe("0");

		await tick(60);
		expect(slowFlag()).toBe("1");

		act(() => root.render(<Probe enabled={false} delayMs={30} />));
		expect(slowFlag()).toBe("0");
	});

	it("restarts the window when a new boot begins", async () => {
		act(() => root.render(<Probe enabled delayMs={40} />));
		await tick(60);
		expect(slowFlag()).toBe("1");

		act(() => root.render(<Probe enabled={false} delayMs={40} />));
		act(() => root.render(<Probe enabled delayMs={40} />));
		expect(slowFlag()).toBe("0");

		await tick(60);
		expect(slowFlag()).toBe("1");
	});

	it("restarts on a phase change even when the delay is unchanged", async () => {
		act(() => root.render(<Probe enabled delayMs={40} resetKey="gate" />));
		await tick(60);
		expect(slowFlag()).toBe("1");

		act(() => root.render(<Probe enabled delayMs={40} resetKey="connect" />));
		expect(slowFlag()).toBe("0");
		await tick(60);
		expect(slowFlag()).toBe("1");
	});
});

describe("useSplashDismiss", () => {
	function Probe({ settled }: { settled: boolean }) {
		const dismiss = useSplashDismiss(settled);
		return <span data-mounted={dismiss.mounted ? "1" : "0"} data-fading={dismiss.fading ? "1" : "0"} />;
	}
	const state = () => ({
		mounted: host.querySelector("[data-mounted]")?.getAttribute("data-mounted") ?? null,
		fading: host.querySelector("[data-fading]")?.getAttribute("data-fading") ?? null,
	});

	it("keeps the layer through one hand-off window after settling, then unmounts", async () => {
		act(() => root.render(<Probe settled={false} />));
		expect(state()).toEqual({ mounted: "1", fading: "0" });

		act(() => root.render(<Probe settled />));
		expect(state()).toEqual({ mounted: "1", fading: "1" });
		await tick(SPLASH_HANDOFF_MS - 1);
		expect(state()).toEqual({ mounted: "1", fading: "1" });
		await tick(1);
		expect(state()).toEqual({ mounted: "0", fading: "0" });
	});

	it("cancels a pending dismissal as soon as the boot restarts", async () => {
		act(() => root.render(<Probe settled={false} />));
		act(() => root.render(<Probe settled />));
		await tick(120);
		expect(state()).toEqual({ mounted: "1", fading: "1" });
		act(() => root.render(<Probe settled={false} />));
		expect(state()).toEqual({ mounted: "1", fading: "0" });
		await tick(SPLASH_HANDOFF_MS + 50);
		expect(state()).toEqual({ mounted: "1", fading: "0" });
	});
});

/** Small budgets keep the watchdog tests sub-second; production values are
 *  pinned separately so a test cannot silently redefine the real behaviour.
 *  `stallExtraMs` (40) is more than twice a phase advance (20), so the margins
 *  hold exactly rather than approximately — the fake clock makes them exact. */
const FAST_TIMINGS: BootTimings = {
	budgets: { probe: 30, spawn: 30, gate: 30, connect: 30, compose: 30 },
	stallExtraMs: 40,
	totalStallMs: 5_000,
};

describe("useBootStatus", () => {
	function Probe({ booting, phase }: { booting: boolean; phase: BootPhase }) {
		const status: BootStatus = useBootStatus(booting, phase, FAST_TIMINGS);
		return <span data-status={status} />;
	}

	const status = (): string | null => host.querySelector("[data-status]")?.getAttribute("data-status") ?? null;

	it("gives costly phases a longer budget than quick ones", () => {
		expect(BOOT_TIMINGS.budgets.gate).toBeGreaterThan(BOOT_TIMINGS.budgets.connect);
		expect(BOOT_TIMINGS.budgets.spawn).toBeGreaterThan(BOOT_TIMINGS.budgets.probe);
		expect(BOOT_TIMINGS.budgets.compose).toBeGreaterThan(BOOT_TIMINGS.budgets.probe);
		expect(BOOT_TIMINGS.totalStallMs).toBeGreaterThan(BOOT_TIMINGS.stallExtraMs);
	});

	it("runs the same slow → stalled escalation on the compose gate", async () => {
		act(() => root.render(<Probe booting phase="compose" />));
		expect(status()).toBe("normal");
		await tick(45);
		expect(status()).toBe("slow");
		await tick(50);
		expect(status()).toBe("stalled");
		// Handing off / leaving the gate clears the status at once.
		act(() => root.render(<Probe booting={false} phase="compose" />));
		expect(status()).toBe("normal");
	});

	it("starts a fresh window on every phase change", async () => {
		act(() => root.render(<Probe booting phase="gate" />));
		expect(status()).toBe("normal");
		await tick(45);
		expect(status()).toBe("slow");

		act(() => root.render(<Probe booting phase="connect" />));
		expect(status()).toBe("normal");
		await tick(45);
		expect(status()).toBe("slow");
	});

	it("never calls a progressing boot stalled", async () => {
		// Each phase gets exactly the 20ms a healthy advance takes. With the clock
		// injected this is deterministic: the stall timer (budget + 40ms = 70ms)
		// is never reached, so a progressing boot cannot read as stalled even on
		// a loaded machine.
		const phases: BootPhase[] = ["probe", "connect", "gate", "connect", "spawn", "connect"];
		act(() => root.render(<Probe booting phase="probe" />));
		for (const phase of phases) {
			act(() => root.render(<Probe booting phase={phase} />));
			await tick(20);
			expect(status()).not.toBe("stalled");
		}
	});

	it("escalates only when one phase stops advancing", async () => {
		act(() => root.render(<Probe booting phase="gate" />));
		await tick(90);
		expect(status()).toBe("stalled");
	});

	it("clears a stalled status as soon as the boot ends", async () => {
		act(() => root.render(<Probe booting phase="gate" />));
		await tick(90);
		expect(status()).toBe("stalled");
		act(() => root.render(<Probe booting={false} phase="gate" />));
		expect(status()).toBe("normal");
	});
});

describe("StatusText", () => {
	it("renders one accessible status line and no leaving layer on first paint", () => {
		const html = renderToStaticMarkup(<StatusText text="Checking…" />);
		expect(html).toContain('role="status"');
		expect(html).toContain('aria-live="polite"');
		expect(html).toContain("gui-status-text-current");
		expect(html).not.toContain("gui-status-text-leaving");
	});

	it("cross-fades the outgoing copy and retires it on animationend", async () => {
		act(() => root.render(<StatusText text="first" />));
		act(() => root.render(<StatusText text="second" />));

		const leaving = host.querySelector(".gui-status-text-leaving");
		expect(leaving?.getAttribute("data-text")).toBe("first");
		expect(leaving?.getAttribute("aria-hidden")).toBe("true");
		expect(host.querySelector(".gui-status-text-current")?.textContent).toBe("second");

		await act(async () => {
			host.querySelector(".gui-status-text-leaving")?.dispatchEvent(new Event("animationend", { bubbles: true }));
		});
		expect(host.querySelector(".gui-status-text-leaving") === null).toBe(true);
	});

	it("swaps instantly under gui-motion-off", () => {
		document.documentElement.classList.add("gui-motion-off");
		try {
			act(() => root.render(<StatusText text="first" />));
			act(() => root.render(<StatusText text="second" />));
			expect(host.querySelector(".gui-status-text-leaving") === null).toBe(true);
			expect(host.querySelector(".gui-status-text-current")?.textContent).toBe("second");
		} finally {
			document.documentElement.classList.remove("gui-motion-off");
		}
	});

	it("clears the line when text becomes null", () => {
		act(() => root.render(<StatusText text="notice" />));
		act(() => root.render(<StatusText text={null} />));
		expect(host.querySelector(".gui-status-text-current") === null).toBe(true);
		expect(host.querySelector(".gui-status-text-leaving")?.getAttribute("data-text")).toBe("notice");
	});
});

describe("renderer error ring", () => {
	it("treats missing, corrupt, and non-array storage as an empty history", () => {
		expect(readRendererErrorLog(fakeStorage(null))).toEqual([]);
		expect(readRendererErrorLog(fakeStorage("{not json"))).toEqual([]);
		expect(readRendererErrorLog(fakeStorage('{"a":1}'))).toEqual([]);
		expect(readRendererErrorLog(null)).toEqual([]);
	});

	it("keeps only string entries in order and caps the history", () => {
		expect(readRendererErrorLog(fakeStorage('["boom",1,"later",null]'))).toEqual(["boom", "later"]);

		const many = Array.from({ length: 120 }, (_, index) => `e${index}`);
		const kept = readRendererErrorLog(fakeStorage(JSON.stringify(many)));
		expect(kept.length).toBe(100);
		expect(kept[0]).toBe("e20");
		expect(kept.at(-1)).toBe("e119");
	});
});

describe("diagnostics export", () => {
	it("sends the recorded errors and returns the written path", async () => {
		const calls: { errors: string[] }[] = [];
		installBridge({
			diagnosticsExport: async input => {
				calls.push(input);
				return { ok: true, path: "/downloads/musepi-diagnostics.txt" };
			},
		});
		localStorage.setItem(ERROR_LOG_KEY, JSON.stringify(["uncaught: boom"]));

		expect(await exportDiagnostics()).toEqual({ ok: true, path: "/downloads/musepi-diagnostics.txt" });
		expect(calls).toEqual([{ errors: ["uncaught: boom"] }]);
	});

	it("maps a failing bridge to an error result", async () => {
		installBridge({
			diagnosticsExport: async () => {
				throw new Error("downloads is read-only");
			},
		});
		expect(await exportDiagnostics()).toEqual({ ok: false, error: "downloads is read-only" });
	});

	it("reports the missing shell instead of pretending to export", async () => {
		expect(await exportDiagnostics()).toEqual({ ok: false, error: t("general.bootDiagnosticsUnavailable") });
		expect(await restartApplication()).toBe(false);
	});
});

describe("recovery controls", () => {
	it("shows the export path and asks the shell to restart", async () => {
		let restarted = 0;
		installBridge({
			diagnosticsExport: async () => ({ ok: true, path: "/downloads/musepi-diagnostics.txt" }),
			appRestart: async () => {
				restarted++;
				return { ok: true };
			},
		});
		act(() => root.render(<BootRecoveryActions />));

		const buttons = [...host.querySelectorAll("button")];
		expect(buttons.map(button => button.textContent)).toEqual([
			t("general.bootExportDiagnostics"),
			t("general.bootRestartApp"),
		]);

		await act(async () => {
			buttons[0]?.click();
		});
		expect(host.textContent).toContain(
			t("general.bootDiagnosticsSaved", { path: "/downloads/musepi-diagnostics.txt" }),
		);
		expect(restarted).toBe(0);

		await act(async () => {
			buttons[1]?.click();
		});
		expect(restarted).toBe(1);
		expect(host.textContent).toContain(t("general.bootRestarting"));
	});

	it("re-enables the controls when the restart IPC rejects", async () => {
		installBridge({
			diagnosticsExport: async () => ({ ok: true, path: "/downloads/musepi-diagnostics.txt" }),
			appRestart: async () => {
				throw new Error("ipc closed");
			},
		});
		act(() => root.render(<BootRecoveryActions />));

		await act(async () => {
			host.querySelectorAll("button")[1]?.click();
		});

		expect(host.textContent).toContain(t("general.bootRestartFailed", { error: "ipc closed" }));
		expect([...host.querySelectorAll("button")].every(button => !button.disabled)).toBe(true);
	});
});
