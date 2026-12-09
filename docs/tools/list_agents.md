# list_agents

> Discover the peer agents this session can message, and what each is doing now.

Read-only and parameterless. Address peers by the exact id this returns — never invent a
name; a broadcast (`send_message` with `to: "all"`) is the only way to reach an id you
have not listed.

## Source
- Entry: `packages/coding-agent/src/tools/coordination/peer-tools.ts` (`ListAgentsTool`)
- Roster: `packages/coding-agent/src/tools/coordination/messaging.ts` (`executeList`)
- Renderer: `packages/coding-agent/src/tools/coordination/index.ts` (`listAgentsToolRenderer`)
- Key collaborators:
  - `packages/coding-agent/src/registry/agent-registry.ts` — process-global agent directory and status.
  - `packages/coding-agent/src/irc/bus.ts` — unread counts per mailbox.

## Inputs
None. The schema is empty on purpose: a discovery call has no options, and a field here
would be a mode switch the tool's name does not describe.

## Behavior
Lists every peer visible to this session, with each row's id, display name, kind, status,
unread message count, and last activity. The roster is conversation-scoped: another
session's main agent is not a peer, and advisors are excluded from every agent-facing
surface.

Addressing `Main` is relative — the bus resolves it through the caller's own lineage, so
it always lands on the main agent of the caller's conversation.

## Outputs
Single text block plus `details: CoordinationDetails` — `{ op: "list", peers?, agents? }`.

## Availability
Always registered (`loadMode: "essential"`). Requires an `AgentRegistry` and a caller
agent id; otherwise it returns `Peer messaging is unavailable in this session.`

## Approval
`read`.

## Notes
A subagent spawned by `task` inherits the same registry, so a child that needs to talk to
its siblings lists them here rather than assuming ids.