import { t } from "@musepi/client-core";
import { Icon } from "@musepi/client-ui-primitives";
import { MenuPopup } from "@musepi/client-ui-primitives/client";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";

/**
 * "开始使用" floating panel — opened from the vertical capsule at the bottom
 * of the left rail (the host-owned `GettingStartedCapsule`), like the
 * reference client's top-bar explore pill: a slim always-visible entry with
 * ring + count, and the full checklist in a popover above it. It is NOT a
 * rail destination and never replaces the second-tier column: the session
 * list stays put while the popover floats over it.
 *
 * This panel is the Cordis plugin `musepi-getting-started` surface
 * (`sidebar.panel.gettingStarted`, see `src/plugins/getting-started/`): the
 * plugin contributes ONLY this slot's content; the host owns the capsule,
 * the popover anchoring (shared `MenuPopup` flip) and the rail visibility.
 * Geometry is the popover's own (384px column, viewport-clamped height,
 * body scrolls); factual seeds are host-owned (see below), so the panel
 * itself needs no rpc at all.
 *
 * Inside: a head (progress ring + title + overflow menu), the ONE next step
 * as a hero card, then grouped step rows — every row carries an action label
 * plus a one-line blurb saying what the step buys — and a "your progress"
 * section. It replaced first a bottom-of-sidebar mini card (its narrow dock
 * clipped its own overflow menu), then a docked destination page (which
 * displaced the session list to show a checklist — the wrong weight for a
 * popover-shaped feature).
 *
 * Actions leave through window events, the seam every other cross-tree
 * navigation here uses (`musepi-open-capability`, `musepi-open-board`, …):
 * `musepi-getting-started-open` (detail: step id) asks the host shell to open
 * the real entry point, and the host answers with
 * `musepi-getting-started-arrived` (same detail) only once it actually
 * performed the open — the panel marks done on that confirmation, never on
 * the ask, so an unavailable destination cannot false-complete a row.
 * `musepi-getting-started-changed` tells the host the done set changed so the
 * rail dot (and the hide filter) can follow. The panel itself owns no host
 * callbacks and cannot navigate — a plugin slot mount receives none.
 *
 * Completion is renderer-local and honest about its source: a row counts done
 * when the host confirms arrival at its entry point, or the user marks the
 * circle themselves (onboarding already covers appearance + provider, so a
 * forced re-visit to clear a row would be dead weight). Completion DATES are
 * recorded on arrival/manual marks, which is all the progress section reads.
 * Factual seeds are host-owned so the capsule is already correct before
 * the panel is ever opened: `app.tsx` gathers provable facts —
 * `setup.status` ready (provider), a session with user messages already on
 * disk (firstChat), the default STT model cached with dictation enabled
 * (voice), any cron task on disk (task) — and folds them in through
 * `applyGettingStartedSeeds`. Seeded rows get NO completion date
 * (back-dating would fabricate a streak day). All four seeds are
 * historical achievements ("connected/started/had at least once"), each
 * seeding once via `probed`, so a manual unmark sticks. Everything else
 * stays unprobed:
 * real event counting, activity streaks and badges would need a server-side
 * milestones system; this panel does not fake them from local guesses.
 */

export const GETTING_STARTED_STORAGE_KEY = "musepi-gui-getting-started-v1";
export const GETTING_STARTED_OPEN_EVENT = "musepi-getting-started-open";
export const GETTING_STARTED_ARRIVED_EVENT = "musepi-getting-started-arrived";
export const GETTING_STARTED_CHANGED_EVENT = "musepi-getting-started-changed";
export const GETTING_STARTED_SHOW_EVENT = "musepi-getting-started-show";

export type GettingStartedGroupId = "basics" | "more";

