import { ChatView } from "@musepi/client-ui-conversation/src/client/ChatView";
import type { ReactNode } from "react";
import type { SlotComponentProps } from "../../lib/slot-host";

/** Render the host-owned session contract without creating a second state owner. */
export default function ChatViewPage({ chatView }: SlotComponentProps): ReactNode {
	return chatView ? <ChatView {...chatView} /> : null;
}
