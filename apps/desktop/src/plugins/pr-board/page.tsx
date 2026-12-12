import type { ReactNode } from "react";
import type { PrBoardPageNavigation, SlotComponentProps } from "../../lib/slot-host";
import { PrBoardPage } from "./PrBoardPage";

/** Slot adapter: the keyed-main prboard destination → PrBoardPage with the
 *  host's page channel (back only; the board keeps its own project). */
export default function PrBoardPageMount({ rpc, page }: SlotComponentProps): ReactNode {
	const nav = page as PrBoardPageNavigation | undefined;
	return <PrBoardPage rpc={rpc ?? null} onBack={nav?.onBack ?? (() => {})} />;
}
