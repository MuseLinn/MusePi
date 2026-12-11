/**
 * One notification's face: the kind glyph, the headline over the body, and the
 * trailing column with the time and the unread dot.
 *
 * Both surfaces render THIS — the bell's rows and the live cards under it. The
 * reference centre does the same thing for the same reason: its `NotificationCard`
 * is imported by the banner and by the feed, so "a note you just received" and
 * "that same note an hour later" cannot drift into two look-alikes. Here they
 * had: the card carried a `details` line and a countdown ring the row did not,
 * and the two were styled by separate rules that happened to agree.
 *
 * Deliberately presentational: it owns no click handler and no dismissal. The
 * host decides what a press means (open the note, or nothing), because a deck
 * card is a card whose wrapper is the control.
 */

import type { NotificationOrigin } from "@musepi/client-core/src/lib/notification-history";
import { Icon } from "@musepi/client-ui-primitives";
import type { ReactNode } from "react";
import { originIcon } from "../lib/notification-format";

/** Severity tint applied to the glyph; the glyph SHAPE names the origin. */
type NotificationFaceKind = "info" | "success" | "warning" | "error";

export interface NotificationFaceProps {
	/** What raised it. The glyph's shape says this; its tint says severity. */
	origin: NotificationOrigin;
	kind: NotificationFaceKind;
	title: string;
	message: string;
	/** Technical context under the body (a live card carries it; a row does not). */
	details?: string;
	/** Right-hand column: the relative stamp, then the unread dot. */
	time: string;
	unread?: boolean;
	/** A count pill above the time (a collapsed stack's member count). */
	count?: number;
	/** Rendered after the time — the feed's "edited" label, a stack's controls. */
	trailing?: ReactNode;
	/** Who sent it, when the note names a sender (a bot's display label):
	 *  a quiet eyebrow above the title, the way the reference centre labels
	 *  a crewmate's notes. Absent for notes no producer attributed. */
	senderLabel?: string;
	/** The sender's own face (a bot's avatar), when the host resolved one.
	 *  Takes the glyph's seat: WHO sent it outranks WHAT kind it is, the way
	 *  the reference centres face a crewmate's notes. Absent → origin glyph. */
	avatar?: ReactNode;
}

export function NotificationFace({
	origin,
	kind,
	title,
	message,
	details,
	time,
	unread = false,
	count,
	trailing,
	senderLabel,
	avatar,
}: NotificationFaceProps): ReactNode {
	return (
		<>
			{avatar ?? (
				<Icon name={originIcon(origin)} className="gui-notification-kind" data-kind={kind} data-origin={origin} />
			)}
			<span className="gui-notification-copy">
				{senderLabel && <span className="gui-notification-sender-label">{senderLabel}</span>}
				<span className="gui-notification-title">{title}</span>
				<span className="gui-notification-message">{message}</span>
				{details && <span className="gui-notification-details-line">{details}</span>}
			</span>
			<span className="gui-notification-trailing">
				{count !== undefined && count > 1 && (
					<span className="gui-notification-stack-count" aria-hidden="true">
						{count}
					</span>
				)}
				<span className="gui-notification-time">{time}</span>
				{trailing}
				{unread && <span className="gui-notification-unread-dot" aria-hidden="true" />}
			</span>
		</>
	);
}
