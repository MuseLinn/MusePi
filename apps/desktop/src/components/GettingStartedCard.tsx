import { t } from "@musepi/client-core";
import { Icon } from "@musepi/client-ui-primitives";
import { type ReactNode, useRef, useState } from "react";
import { MenuPopup } from "./MenuPopup";

/**
 * "开始使用" getting-started card (2026-11-08).
 *
 * Behaviour contract: a compact card docked at the BOTTOM of the second-tier
 * sidebar, with a title + overflow menu + collapse chevron, a thin completion
 * bar, and a short checklist. Each row pairs an action label with a one-line
 * blurb saying what the step buys; only the FIRST pending row shows its blurb
 * and carries the accent wash + a "Try it" pill, so the card always names one
 * next step instead of four equally-weighted chores. Clicking a row opens that
 * entry point and counts the row done on arrival. The leading circle is a
 * separate toggle — mark/unmark without navigating — for a step the user
 * already finished elsewhere (onboarding covers appearance and provider, so
 * forcing a re-visit to clear those rows was the old card's main dead weight).
 * Collapse / dismiss / progress survive a renderer reload.
 *
 * The overflow menu is the shared `MenuPopup`, not a hand-rolled dropdown: the
 * card docks at the bottom of an `overflow: hidden` sidebar, and a menu
 * opening downward from the ⋯ was clipped by the sidebar (first item
 * half-visible under the card). The shared popup portals to the root and
 * flips up when there is no room below.
 *
 * Completion is "arrived or marked", read from renderer-local state — no
 * daemon probe and no claim about the user's actual configuration. (Real
 * event counting, streaks and badges would need a server-side milestones
 * system; this card deliberately does not fake them from local guesses.)
 */

export const GETTING_STARTED_STORAGE_KEY = "musepi-gui-getting-started-v1";

export const GETTING_STARTED_STEPS = [
	{ id: "appearance", label: "settings.gettingStartedAppearance", blurb: "settings.gettingStartedAppearanceBlurb" },
	{ id: "provider", label: "settings.gettingStartedProvider", blurb: "settings.gettingStartedProviderBlurb" },
	{ id: "import", label: "settings.gettingStartedImport", blurb: "settings.gettingStartedImportBlurb" },
	{ id: "task", label: "settings.gettingStartedTask", blurb: "settings.gettingStartedTaskBlurb" },
] as const;

export type GettingStartedStepId = (typeof GETTING_STARTED_STEPS)[number]["id"];

export interface GettingStartedState {
	collapsed: boolean;
	done: string[];
	dismissed: boolean;
}

const INITIAL: GettingStartedState = { collapsed: false, done: [], dismissed: false };

