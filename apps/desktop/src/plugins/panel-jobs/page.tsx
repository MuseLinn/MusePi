import type { ReactNode } from "react";
import type { SlotComponentProps } from "../../lib/slot-host";
import { JobsPane } from "./JobsPane";

/** Slot adapter: the panel.tab.jobs seat → JobsPane with the host's jobs
 *  visibility channel (poll only while the right panel is open). */
export default function JobsPanelPage({ rpc, sessionId, jobs }: SlotComponentProps): ReactNode {
	if (!rpc || !sessionId) return null;
	return <JobsPane rpc={rpc} sessionId={sessionId} visible={jobs?.visible ?? false} />;
}
