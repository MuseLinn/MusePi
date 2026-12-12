import type { ReactNode } from "react";
import type { SlotComponentProps } from "../../lib/slot-host";
import { NotesPane } from "./NotesPane";

/** Slot adapter: the panel.tab.notes seat → NotesPane with the host's
 *  knowledge channel (show requests + todo hand-off). */
export default function NotesPanelPage({ rpc, cwd, sessionId, knowledge }: SlotComponentProps): ReactNode {
	if (!rpc) return null;
	return (
		<NotesPane
			rpc={rpc}
			cwd={cwd ?? ""}
			sessionId={sessionId ?? null}
			showPlanRequest={knowledge?.showPlanRequest}
			showNoteRequest={knowledge?.showNoteRequest}
			onSendTodoToNewSession={knowledge?.onSendTodoToNewSession}
		/>
	);
}