export function readGettingStarted(): GettingStartedState {
	try {
		const raw = localStorage.getItem(GETTING_STARTED_STORAGE_KEY);
		if (!raw) return INITIAL;
		const parsed = JSON.parse(raw) as Partial<GettingStartedState>;
		return {
			collapsed: parsed.collapsed === true,
			done: Array.isArray(parsed.done) ? parsed.done.filter(id => typeof id === "string") : [],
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
		// A blocked storage must not break the sidebar.
	}
}

export function GettingStartedCard({ onAction }: { onAction(id: GettingStartedStepId): void }): ReactNode {
	const [state, setState] = useState<GettingStartedState>(readGettingStarted);
	const [menuOpen, setMenuOpen] = useState(false);
	const moreRef = useRef<HTMLButtonElement | null>(null);

	const update = (patch: Partial<GettingStartedState>): void => {
		setState(previous => {
			const next = { ...previous, ...patch };
			writeGettingStarted(next);
			return next;
		});
	};
	if (state.dismissed) return null;

	const doneCount = GETTING_STARTED_STEPS.filter(step => state.done.includes(step.id)).length;
	const total = GETTING_STARTED_STEPS.length;
	const allDone = doneCount === total;
	/** The one row the card asks for next: the first pending step. */
	const nextId = GETTING_STARTED_STEPS.find(step => !state.done.includes(step.id))?.id;

	const toggleDone = (id: GettingStartedStepId): void => {
		update({
			done: state.done.includes(id) ? state.done.filter(doneId => doneId !== id) : [...state.done, id],
		});
	};

	return (
		<section
			className="gui-getting-started gui-liquid-glass"
			aria-label={t("settings.gettingStarted")}
			// The progress bar is the card's own reading, not a control; keep it out
			// of the surface's heading order but describe it for screen readers.
			data-complete={allDone ? "true" : undefined}
		>
			<div className="gui-getting-started-head">
				<button
					type="button"
					className="gui-getting-started-toggle"
					aria-expanded={!state.collapsed}
					aria-label={t(state.collapsed ? "settings.gettingStartedExpand" : "settings.gettingStartedCollapse")}
					onClick={() => update({ collapsed: !state.collapsed })}
				>
					<span className="gui-getting-started-title">{t("settings.gettingStarted")}</span>
					<span className="gui-getting-started-chevron" data-collapsed={state.collapsed ? "true" : undefined} />
				</button>
				<span className="gui-getting-started-count">
					{allDone
						? t("settings.gettingStartedAllDone")
						: `${doneCount}/${total} ${t("settings.gettingStartedDone")}`}
				</span>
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
									update({ dismissed: true });
									setMenuOpen(false);
								}}
							>
								<Icon name="eye-off" className="h-3.5 w-3.5" />
								{t("settings.gettingStartedHide")}
							</button>
						</div>
					</MenuPopup>
				</div>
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
			{/* Kept mounted so collapsing animates instead of snapping. */}
			<ul
				className="gui-getting-started-list"
				data-collapsed={state.collapsed ? "true" : undefined}
				aria-hidden={state.collapsed}
			>
				{GETTING_STARTED_STEPS.map(step => {
					const done = state.done.includes(step.id);
					const isNext = step.id === nextId;
					return (
						<li
							key={step.id}
							className={`gui-getting-started-item${isNext ? " gui-getting-started-item--next" : ""}`}
						>
							{/* The circle toggles done WITHOUT navigating: a step already
							 * finished elsewhere (onboarding did appearance + provider)
							 * can be claimed here instead of forcing a pointless visit.
							 * It is its own button, sibling to the row's open button,
							 * never nested inside it. */}
							<button
								type="button"
								className="gui-getting-started-check"
								data-done={done ? "true" : undefined}
								aria-pressed={done}
								aria-label={`${t(done ? "settings.gettingStartedMarkUndone" : "settings.gettingStartedMarkDone")}: ${t(step.label)}`}
								onClick={() => toggleDone(step.id)}
							>
								{done ? <Icon name="check" className="h-3 w-3" /> : null}
							</button>
							<button
								type="button"
								className={`gui-getting-started-row${done ? " gui-getting-started-row--done" : ""}`}
								data-step={step.id}
								onClick={() => {
									onAction(step.id);
									if (!done) update({ done: [...state.done, step.id] });
								}}
							>
								<span className="gui-getting-started-row-text">
									<span className="gui-getting-started-row-label">{t(step.label)}</span>
									{isNext && <span className="gui-getting-started-row-blurb">{t(step.blurb)}</span>}
								</span>
								{/* The trailing affordance: the next row gets a named "Try
								 * it" pill (the card's one primary action); other pending
								 * rows keep a quiet chevron; a done row loses the affordance
								 * so finished work stops competing for attention. */}
								{done ? null : isNext ? (
									<span className="gui-getting-started-row-try">{t("settings.gettingStartedTry")}</span>
								) : (
									<Icon name="arrow-right-s" className="gui-getting-started-row-glyph h-3 w-3" />
								)}
							</button>
						</li>
					);
				})}
			</ul>
		</section>
	);
}
