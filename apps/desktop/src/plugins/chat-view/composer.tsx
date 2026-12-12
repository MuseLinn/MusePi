import type { ReactNode } from "react";
import { Composer } from "../../components/Composer";
import type { SlotComponentProps } from "../../lib/slot-host";

/** The chat-view plugin's own input card, the bar seat's default occupant. This
 *  entry itself holds no state: ChatView passes the full composer contract
 *  (hero or session mode) and this renders the unified Composer over it.
 *  Sibling plugins contribute into the `conversation.input.*` seats and
 *  `conversation.composer.dock`; none of them owns the card. */
export default function ComposerPage({ composer }: SlotComponentProps): ReactNode {
	return composer ? <Composer {...composer} /> : null;
}