export const GETTING_STARTED_STEPS = [
	{
		id: "provider",
		group: "basics",
		label: "settings.gettingStartedProvider",
		blurb: "settings.gettingStartedProviderBlurb",
	},
	{
		id: "appearance",
		group: "basics",
		label: "settings.gettingStartedAppearance",
		blurb: "settings.gettingStartedAppearanceBlurb",
	},
	{
		id: "firstChat",
		group: "basics",
		label: "settings.gettingStartedFirstChat",
		blurb: "settings.gettingStartedFirstChatBlurb",
	},
	{
		id: "import",
		group: "basics",
		label: "settings.gettingStartedImport",
		blurb: "settings.gettingStartedImportBlurb",
	},
	{ id: "bot", group: "more", label: "settings.gettingStartedBot", blurb: "settings.gettingStartedBotBlurb" },
	{ id: "task", group: "more", label: "settings.gettingStartedTask", blurb: "settings.gettingStartedTaskBlurb" },
	{ id: "voice", group: "more", label: "settings.gettingStartedVoice", blurb: "settings.gettingStartedVoiceBlurb" },
	{ id: "board", group: "more", label: "settings.gettingStartedBoard", blurb: "settings.gettingStartedBoardBlurb" },
	{
		id: "prboard",
		group: "more",
		label: "settings.gettingStartedPrWatch",
		blurb: "settings.gettingStartedPrWatchBlurb",
	},
	{
		id: "capability",
		group: "more",
		label: "settings.gettingStartedCapability",
		blurb: "settings.gettingStartedCapabilityBlurb",
	},
	{
		id: "connectors",
		group: "more",
		label: "settings.gettingStartedConnectors",
		blurb: "settings.gettingStartedConnectorsBlurb",
	},
	{
		id: "companion",
		group: "more",
		label: "settings.gettingStartedCompanion",
		blurb: "settings.gettingStartedCompanionBlurb",
	},
	{
		id: "memory",
		group: "more",
		label: "settings.gettingStartedMemory",
		blurb: "settings.gettingStartedMemoryBlurb",
	},
] as const satisfies readonly {
	id: string;
	group: GettingStartedGroupId;
	label: string;
	blurb: string;
}[];

export type GettingStartedStepId = (typeof GETTING_STARTED_STEPS)[number]["id"];

export interface GettingStartedState {
	/** Legacy card fields, kept so a v1 payload round-trips untouched. */
	collapsed: boolean;
	done: string[];
	/** Step id → local completion date (`YYYY-MM-DD`, recorded when marked). */
	doneAt: Record<string, string>;
	/** Rail-entry visibility, host-enforced: the panel writes it, the shell
	 *  hides the destination while it is set (a legacy card dismissal reads
	 *  as the same preference). */
	dismissed: boolean;
	/** The provider probe has confirmed a ready model at least once.
	 *  Informational mirror of `probed` containing "provider". */
	providerSeeded: boolean;
	/** Steps whose one-time factual seed has already spoken. Seeding is a
	 *  historical achievement ("connected/started/had at least once"), so a
	 *  manual unmark after the seed sticks. */
	probed: string[];
}

const INITIAL: GettingStartedState = {
	collapsed: false,
	done: [],
	doneAt: {},
	dismissed: false,
	providerSeeded: false,
	probed: [],
};

const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;

/** Local calendar day as `YYYY-MM-DD` — the streak's day, in the user's zone. */
export function gettingStartedTodayKey(now: Date = new Date()): string {
	const month = String(now.getMonth() + 1).padStart(2, "0");
	const day = String(now.getDate()).padStart(2, "0");
	return `${now.getFullYear()}-${month}-${day}`;
}

export function readGettingStarted(): GettingStartedState {
	try {
		const raw = localStorage.getItem(GETTING_STARTED_STORAGE_KEY);
		if (!raw) return INITIAL;
		const parsed = JSON.parse(raw) as Partial<GettingStartedState>;
		const doneAt: Record<string, string> = {};
		if (parsed.doneAt && typeof parsed.doneAt === "object") {
			for (const [id, day] of Object.entries(parsed.doneAt)) {
				if (typeof day === "string" && DAY_KEY.test(day)) doneAt[id] = day;
			}
		}
		return {
			collapsed: parsed.collapsed === true,
			done: Array.isArray(parsed.done) ? parsed.done.filter(id => typeof id === "string") : [],
			doneAt,
			dismissed: parsed.dismissed === true,
			providerSeeded: parsed.providerSeeded === true,
			probed: Array.isArray(parsed.probed) ? parsed.probed.filter(id => typeof id === "string") : [],
		};
	} catch {
		return INITIAL;
	}
}

