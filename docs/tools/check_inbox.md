# check_inbox

> Read queued peer messages without blocking.

This is the one peer tool with no dsh counterpart. dsh has no drain-without-blocking call
because its messages are injected automatically at each step boundary and a stranded one
wakes a turn on its own — an agent never has to ask. MusePi keeps that same automatic
delivery **and** `peek`, which reads the mailbox without consuming it so the messages still
arrive through the normal injection path. That capability is a real difference, so it has a
real tool rather than a mode flag on a tool named for a different verb.

## Source
- Entry: `packages/coding-agent/src/tools/coordination/peer-tools.ts` (`CheckInboxTool`)
- Drain: `packages/coding-agent/src/tools/coordination/messaging.ts` (`executeInbox`)
- Renderer: `packages/coding-agent/src/tools/coordination/index.ts` (`checkInboxToolRenderer`)
- Key collaborators:
  - `packages/coding-agent/src/irc/bus.ts` — `IrcBus.inbox(agentId, { peek })`.
  - `packages/coding-agent/src/session/agent-session.ts` — `drainPendingIrcInboxMessages(...)`, the session's queued interrupts and asides.

## Inputs

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `peek` | `boolean` | No | Read without consuming, so the messages still inject normally. |

## Behavior
Returns two sources merged in timestamp order: the bus mailbox (messages whose live
hand-off failed) and the session's queued incoming records.

- Omitting `peek` **consumes** them: they will not be delivered again at the step boundary.
- `peek: true` leaves everything queued.

An empty inbox is flagged `useless`, so it is not shown as a result worth reading.

## Outputs
Single text block plus `details: CoordinationDetails` — `{ op: "inbox", from, inbox }`.
The header reads `N message(s):` when consuming and `N unread message(s):` when peeking.

## Availability
Always registered (`loadMode: "essential"`). Requires an `AgentRegistry` and a caller agent
id; otherwise it returns `Peer messaging is unavailable in this session.`

## Approval
`read`.

## Notes
You normally never need this: peer messages inject on their own. Use it to inspect the
mailbox deliberately — for example to see whether a reply arrived before deciding to keep
working — and `peek: true` when the message should still arrive through normal delivery.