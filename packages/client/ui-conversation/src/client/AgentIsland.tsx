/**
 * Shared floating agent island pill + pod deck chrome for conversation heads.
 *
 * Rendered by both `ChatView` and peer split `SideSessionView` panes so every
 * visible session carries the same `.gui-agent-island-body` structure, live
 * state hooks (`data-agent-status`, `data-agent-role`, `data-notice`), pending
 * badge, and expandable `IslandDeck`.
 */

import { t } from "@musepi/client-core";
import { IslandDeck, type IslandPodModel } from "@musepi/client-ui-agents/src/client/island-deck";
import { Icon, SlidingNumber, StatusText } from "@musepi/client-ui-primitives";
import type { ReactNode, RefObject } from "react";

export interface AgentIslandNotice {
	readonly kind: string;
	readonly text: string;
	readonly title?: string;
}

export interface AgentIslandProps {
	readonly bodyRef?: RefObject<HTMLDivElement | null>;
	readonly avatarRef?: RefObject<HTMLSpanElement | null>;
	readonly deckRef?: RefObject<HTMLDivElement | null>;
	readonly onMouseEnter?: () => void;
	readonly onMouseLeave?: () => void;
	readonly onFocus?: () => void;
	readonly working: boolean;
	readonly status: "waiting" | "working" | "idle";
	readonly roleId: string;
	readonly notice?: AgentIslandNotice | null;
	readonly expanded: boolean;
	readonly onClick: () => void;
	readonly avatar: ReactNode;
	readonly name: string;
	readonly nameTitle?: string;
	readonly nameSuffix?: ReactNode;
	readonly roleTag?: string | null;
	readonly statusLabel: string;
	readonly lastActivity?: string | null;
	readonly pendingCount?: number;
	readonly deckHidden?: boolean;
	readonly pods: readonly IslandPodModel[];
	readonly openPodId: string | null;
	readonly onTogglePod: (id: string) => void;
	readonly onDeckSettled?: () => void;
	/** Optional capsule replacing the default identity button (DM / group rooms). */
	readonly customPill?: ReactNode;
	/** Optional sibling action mounted beside the pill (e.g. DM close button). */
	readonly afterPill?: ReactNode;
}

export function AgentIsland({
	bodyRef,
	avatarRef,
	deckRef,
	onMouseEnter,
	onMouseLeave,
	onFocus,
	working,
	status,
	roleId,
	notice,
	expanded,
	onClick,
	avatar,
	name,
	nameTitle,
	nameSuffix,
	roleTag,
	statusLabel,
	lastActivity,
	pendingCount = 0,
	deckHidden = false,
	pods,
	openPodId,
	onTogglePod,
	onDeckSettled,
	customPill,
	afterPill,
}: AgentIslandProps): ReactNode {
	return (
		<div
			ref={bodyRef}
			className={`gui-agent-island-body gui-liquid-glass gui-pane-regular${notice ? " gui-pane-accent" : ""}`}
			onMouseEnter={onMouseEnter}
			onMouseLeave={onMouseLeave}
		>
			{customPill ?? (
				<button
					type="button"
					className={`gui-agent-island${working ? " gui-agent-island--working" : ""}`}
					data-agent-status={status}
					data-agent-role={roleId}
					data-notice={notice ? notice.kind : undefined}
					onFocus={onFocus}
					aria-expanded={expanded}
					onClick={onClick}
				>
					<span ref={avatarRef} className="gui-agent-island-avatar">
						{avatar}
					</span>
					<span className="gui-agent-island-copy">
						<span className="gui-agent-island-line">
							<span className="gui-agent-island-name" title={nameTitle}>
								{name}
							</span>
							{nameSuffix}
							{roleTag ? <span className="gui-agent-role-tag">{roleTag}</span> : null}
						</span>
						<span className="gui-agent-island-meta">
							{notice ? (
								<span
									className="gui-agent-island-notice"
									data-kind={notice.kind}
									title={notice.title ?? notice.text}
								>
									<Icon
										name={
											notice.kind === "memory" ? "database-2" : notice.kind === "error" ? "alert" : "check"
										}
										className="gui-agent-island-notice-icon"
										aria-hidden="true"
									/>
									<span className="gui-agent-island-notice-text">
										<StatusText text={notice.text} inline role="none" />
									</span>
								</span>
							) : (
								<>
									<span className="gui-agent-island-dot" aria-hidden="true" />
									<span className="gui-agent-island-status">
										<StatusText text={statusLabel} inline role="none" />
									</span>
									{lastActivity ? (
										<>
											<span className="gui-agent-island-sep" aria-hidden="true" />
											<span className="gui-agent-island-time">{lastActivity}</span>
										</>
									) : null}
								</>
							)}
						</span>
					</span>
					<span className="gui-agent-island-go" aria-hidden="true">
						<Icon name="arrow-right-s" className="h-3 w-3" />
					</span>
					{pendingCount > 0 ? (
						<span className="sr-only">{t("tools.islandPendingCount", { count: String(pendingCount) })}</span>
					) : null}
					{deckHidden && pendingCount > 0 ? (
						<span className="gui-agent-island-badge" aria-hidden="true">
							<SlidingNumber value={pendingCount} />
						</span>
					) : null}
				</button>
			)}
			{afterPill}
			<IslandDeck
				pods={pods}
				hidden={deckHidden}
				openId={openPodId}
				onToggle={onTogglePod}
				deckRef={deckRef}
				onSettled={onDeckSettled}
			/>
		</div>
	);
}
