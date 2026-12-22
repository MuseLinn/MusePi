import { SlidingNumber, t } from "@musepi/client-core";
import { GettingStartedRing } from "@musepi/client-ui-conversation/src/client/GettingStartedPanel";
import { Icon } from "@musepi/client-ui-primitives";
import { MenuPopup } from "@musepi/client-ui-primitives/client";
import { type ReactNode, useRef } from "react";

/**
 * The getting-started rail capsule — the slim always-visible entry at the
 * bottom of the left rail, the vertical analogue of the reference client's
 * top-bar explore pill: a progress ring, the tried count, and (while a
 * streak is live) the streak length. Clicking it floats the checklist panel
 * above the capsule through the shared `MenuPopup` (portal + flip: anchored
 * at the rail's bottom edge it opens upward over the second-tier column,
 * never displacing it the way a rail destination page would).
 *
 * Host-owned by design: the Cordis plugin contributes only the panel's
 * content slot. The capsule renders nothing when no panel contribution
 * resolved (plugin disabled/failed), so the entry leaves with the plugin.
 * While the entry is hidden (panel ⋯ → 隐藏左侧入口) the host does not
 * mount this at all; Settings → 开始使用 brings it back. Both capsule and
 * panel wear the shared liquid-glass material (thin step here, thick on
 * the panel; the popover shell steps aside so only one face paints).
 */
export function GettingStartedCapsule({
	done,
	total,
	streakCurrent,
	pending,
	open,
	onOpenChange,
	expanded = false,
	children,
}: {
	done: number;
	total: number;
	/** Live completion streak in days; 0 hides the streak line. */
	streakCurrent: number;
	/** Steps still pending — drives the dot shown while the popover is shut. */
	pending: boolean;
	open: boolean;
	onOpenChange(open: boolean): void;
	/** Wide rail: the capsule becomes a horizontal pill with its label. */
	expanded?: boolean;
	/** The floating panel content (the plugin slot mount). Null = no entry. */
	children?: ReactNode;
}): ReactNode {
	const anchorRef = useRef<HTMLButtonElement | null>(null);
	if (!children) return null;

	const streakText =
		streakCurrent >= 1
			? `${t("settings.gettingStartedStreakCurrent")} ${t("settings.gettingStartedStreakDays", {
					count: streakCurrent,
				})}`
			: null;
	const label = `${t("settings.gettingStartedHeaderProgress", { done, total })}${streakText ? ` · ${streakText}` : ""}`;

	return (
		<>
			<button
				type="button"
				ref={anchorRef}
				className={`gui-getting-started-capsule gui-liquid-glass gui-pane-thin gui-pane-hover${expanded ? " gui-getting-started-capsule--wide" : ""}${open ? " gui-pane-accent" : ""}`}
				data-open={open ? "true" : undefined}
				aria-haspopup="dialog"
				aria-expanded={open}
				aria-label={label}
				title={expanded ? undefined : label}
				onClick={() => onOpenChange(!open)}
			>
				{pending && !open ? <span className="gui-getting-started-capsule-dot" aria-hidden="true" /> : null}
				<GettingStartedRing done={done} total={total} />
				{expanded ? (
					<>
						<span className="gui-getting-started-capsule-label">{t("settings.gettingStarted")}</span>
						<span className="gui-getting-started-capsule-count">
							<SlidingNumber value={done} />/<SlidingNumber value={total} />
						</span>
						{streakText ? <span className="gui-getting-started-capsule-streak">{streakText}</span> : null}
					</>
				) : (
					<>
						<span className="gui-getting-started-capsule-count">
							<SlidingNumber value={done} />/<SlidingNumber value={total} />
						</span>
						{streakCurrent >= 1 ? (
							<span className="gui-getting-started-capsule-streak">
								<Icon name="calendar-schedule" className="h-2.5 w-2.5" />
								<SlidingNumber value={streakCurrent} />
							</span>
						) : null}
					</>
				)}
			</button>
			<MenuPopup
				open={open}
				onOpenChange={onOpenChange}
				anchor={anchorRef.current}
				align="left"
				material={false}
				className="gui-getting-started-popover"
			>
				{children}
			</MenuPopup>
		</>
	);
}