export function writeGettingStarted(next: GettingStartedState): void {
	try {
		localStorage.setItem(GETTING_STARTED_STORAGE_KEY, JSON.stringify(next));
	} catch {
		// A blocked storage must not break the panel.
	}
}

/** Steps still pending — the rail dot's source (the host reads it on change). */
export function pendingGettingStartedCount(state: GettingStartedState): number {
	return GETTING_STARTED_STEPS.filter(step => !state.done.includes(step.id)).length;
}

/** Facts the host shell can prove without a click (see the header comment). */
export interface GettingStartedFacts {
	/** `setup.status` answered `model: "ready"` — a model is connected now. */
	providerReady?: boolean;
	/** Some non-auxiliary session already carries user messages. */
	hasSessionWithMessages?: boolean;
	/** The default STT model is cached and dictation is not disabled. */
	voiceReady?: boolean;
	/** At least one scheduled task exists on disk. */
	hasCronTask?: boolean;
}

/**
 * Fold proven facts into the done set — the single seeding rule, shared by
 * the host's probes. Pure: returns the SAME state reference when nothing
 * changes, so callers can skip the storage write. Seeded rows get no
 * `doneAt` date (the fact is old; inventing today would fabricate a streak
 * day). Every seed is a historical achievement ("connected/started/had at
 * least once") that happens once (`probed` remembers), so a manual unmark
 * afterwards sticks.
 */
export function applyGettingStartedSeeds(state: GettingStartedState, facts: GettingStartedFacts): GettingStartedState {
	let done = state.done;
	let probed = state.probed;
	let providerSeeded = state.providerSeeded;
	let changed = false;
	const addDone = (id: GettingStartedStepId): void => {
		if (!done.includes(id)) {
			done = [...done, id];
			changed = true;
		}
	};
	const seedOnce = (id: GettingStartedStepId, fact: boolean | undefined): void => {
		if (fact && !probed.includes(id)) {
			probed = [...probed, id];
			if (id === "provider") providerSeeded = true;
			addDone(id);
			changed = true;
		}
	};
	seedOnce("provider", facts.providerReady);
	seedOnce("firstChat", facts.hasSessionWithMessages);
	seedOnce("voice", facts.voiceReady);
	seedOnce("task", facts.hasCronTask);
	return changed ? { ...state, done, probed, providerSeeded } : state;
}

function dayOrdinal(dayKey: string): number {
	const [year, month, day] = dayKey.split("-").map(Number);
	return Math.floor(Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 1) / 86_400_000);
}

/**
 * Consecutive-day completion streaks over the recorded completion dates.
 * `current` counts back from the most recent completion day and reads 0 once
 * a whole day has been missed (today/yesterday still count as live), the same
 * rule a streak elsewhere would use; `best` is the longest run ever recorded.
 */
export function completionStreak(
	doneAt: Record<string, string>,
	today: string = gettingStartedTodayKey(),
): { current: number; best: number; last: string | null } {
	const days = [...new Set(Object.values(doneAt))].sort();
	if (days.length === 0) return { current: 0, best: 0, last: null };
	let best = 1;
	let run = 1;
	for (let index = 1; index < days.length; index += 1) {
		run = dayOrdinal(days[index] as string) - dayOrdinal(days[index - 1] as string) === 1 ? run + 1 : 1;
		best = Math.max(best, run);
	}
	const last = days[days.length - 1] as string;
	const todayOrdinal = dayOrdinal(today);
	let current = 0;
	if (todayOrdinal - dayOrdinal(last) <= 1) {
		current = 1;
		for (let index = days.length - 1; index > 0; index -= 1) {
			if (dayOrdinal(days[index] as string) - dayOrdinal(days[index - 1] as string) !== 1) break;
			current += 1;
		}
	}
	return { current, best, last };
}

