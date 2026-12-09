/**
 * Client cards for the split-out peer tools.
 *
 * `hub` used to carry messaging behind one `op` switch, and the web client rendered it with
 * `ircRenderer`, which reads `args.op` to pick a branch ("send" / "wait" / "inbox" / "?").
 * After the split each peer tool owns exactly one verb and passes no `op` at all, so a plain
 * `ircRenderer` registration would fall through to the `"?"` branch and lose the card.
 *
 * A server-side renderer never learns the tool name, but this one does — `ToolRenderProps`
 * carries `name`. So one wrapper can read the verb off the name instead of duplicating a
 * renderer per tool.
 */
import type { ComponentType } from "react";
import type { ToolRenderer, ToolRenderProps } from "../types";
import { ircRenderer } from "./irc";

/** Wire tool name → the `op` the legacy messaging card expects. */
const PEER_OPS: Readonly<Record<string, string>> = {
	send_message: "send",
	list_agents: "list",
	check_inbox: "inbox",
};

function withPeerOp(props: ToolRenderProps): ToolRenderProps {
	const op = PEER_OPS[props.name];
	return op === undefined ? props : { ...props, args: { ...props.args, op } };
}

const Summary: ComponentType<ToolRenderProps> = props => <ircRenderer.Summary {...withPeerOp(props)} />;

// Read the optional component out first: JSX cannot use an optional member as a tag.
const PeerBody = ircRenderer.Body;
const Body: ComponentType<ToolRenderProps> | undefined = PeerBody
	? props => <PeerBody {...withPeerOp(props)} />
	: undefined;

/** One card for every peer tool: the messaging look the old `hub` card gave them. */
export const peerToolRenderer: ToolRenderer = { Summary, Body };
