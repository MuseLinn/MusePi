import type { ReactNode } from "react";
import type { ScheduledTasksPageNavigation, SlotComponentProps } from "../../lib/slot-host";
import { ScheduledTasksPage } from "./ScheduledTasksPage";

/** Slot adapter: the keyed-main scheduled destination → ScheduledTasksPage
 *  with the host's page channel (back, preselected task, open-session). */
export default function ScheduledTasksPageMount({ rpc, page }: SlotComponentProps): ReactNode {
	const nav = page && "initialTaskId" in page ? (page as ScheduledTasksPageNavigation) : undefined;
	return (
		<ScheduledTasksPage
			rpc={rpc ?? undefined}
			onBack={nav?.onBack ?? (() => {})}
			onOpenSession={nav?.onOpenSession}
			initialTaskId={nav?.initialTaskId}
			newForBot={nav?.newForBot}
		/>
	);
}