function dispatchGettingStarted(event: string, stepId?: GettingStartedStepId): void {
	if (typeof window === "undefined") return;
	window.dispatchEvent(new CustomEvent(event, stepId === undefined ? undefined : { detail: stepId }));
}

/** The thin progress ring: `done/total` as a conic band (no inline SVG).
 *  Shared with the rail capsule, which shows the same ring at pill size. */
export function GettingStartedRing({ done, total }: { done: number; total: number }): ReactNode {
	const ratio = total > 0 ? Math.min(1, Math.max(0, done / total)) : 0;
	const band = "radial-gradient(farthest-side, transparent calc(100% - 2px), #000 calc(100% - 2px))";
	return (
		<span
			className="gui-getting-started-ring"
			aria-hidden="true"
			style={{
				background: `conic-gradient(var(--color-accent) ${ratio * 360}deg, color-mix(in oklab, var(--color-text-muted) 25%, transparent) 0deg)`,
				WebkitMask: band,
				mask: band,
			}}
		/>
	);
}

export function GettingStartedPanel(): ReactNode {
	const [state, setState] = useState<GettingStartedState>(readGettingStarted);
	const [menuOpen, setMenuOpen] = useState(false);
	const moreRef = useRef<HTMLButtonElement | null>(null);
	// Synchronous mirror: event listeners and the probe compute from the
	// latest committed state, never a stale render closure.
	const stateRef = useRef(state);
	stateRef.current = state;

	const commit = useCallback((next: GettingStartedState): void => {
		stateRef.current = next;
		writeGettingStarted(next);
		setState(next);
		dispatchGettingStarted(GETTING_STARTED_CHANGED_EVENT);
	}, []);

	const update = useCallback(
		(patch: Partial<GettingStartedState>): void => {
			commit({ ...stateRef.current, ...patch });
		},
		[commit],
	);

	const doneCount = GETTING_STARTED_STEPS.filter(step => state.done.includes(step.id)).length;
	const total = GETTING_STARTED_STEPS.length;
	const allDone = doneCount === total;
	const nextStep = GETTING_STARTED_STEPS.find(step => !state.done.includes(step.id));
	const streak = completionStreak(state.doneAt);

	/**
	 * Mark/unmark one step. `recordDate: false` is the probe seed: the done
	 * fact is real but its date is unknown (long past), so no streak day is
	 * fabricated.
	 */
	const setDone = useCallback(
		(id: GettingStartedStepId, done: boolean, recordDate = true): void => {
			const current = stateRef.current;
			commit({
				...current,
				done: done
					? current.done.includes(id)
						? current.done
						: [...current.done, id]
					: current.done.filter(doneId => doneId !== id),
				doneAt: !done
					? Object.fromEntries(Object.entries(current.doneAt).filter(([doneId]) => doneId !== id))
					: recordDate
						? { ...current.doneAt, [id]: current.doneAt[id] ?? gettingStartedTodayKey() }
						: current.doneAt,
			});
		},
		[commit],
	);

	/** Ask the host shell to open the entry point; it answers with ARRIVED. */
	const openStep = (id: GettingStartedStepId): void => {
		dispatchGettingStarted(GETTING_STARTED_OPEN_EVENT, id);
	};

	// Host-confirmed arrival marks the row (with today's date). An ask the
	// host could not perform — capability center unavailable, say — answers
	// with no ARRIVED and the row stays honestly pending.
	useEffect(() => {
		const onArrived = (event: Event): void => {
			const id = (event as CustomEvent<string>).detail as GettingStartedStepId | undefined;
			if (id && GETTING_STARTED_STEPS.some(step => step.id === id)) setDone(id, true);
		};
		window.addEventListener(GETTING_STARTED_ARRIVED_EVENT, onArrived);
		return () => window.removeEventListener(GETTING_STARTED_ARRIVED_EVENT, onArrived);
	}, [setDone]);

	// Host seeds land in storage while this panel may be open (and the panel's
	// own commits dispatch the same event): re-read and adopt only when the
	// stored state actually differs from the mirror, so neither side loops.
	useEffect(() => {
		const onChanged = (): void => {
			const fresh = readGettingStarted();
			if (JSON.stringify(fresh) !== JSON.stringify(stateRef.current)) {
				stateRef.current = fresh;
				setState(fresh);
			}
		};
		window.addEventListener(GETTING_STARTED_CHANGED_EVENT, onChanged);
		return () => window.removeEventListener(GETTING_STARTED_CHANGED_EVENT, onChanged);
	}, []);

	const renderRow = (step: (typeof GETTING_STARTED_STEPS)[number]): ReactNode => {
		const done = state.done.includes(step.id);
		const isNext = nextStep?.id === step.id;
		return (
			<div key={step.id} className={`gui-getting-started-item${isNext ? " gui-getting-started-item--next" : ""}`}>
				{/* The circle toggles done WITHOUT navigating: a step already finished
				 * elsewhere (onboarding did appearance + provider) can be claimed
				 * here instead of forcing a pointless visit. It is its own button,
				 * sibling to the row's open button, never nested inside it. */}
				<button
					type="button"
					className="gui-getting-started-check"
					data-done={done ? "true" : undefined}
					aria-pressed={done}
					aria-label={`${t(done ? "settings.gettingStartedMarkUndone" : "settings.gettingStartedMarkDone")}: ${t(step.label)}`}
					onClick={() => setDone(step.id, !done)}
				>
					{/* The button is the touch target (24px); the ring span is the
					 * visible 14px circle inside it. */}
					<span className="gui-getting-started-check-ring" aria-hidden="true">
						{done ? <Icon name="check" className="h-3 w-3" /> : null}
					</span>
				</button>
				<button
					type="button"
					className={`gui-getting-started-row${done ? " gui-getting-started-row--done" : ""}`}
					data-step={step.id}
					onClick={() => openStep(step.id)}
				>
					<span className="gui-getting-started-row-text">
						<span className="gui-getting-started-row-label">{t(step.label)}</span>
						<span className="gui-getting-started-row-blurb">{t(step.blurb)}</span>
					</span>
					{done ? null : <Icon name="arrow-right-s" className="gui-getting-started-row-glyph h-3 w-3" />}
				</button>
			</div>
		);
	};

	const renderGroup = (
		group: GettingStartedGroupId,
		titleKey: "settings.gettingStartedBasics" | "settings.gettingStartedExploreGroup",
	): ReactNode => {
		const steps = GETTING_STARTED_STEPS.filter(step => step.group === group);
		const groupDone = steps.filter(step => state.done.includes(step.id)).length;
		return (
			<section key={group} className="gui-side-panel-section">
				<div className="gui-side-panel-section-title">
					<span>{t(titleKey)}</span>
					<span className="gui-side-panel-count">{`${groupDone}/${steps.length}`}</span>
				</div>
				{steps.map(renderRow)}
			</section>
		);
	};

	return (
		<div
			className="gui-getting-started-panel gui-liquid-glass gui-pane-thick"
			role="dialog"
			aria-label={t("settings.gettingStarted")}
		>
			<div className="gui-getting-started-head">
				<GettingStartedRing done={doneCount} total={total} />
				<div className="gui-getting-started-head-copy">
					<div className="gui-getting-started-head-title">{t("settings.gettingStarted")}</div>
					<div className="gui-getting-started-head-sub">
						{t(allDone ? "settings.gettingStartedAllDone" : "settings.gettingStartedHeaderProgress", {
							done: doneCount,
							total,
						})}
					</div>
				</div>
				<div className="gui-getting-started-overflow">
					<button
						type="button"
						ref={moreRef}
						className="gui-getting-started-more"
						aria-label={t("settings.gettingStartedMore")}
						aria-haspopup="menu"
						aria-expanded={menuOpen}
						onClick={() => setMenuOpen(open => !open)}
					>
						<Icon name="more" className="h-3.5 w-3.5" />
					</button>
					<MenuPopup
						open={menuOpen}
						onOpenChange={setMenuOpen}
						anchor={moreRef.current}
						align="right"
						className="gui-getting-started-menu"
					>
						<div role="menu" aria-label={t("settings.gettingStartedMore")}>
							<button
								type="button"
								role="menuitem"
								className="gui-menu-item"
								onClick={() => {
									update({ ...INITIAL });
									setMenuOpen(false);
								}}
							>
								<Icon name="refresh" className="h-3.5 w-3.5" />
								{t("settings.gettingStartedReset")}
							</button>
							<button
								type="button"
								role="menuitem"
								className="gui-menu-item"
								onClick={() => {
									// Host-enforced: the shell hides the rail entry while
									// dismissed (and navigates home if this panel is
									// current); Settings → 开始使用 brings it back.
									update({ dismissed: true });
									setMenuOpen(false);
								}}
							>
								<Icon name="eye-off" className="h-3.5 w-3.5" />
								{t("settings.gettingStartedHideEntry")}
							</button>
						</div>
					</MenuPopup>
				</div>
			</div>
			<div className="gui-side-panel-scroll">
				<section className="gui-side-panel-section">
					<div className="gui-side-panel-section-title">
						<span>{t("settings.gettingStartedNextStep")}</span>
					</div>
					{nextStep ? (
						<div className="gui-getting-started-hero">
							<div className="gui-getting-started-hero-title">{t(nextStep.label)}</div>
							<div className="gui-getting-started-hero-blurb">{t(nextStep.blurb)}</div>
							<div className="gui-getting-started-hero-actions">
								<button
									type="button"
									className="gui-getting-started-hero-mark"
									onClick={() => setDone(nextStep.id, true)}
								>
									{t("settings.gettingStartedMarkDone")}
								</button>
								<button
									type="button"
									className="gui-getting-started-hero-try"
									onClick={() => openStep(nextStep.id)}
								>
									{t("settings.gettingStartedTry")}
								</button>
							</div>
						</div>
					) : (
						<div className="gui-getting-started-hero">
							<div className="gui-getting-started-hero-blurb">{t("settings.gettingStartedAllDoneHint")}</div>
						</div>
					)}
				</section>
				{renderGroup("basics", "settings.gettingStartedBasics")}
				{renderGroup("more", "settings.gettingStartedExploreGroup")}
				<section className="gui-side-panel-section">
					<div className="gui-side-panel-section-title">
						<span>{t("settings.gettingStartedProgress")}</span>
					</div>
					<div
						className="gui-getting-started-progress"
						role="progressbar"
						data-empty={doneCount === 0 ? "true" : undefined}
						aria-valuenow={doneCount}
						aria-valuemin={0}
						aria-valuemax={total}
					>
						<span style={{ width: `${(doneCount / total) * 100}%` }} />
					</div>
					{streak.last !== null && (
						<>
							<div className="gui-getting-started-stat">
								<span>{t("settings.gettingStartedLastDone")}</span>
								<span className="gui-getting-started-stat-value">{streak.last}</span>
							</div>
							{streak.current > 0 && (
								<div className="gui-getting-started-stat">
									<span>{t("settings.gettingStartedStreakCurrent")}</span>
									<span className="gui-getting-started-stat-value">
										{t("settings.gettingStartedStreakDays", { count: streak.current })}
									</span>
								</div>
							)}
							<div className="gui-getting-started-stat">
								<span>{t("settings.gettingStartedStreakBest")}</span>
								<span className="gui-getting-started-stat-value">
									{t("settings.gettingStartedStreakDays", { count: streak.best })}
								</span>
							</div>
						</>
					)}
				</section>
			</div>
		</div>
	);
}
