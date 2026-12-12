import type { ReactNode } from "react";
import type { SlotComponentProps } from "../../lib/slot-host";
import { TrajectoryView } from "./TrajectoryView";

/** Slot adapter: the panel.tab.trajectory seat → TrajectoryView with the
 *  host's trajectory channel (entry window, paging, branch navigation). */
export default function TrajectoryPanelPage({ trajectory }: SlotComponentProps): ReactNode {
	return (
		<TrajectoryView
			entries={trajectory?.entries ?? []}
			fullEntries={trajectory?.fullEntries}
			pathEntries={trajectory?.pathEntries}
			fullLoading={trajectory?.fullLoading}
			fullError={trajectory?.fullError}
			onLoadOlderHistory={trajectory?.onLoadOlderHistory}
			modelId={trajectory?.modelId}
			roundDurations={trajectory?.roundDurations}
			onJumpToEntry={trajectory?.onJumpToEntry}
			leafId={trajectory?.leafId}
			activePathIds={trajectory?.activePathIds}
			onBranchTo={trajectory?.onBranchTo}
			onSwitchTo={trajectory?.onSwitchTo}
			onForkAt={trajectory?.onForkAt}
		/>
	);
}
