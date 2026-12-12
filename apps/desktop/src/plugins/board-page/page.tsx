import type { ReactNode } from "react";
import type { BoardPageNavigation, SlotComponentProps } from "../../lib/slot-host";
import { BoardPage } from "./BoardPage";

/** Slot adapter: the keyed-main board destination → BoardPage with the
 *  host's page channel (back, jump consumption, board-to-chat hand-off). */
export default function BoardPageMount({ rpc, cwd, page }: SlotComponentProps): ReactNode {
	if (!rpc) return null;
	const nav = page && "onChatCreate" in page ? (page as BoardPageNavigation) : undefined;
	return (
		<BoardPage
			rpc={rpc}
			cwd={cwd}
			onBack={nav?.onBack ?? (() => {})}
			jumpId={nav?.jumpId}
			onJumpConsumed={nav?.onJumpConsumed}
			onChatCreate={nav?.onChatCreate}
		/>
	);
}
