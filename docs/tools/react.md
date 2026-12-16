# react

> Reacts quietly to a message in this conversation with one emoji. A reaction is light feedback only — it never starts a turn, never answers an approval or question card, and is not an approval.

## Source
- Entry: `packages/coding-agent/src/tools/react.ts`
- Model-facing prompt: the tool `description` in the entry above (no separate prompt file)
- Key collaborators:
  - `packages/coding-agent/src/bots/reactions.ts` — the reactions store behind the tool: one reaction per reactor per message, setting replaces the reactor's previous emoji, clearing removes only theirs. Quick picks (`REACTION_EMOJI`) live there.
  - `packages/wire/src/reactions.ts` — `normalizeReactionEmoji`, the shared structural validation: exactly one emoji grapheme, with skin tones and presentation suffixes folded to the base emoji and ZWJ sequences counting as one grapheme.
  - The daemon injects the `ReactHandle` seam (`handle.react(...)`) into `createReactTool`; the tool itself holds no store state.

## Inputs

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `emoji` | `string` | Yes | Exactly one emoji. Any single emoji is accepted; skin tones and presentation suffixes normalize to the base emoji. Quick picks: 👍 👎 ❤️ 😂 😮 😢 🙏. |
| `on` | `boolean` | Yes | `true` records this bot's reaction; `false` removes it. Repeating the same state is safe and reports itself unchanged. |
| `messageId` | `string` | No | Target entry id in this session. Omit to react to the newest user message. |

## Outputs
- `content[0].text` is JSON:
  - success: `{ ok: true, entryId, changed, ownEmoji?, note }` — `note` states whether the reaction was recorded, removed, already recorded, or unchanged.
  - failure: `{ ok: false, error }` — for a non-emoji pick the error names the quick picks; for a missing target it carries the handle's error.
- The result echoes the standing reaction (`ownEmoji`) when one remains after the call, so a removal that leaves nothing says so instead of implying silence.

## Behavior
- Quiet feedback only: no turn is started, nobody is woken, and a reaction never settles an approval or question card addressed to the bot. Use it for a light acknowledgement or a feeling that does not deserve a turn — not as a substitute for answering.
- Targeting is explicit: `messageId` when a specific message is meant (ids come from the transcript/thinking), otherwise the newest user message in this session.
- One reaction per bot per message: setting a new emoji replaces this bot's previous one on that message; the person's own reaction and other bots' reactions are separate entries and are never touched.
- The reverse direction is separate from this tool: the person's 👍/👎 on the bot's newest message can settle a still-pending question (👍 = the yes-like option or "Yes", 👎 = no-like or "No") and a 👍 can settle a parked computer handoff as done. Recording a reaction through this tool never does either.
- Approval: tier `write`, policy `allow`; the tool loads with the essential toolset.
