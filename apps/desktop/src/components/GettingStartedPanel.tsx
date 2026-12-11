import { t } from "@musepi/client-core";
import { Icon } from "@musepi/client-ui-primitives";
import { type ReactNode, useRef, useState } from "react";
import { MenuPopup } from "./MenuPopup";

/**
 * "开始使用" second-tier panel — the rail destination's own left column.
 *
 * This panel is the Cordis plugin `musepi-getting-started` surface
 * (`sidebar.panel.gettingStarted`, see `src/plugins/getting-started/`): the
 * plugin registers the rail destination and this slot; the host mounts the
 * panel through the same contributed-pane path as the bot lane. Geometry
 * comes from `--gui-side-w` on the keeper, so a slot mount needs no props;
 * direct mounts (tests, probes) may pass width/collapsed like sibling panels.
 *
 * Layout follows the shared second-tier spec: a head (progress ring + title +
 * overflow menu), the ONE next step as a hero card, then grouped step rows —
 * every row carries an action label plus a one-line blurb saying what the step
 * buys — and a "your progress" section. The panel replaced the old
 * bottom-of-sidebar mini card: that narrow dock clipped its own overflow menu
 * and could not hold blurbs, groups or progress without becoming a second
 * session list.
 *
 * Actions leave through window events, the seam every other cross-tree
 * navigation here uses (`musepi-open-capability`, `musepi-open-board`, …):
 * `musepi-getting-started-open` (detail: step id) asks the host shell to open
 * the real entry point, and `musepi-getting-started-changed` tells it the
 * done set changed so the rail dot can follow. The panel itself owns no host
 * callbacks and cannot navigate — a plugin slot mount receives none.
 *
 * Completion is renderer-local and honest about its source: a row counts done
 * when the user arrives at its entry point, or marks the circle themselves
 * (onboarding already covers appearance + provider, so a forced re-visit to
 * clear a row would be dead weight). Completion DATES are recorded when a row
 * is marked, which is all the progress section reads — no daemon probe, no
 * invented usage. (Real event counting, streaks from app activity and badges
 * would need a server-side milestones system; this panel deliberately does
 * not fake them from local guesses.)
 */

export const GETTING_STARTED_STORAGE_KEY = "musepi-gui-getting-started-v1";
export const GETTING_STARTED_OPEN_EVENT = "musepi-getting-started-open";
export const GETTING_STARTED_CHANGED_EVENT = "musepi-getting-started-changed";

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
	{ id: "task", group: "more", label: "settings.gettingStartedTask", blurb: "settings.gettingStartedTaskBlurb" },
	{ id: "voice", group: "more", label: "settings.gettingStartedVoice", blurb: "settings.gettingStartedVoiceBlurb" },
	{ id: "board", group: "more", label: "settings.gettingStartedBoard", blurb: "settings.gettingStartedBoardBlurb" },
	{
		id: "capability",
		group: "more",
		label: "settings.gettingStartedCapability",
		blurb: "settings.gettingStartedCapabilityBlurb",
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
	dismissed: boolean;
}

const INITIAL: GettingStartedState = { collapsed: false, done: [], doneAt: {}, dismissed: false };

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

/** The thin progress ring: `done/total` as a conic band (no inline SVG). */
function GettingStartedRing({ done, total }: { done: number; total: number }): ReactNode {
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

export function GettingStartedPanel({
	width,
	collapsed,
}: {
	/** Optional geometry override; plugin mounts inherit the CSS variable. */
	width?: number;
	collapsed?: boolean;
}): ReactNode {
	const [state, setState] = useState<GettingStartedState>(readGettingStarted);
	const [menuOpen, setMenuOpen] = useState(false);
	const moreRef = useRef<HTMLButtonElement | null>(null);

	const update = (patch: Partial<GettingStartedState>): void => {
		setState(previous => {
			const next = { ...previous, ...patch };
			writeGettingStarted(next);
			return next;
		});
		dispatchGettingStarted(GETTING_STARTED_CHANGED_EVENT);
	};

	const doneCount = GETTING_STARTED_STEPS.filter(step => state.done.includes(step.id)).length;
	const total = GETTING_STARTED_STEPS.length;
	const allDone = doneCount === total;
	const nextStep = GETTING_STARTED_STEPS.find(step => !state.done.includes(step.id));
	const streak = completionStreak(state.doneAt);

	const setDone = (id: GettingStartedStepId, done: boolean): void => {
		update({
			done: done
				? state.done.includes(id)
					? state.done
					: [...state.done, id]
				: state.done.filter(doneId => doneId !== id),
			doneAt: done
				? { ...state.doneAt, [id]: state.doneAt[id] ?? gettingStartedTodayKey() }
				: Object.fromEntries(Object.entries(state.doneAt).filter(([doneId]) => doneId !== id)),
		});
	};

	/** Arrival counts: open the real entry point through the host shell seam. */
	const openStep = (id: GettingStartedStepId): void => {
		setDone(id, true);
		dispatchGettingStarted(GETTING_STARTED_OPEN_EVENT, id);
	};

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
					{done ? <Icon name="check" className="h-3 w-3" /> : null}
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
		<aside
			className={`gui-pane-side gui-pane-side--immersive gui-contributed-slot gui-side-panel gui-getting-started-panel flex h-full flex-shrink-0 flex-col overflow-hidden${collapsed ? " gui-pane-side--collapsed" : ""}`}
			style={width === undefined ? undefined : { width: collapsed ? 0 : width }}
			aria-label={t("settings.gettingStarted")}
		>
			<div className="gui-pane-drag flex h-9 flex-shrink-0 items-center justify-end pr-2" />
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
		</aside>
	);
}
