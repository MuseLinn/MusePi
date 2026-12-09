# send_message

> Deliver one message to a peer agent, or broadcast to every live peer.

One verb. dsh names its peer tools one per verb (`send_message`, `list_agents`,
`wait_agent`), and this follows it: discovery is `list_agents`, reading the mailbox
without sending is `check_inbox`.

## Source
- Entry: `packages/coding-agent/src/tools/coordination/send-message.ts` (schema, `SendMessageTool`)
- Delivery: `packages/coding-agent/src/tools/coordination/messaging.ts` (`executeSend`)
- Renderer: `packages/coding-agent/src/tools/coordination/index.ts` (`sendMessageToolRenderer`)
- Model-facing prompt: `packages/coding-agent/src/prompts/tools/send-message.md`
- Key collaborators:
  - `packages/coding-agent/src/irc/bus.ts` — process-global `IrcBus`: per-agent mailboxes, delivery, waiter matching.
  - `packages/coding-agent/src/registry/agent-registry.ts` — process-global agent directory and status.
  - `packages/coding-agent/src/registry/agent-lifecycle.ts` — revival of parked recipients on direct send.
  - `packages/coding-agent/src/session/agent-session.ts` — `deliverIrcMessage(...)`: recipient-side injection and wake turns.

## Inputs

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `to` | `string` | Yes | Recipient agent id, or `"all"` for broadcast. |
| `message` | `string` | Yes | Message body. Empty-after-trim is rejected. |
| `replyTo` | `string` | No | Id of the message being answered. |
| `await` | `boolean` | No | After delivery, block until the next message from that peer arrives. Invalid with `to: "all"`. |
| `timeoutMs` | `number` | No | `await`: milliseconds; `0` waits indefinitely. Defaults to `irc.timeoutMs`. |

## Behavior
- Fire-and-forget by default: the call never blocks. Sending wakes an `idle` or `parked` recipient; parked revival is the only resume primitive — `task` has no `resume` parameter.
- Broadcast (`to: "all"`) reaches every live peer except the caller, advisors, and the main agent of another conversation.
- When async execution is disabled, a busy recipient auto-replies through an ephemeral side turn.
- A running recipient receives the message as a non-interrupting aside (`irc:incoming` custom messages, `prompts/system/irc-incoming.md`); it is injected at the recipient's next step boundary. A stranded aside wakes a turn on its own.

## Outputs
Single text block plus `details: CoordinationDetails` — `{ op: "send", to?, receipts?, waited? }`.
- `receipts` — one per recipient: `injected`, `woken`, `revived`, or `failed`.
- `waited` — the round-trip reply when `await: true` settled; `null` when it timed out.

## Availability
Always registered (`loadMode: "essential"`). Requires an `AgentRegistry` and a caller agent id; otherwise it returns `Peer messaging is unavailable in this session.`

## Approval
`read` — a DM reaches another agent's context, never the filesystem.

## Limits & Caps
- Mailboxes: 100 messages per agent (`MAILBOX_CAP`); oldest dropped beyond the cap.
- `irc.timeoutMs` default `120_000`; `0` disables it; negative/non-finite values fall back to the default.

## Errors
Text error results (`isError: true`), not throws: messaging unavailable, missing `to`/`message`, self-send (`Cannot send a message to yourself.`), `await` with `to:"all"`.
Per-recipient delivery failures surface as `failed` receipts; the call is `isError` only when nothing was delivered.