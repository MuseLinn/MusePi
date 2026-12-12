import type { ReactNode } from "react";
import type { SlotComponentProps } from "../../lib/slot-host";
import { ReviewPane } from "./ReviewPane";

/** Slot adapter: the panel.tab.review seat → ReviewPane with the host's
 *  review channel (transcript entries, turn-files reveal, open-file). */
export default function ReviewPanelPage({ rpc, cwd, sessionId, review }: SlotComponentProps): ReactNode {
	if (!rpc) return null;
	return (
		<ReviewPane
			rpc={rpc}
			cwd={cwd ?? ""}
			sessionId={sessionId ?? null}
			entries={review?.entries ?? []}
			reviewRequest={review?.reviewRequest}
			onOpenFile={review?.onOpenFile ?? (() => {})}
		/>
	);
}
