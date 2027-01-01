/** `yield` — structured data handed back by a subagent at the end of its run. */
import type { ReactNode } from "react";
import { JsonBlock, ResultText } from "../parts";
import type { ToolRenderer, ToolRenderProps } from "../types";
import { argsDigest } from "../util";

function Summary({ args }: ToolRenderProps): ReactNode {
	return <span>{argsDigest(args.data ?? args)}</span>;
}

function Body({ args, result }: ToolRenderProps): ReactNode {
	return (
		<>
			{args.data !== undefined && <JsonBlock value={args.data} maxLines={12} />}
			<ResultText result={result} maxLines={6} />
		</>
	);
}

export const yieldRenderer: ToolRenderer = { Summary, Body };
