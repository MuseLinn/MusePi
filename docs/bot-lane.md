---
layout: default
title: Bot lane
status: living
summary: The bot session lane — identity directory, workspace rules, the one-conversation-per-bot contract, and how hosts and peers read it.
scope:
  - packages/coding-agent/src/bots
  - packages/coding-agent/src/daemon/services/bot-service.ts
  - packages/coding-agent/src/daemon/session-host.ts
  - packages/coding-agent/src/tools/bot-team.ts
  - packages/coding-agent/src/daemon/session-list-kind.ts
  - packages/wire/src/index.ts
  - apps/desktop/src/plugins/bot-lane
---

# Bot lane

English | [中文](bot-lane.zh-CN.md)

A session lane answers "what kind of session is this, and whose is it". MusePi has two: **coding** is a working directory's session, grouped with the other sessions of that directory; **bot** belongs to a named identity that keeps one continuous conversation in a workspace of its own. A bot session never joins a project group, even when its workspace is a project directory.

The lane is recorded by the daemon, not inferred by clients. `session.list` and the collab `workspace` frame both report it in the same two fields, so the desktop shell and the peer clients agree without each one re-deriving it.

## The two lanes

| | Coding | Bot |
| --- | --- | --- |
| Session `kind` | `coding` | `bot` |
| Session `owner` | `{ kind: "project", id: <cwd> }` | `{ kind: "bot", id: <botId> }` |
| `agentRole.id` | `coder` (task children: `subagent`; advisor records: `advisor`) | `bot`, with the bot's name |
| Session list | Grouped by project and time | The bot's own row; never in a project group |
| New session | A first-class action | Does not exist; the bot's existing session is reused |
| Tool cards in the transcript | Per `display.hideToolActivity` (shown by default) | Hidden by default; a failed call always shows |
| Working directory | The caller's `cwd` | The identity's workspace |

Both fields are absent on older sessions and absent from an older host's frames. `kind` absent reads as `coding`; `owner` absent reads as the project owner of the row's `cwd`. Nothing is migrated: readers always resolve an answer, writers only write real values.

## A bot's identity

A bot is a directory under the agent data dir:

```
<agentDir>/bots/<id>/
  bot.json        machine fields
  IDENTITY.md     name, self-reference, tone
  SOUL.md         boundaries and style
  USER.md         the user it serves
```

`<agentDir>` is the agent data directory (`~/<PI_CONFIG_DIR or .musepi>/agent`; `PI_CODING_AGENT_DIR` overrides it outright). The directory name is the identity — every read and write goes through the requested id, and the `id` inside `bot.json` is a copy. An id is one path segment of `A-Za-z0-9._-` and may not start with a dot, so an id can never point outside `bots/`.

`bot.json` carries `id` and `name`, plus the optional `avatar`, `color`, `preset`, `model` and `workspace`. `model` uses the same `provider/id:effort` spelling as a session's own model field. The three markdown files are read one at a time and a missing file reads as an empty string, so editing one never disturbs the others.

`preset` is the identity's agent preset and is applied when the session is created; `workspace` is the identity's working directory (below). The remaining optional fields are carried by the identity and listed by `bot.list`/`bot.get`; the create path does not apply `model`, `avatar` or `color` (it does apply `preset` and `workspace`, which the session needs to exist at all). The three persona markdown files ARE assembled: a bot session appends them to its system prompt as one section, `SOUL` then `USER` then `IDENTITY`, after the desktop interface note. A blank file contributes no heading, and a persona that cannot be read contributes nothing rather than failing the session.

### Local agent engines

A bot can bind to a local coding CLI with `engine: "local:<engineId>"` (ACP, Claude stream-json, or Codex app-server; named profiles use `local:<engineId>@<profileId>[/<model>]`). `bot.upsert` refuses unknown, undetected or undrivable engines; a bound session synthesizes the credential-free `local/<engineId>` model and drives the CLI through a per-session `local-acp` stream, so the built-in model is not used and binding clears the identity's stale `model`. The Local agents settings pane lists detection, sign-in, profiles, custom entries and enumerated models; Windows prefers the npm/bun `.cmd` shim over a sibling `.exe`. Model discovery gives listings their own larger output cap and a bounded per-engine budget; when a CLI's `models` command fails or is empty, an ACP engine falls back to its session `model` config option, and the picker re-probes a model-capable row whose cached list was empty. A local binding stores its thinking effort separately in `effort` (DS Bot `model` + `effort` shape); the effort ladder is read lazily through `models.detail` for `local:…` selectors from the engine's ACP config option, shows the engine-default rung without a synthetic `auto`, and stays hidden when the engine advertises none. Changing `effort` is pushed to a live ACP session when possible and otherwise reaches the next started session. The engine-switch confirmation names the target engine and model (or engine default), keeps slashy model ids intact, and shows local warnings only when the target route is local. The Bot model picker presents the built-in engine and each local agent engine as sibling rail categories (status dot, state/hint line, CLI default + enumerated models per engine; search scoped to the active category; ←/→ switches categories; the Local Agent settings footer appears only for local categories) and shares the workbench model rail's geometry, sliding thumb, hover tip and scroll-shadow contract (W549). Its `BotEngineBadge` marks come from `@lobehub/icons` Mono components for every built-in engine covered by icons 6.16 — Claude Code, Codex, Devin, Cursor, GitHub Copilot, Gemini CLI, Antigravity, OpenCode, Cline, Kilo Code, Goose, Grok, Kimi, Qwen, CodeBuddy, Qoder, Minimax, Zhipu for GLM Agent, Kiro, Mistral Vibe and Junie, with Windsurf mapped for future ids — at the same 19px disc / 11px glyph. Custom engine ids, named-account `@profile` bindings and the built-ins without a LobeHub mark in 6.16 (`factory-droid`, `auggie`, `iflow`) keep the two-letter monogram. The built-in category's provider-chip filter (`All` + one workbench `ModelBrandIcon` chip per provider, radiogroup arrow keys, search composed, reset on category switch/reopen, hidden on local categories) is recorded in `docs/gui/model-menu.md`. Local engines also report per-turn accounting: ACP `PromptResponse.usage` / `usage_update` (`used`, `size`, USD `cost`), Codex `thread/tokenUsage/updated` plus `modelContextWindow`, and Claude `result` usage/`total_cost_usd`/`duration_ms`/`modelUsage[*].contextWindow` reach the transcript usage footer and popover and `session.contextUsage` (ContextRing and `/context` window, cache hit, spend); duration and TTFT are measured when unreported, and a turn with no reported token usage keeps the footer hidden instead of showing zeros.

### Writing an identity

`bot.upsert` **replaces the whole identity**. It writes exactly the fields it is handed, so a call that omits `preset`, `model` or `workspace` clears them. There is no field-level patch: a patch cannot express "clear this one", and every omitted field would need a default decided in one more place that knows the identity's shape. A caller changing one field reads the identity with `bot.get` first and sends it back whole.

The service validates before writing: the id and a non-blank `name`, the same string-only optional fields the store reads back, and a `workspace` the create path would accept — a bot that could never start its session is never minted.

`bot.delete` removes the bot's whole footprint: every session it owns (branches promoted out of its conversation included), its routines disabled (never deleted — they stay visible and stop firing into nothing), its scoped memory cleared, delegation records naming it removed, its name scrubbed from group memberships (a room it alone populated is deleted with it), its daemon-assigned default workspace, and finally the identity directory. An **explicit** workspace is left alone: it may be a real project directory. A running turn is not torn down — the host prechecks every session in scope and refuses before mutating anything, so a delete during a turn leaves the bot intact. Deleting an unknown id answers `{ ok: false }` instead of failing; the main bot cannot be deleted.

## A bot's workspace

The workspace is separate from the identity. A bot that worked inside its own identity directory could rewrite `bot.json`, its preset and its tool permissions.

- **Root**: `MUSEPI_BOT_WORKSPACE` when set to a non-blank value, otherwise `<agentDir>/workspace`.
- **Default directory**: `<root>/<id>`, created by the session-create path. Resolution alone never creates it.
- **Explicit directory**: `bot.json.workspace` may point anywhere, including a project directory. It must be an absolute path and it must already exist; a relative path or a missing folder is a request error, not a fallback to the default.
- **Refusals**: a path inside `<agentDir>/bots`, or inside `<agentDir>` but outside the workspace root. Both are refused with the offending path named, because the identity tree is the one place a bot must never write, and the agent data dir otherwise holds the preset and tool configuration the bot runs with.

`bot.upsert` applies the same resolver at write time, so a workspace the create path would refuse cannot be stored either.

## One conversation per bot

`session.create { botId }` is idempotent for a bot: when a session already carries `owner: { kind: "bot", id }`, the call returns that session's id instead of creating a second one. The owner marking is the only criterion — a project session that happens to run in the same directory is not the bot's.

The identity owns everything the caller could otherwise override:

- an unknown `botId` fails before anything is created;
- `cwd` is refused, because it could put the bot inside its own identity directory;
- `additionalDirectories` is refused rather than silently dropped, because it would add a root to the workspace the identity owns;
- an `agentPreset` that disagrees with the identity's `preset` is refused; an empty bot preset counts as absent, so the caller's preset stands.

Two concurrent creates for the same bot share one in-flight promise, so a double click cannot mint two sessions. A later `session.create { botId }` after the session was closed returns the persisted session, not a new one.

### Conversation parts

One continuous conversation may span several underlying sessions (parts): `bot.json` carries machine fields `currentSessionId` (the live part) and `parts[]` (archived parts, oldest first), written only by the dedicated `setBotCurrentPart` route and carried over untouched by whole-replace `bot.upsert`, like the boolean flags. `findBotSession` prefers the pointer and falls back to the legacy owner scan when it is absent or stale, so older bots need no migration.

`bot.newPart { id }` begins the next part: it refuses with `{ ok: false, reason }` while the current part is streaming or has pending approvals (a switch happens between turns, never through one); otherwise it mints a fresh session under the same identity, archives the outgoing one whole (it stays searchable in the session store), flips the pointer, and seeds the new part with a handoff pack delivered as a hidden `part-handoff` custom message (the previous part's compaction summary plus its ten most recent exchanges, truncated; bot memory continuity rides the resident injection and does not depend on the pack). The `bot_history` tool (bot sessions only) is the model's read-back path into archived parts: keyword search across every part over the materialized FTS5 index, or browse one part's messages — the handoff pack names it so a fresh part knows where the rest of the conversation lives. At an 80%-of-window context-water mark the next quiet moment runs the steward check: a tiny/smol-role judge model reads the recent tail and decides — work settled → switch; work still in flight → compact in place and continue (switching only if compaction still leaves the part at the 95% hard line, which switches unconditionally). Judge failure at idle defaults to switch. A new run starting meanwhile cancels the check. In the chat view the parts stitch back into one stream: scrolling to the top past the current part's own history loads the previous part above it (parent-pointer seam in the GUI view only), then pages deeper into that part via its own `session.history` cursor before crossing to the next older part, so the conversation reads as one continuous chat. Rooms share the same machinery: the room identity carries the same pointer/archive fields, `group.newPart` rotates the shared timeline (between turns only), and the same steward governs automatic rollover. The manual entry is the chat `/new-part` command (aliases `/换段`, `/新的一段`, `/换到新的一段`), offered by the composer only in the bot's current part and intercepted GUI-side like `/btw`; it calls the same RPC and opens the new part.

## Listing and grouping

`session.list` rows carry `kind`, `owner` and `agentRole`. The bot's readable name is resolved **daemon-side** at listing time from `bot.json` behind a 3 s name cache, so a client never reads the store itself and a renamed bot shows its new name within the cache window plus one list refresh. A row whose name cannot be read keeps the lane and drops only the name.

A row counts as a bot row only when `kind` and `owner.kind` agree. A half-marked row (one of the two saying `bot`) is reported as a coding row with the `coder` role rather than guessed at.

Rows whose `owner.kind` is `bot` are excluded from project grouping and from the implicit-project backfill that turns known session directories into projects. A bot pointed at a project directory therefore does not appear inside that project, and its workspace does not become a project of its own.

## The transcript's lane

A bot conversation reads as a chat, not as a run log, so its tool steps are hidden by default — the opposite of the workbench, whose tool calls ARE the work. The lane's switch is `display.hideToolActivity.bot` (Appearance → Display, beside the workbench's own), defaulting to hidden; turning it off shows the steps for anyone who wants to follow what the bot did.

A failed call is shown either way. That rule lives in `toolRowHidden` and is not a preference: hiding a failure turns a broken step into silence, which is exactly the fact a person needs.



`Transcript` takes `lane?: "workbench" | "bot"` (default `workbench`); the host passes `toolLaneOf(agentRole)` from the row it is rendering. The two lanes answer the tool-activity question differently, because a coding session's tool calls are its content while a bot's are its process:

- the bot lane hides tool call cards by default, even when the workbench shows them;
- the lane reads its own preference, `hideBotToolActivity`, which is unset in every shipped profile: nothing in settings exposes it yet, so the default stands and a bot transcript hides tool cards;
- a failed call is never hidden — hiding it would turn a broken step into silence;
- with cards hidden, consecutive rows are not summarized either, since a summary line would be the only trace left and would read as a missing card.

## Message reactions

Reactions are chat transcript state. `session.reactionToggle` writes the pick to the person's sidecar (`reactions.json`) and, when the pick changed, leaves the bot one quiet `bot-reaction` context note (`display:true`, converted to a `developer` message for the model): `(The user reacted ❤️ to your message “…”)` or `(The user removed their reaction from your message “…”)`. A 👍/👎 newly left on the newest assistant message is answer settlement instead — it resolves a pending ask or parked computer handoff — and adds no note. When no ask/handoff settles, a newly added 👍 on the newest assistant message of a live, idle session with no pending user card and no reaction wake in the last 30 seconds also wakes one short follow-up turn (OMB caliber): the quiet note lands first, then a hidden affirmative instruction tells the model that 👍 means yes/go ahead if the message asked or proposed something, or a brief confirmation only if it merely reported something. The toggle RPC returns right away; a failed wake is logged and swallowed, leaving the quiet note.

- The transcript addresses messages by view key (`messageKey`: `role:timestamp`), while a persisted SDK entry carries its own hex id; excerpts and settlement accept either, so a real GUI toggle quotes the right message.
- Except for the 👍 wake above, a toggle never starts a turn or steers a streaming run: while busy, inside the wake cooldown, on an older message, or on withdrawal the note stays quiet context for the next request. The wake never queues behind a busy turn. A live session gets the note through `AgentSession.appendContextMessage` (append and persist once, no queue); while a run is in flight the next model request picks it up through the before-model context hook, and live frames are emitted once the session settles. Removing or changing a reaction is another note, in order; repeated identical toggles are no-ops.
- An idle-closed, budget-evicted or pre-restart session has no live agent to append to. The note waits in a durable outbox (`reaction-notes.json`); activation flushes it into the reopened transcript before the session is built, and a live session's run/turn boundaries flush anything still queued. `details.noteId` makes both paths idempotent — a retry never appends a second note. A 👍 never activates a closed session for the wake; it waits in the outbox like any other note.
- Delivery failures are logged and the note stays queued for retry; nothing is silently swallowed.

## Bot RPC

| Method | Params | Result |
| --- | --- | --- |
| `bot.list` | `{}` | `BotIdentity[]`, sorted by id |
| `bot.get` | `{ id }` | `BotIdentity \| null` |
| `bot.upsert` | one `BotIdentity`-shaped object | `{ ok: true }` |
| `bot.flags` | `{ id, pinned?, main?, hidden? }` | `{ ok: true, pinned, main, hidden }` |
| `bot.persona` | `{ id }` | `{ identity, soul, user }` |
| `bot.personaWrite` | `{ id, part, text }` | `{ ok: true }` |
| `bot.delete` | `{ id }` | `{ ok: boolean }` |
| `bot.sections` / `bot.sectionsSave` | `{}` / `{ sections }` | the lane's custom sections (named bot groups, panel order) — read, and whole-document replace (ids minted server-side when absent; every named bot must exist) |
| `bot.works` | `{ id? }` | delegation records involving that bot (from/to names resolved; newest first, capped at 50) — the GUI works surface's read side |
| `bot.workCancel` / `bot.workResume` / `bot.workAbandon` | `{ workId }` | person-initiated delegations actions, forwarded to the host with the work's own party as actor |
| `bot.workNudge` | `{ workId, text }` | send the person a note into the working receiver's turn (`message_bot` tell semantics, `re <work>` context) |

`bot.flags` is its own route rather than fields on `bot.upsert` because an upsert replaces the whole identity: a rename that did not resend a flag would silently clear it. An upsert carries the stored flags over instead, so the gestures never interact. All three marks share one route because they are three fields of one `bot.json` — a route per flag would have each write read the other two's older value and overwrite it. Every field is optional and an omitted one is left alone.

`bot.persona` / `bot.personaWrite` are the bot's own voice: three markdown notes (`SOUL`, `USER`, `IDENTITY`) that `renderBotPersona` folds into one prompt section when a session is created or reactivated. They are written PER PART, for the same reason `bot.flags` is its own route — editing `SOUL` must not have to resend `IDENTITY`, and a whole-persona write would make one edit a chance to lose the other two. A note that has never been written reads as an empty string, which contributes nothing to the prompt.

`main` marks the bot the lane opens by default. At most one bot is main: setting it clears every other bot's mark in the same write, so no client can observe two mains. Clearing an unknown id succeeds (a panel may drop a mark another window already removed); setting one fails.

`hidden` keeps a bot out of the lane's list **without deleting anything**: the identity, its conversation and its workspace stay, `bot.list` still returns it, and the search still finds it. A hidden surfaced as a delete would be a lie, and the reference says so in the switch's own hint. The main bot cannot be hidden — it is how the lane opens — and promoting a hidden bot un-hides it in the same write, because "default entry" and "put away in the list" are contradictory facts. All three marks survive an identity write: `bot.upsert` replaces the record's own fields, so it carries the stored `pinned`, `main` and `hidden` over rather than clearing them. Editing a bot's name, model or folder must not silently un-hide it, which would put it back in a list the person had deliberately shortened.

The service broadcasts nothing. A surface that shows the bot list polls it, and the lane's one cross-cutting read — the name on `session.list` rows — reads the store on its own cache.

## Choosing who answers

Four rules decide which member answers a line, and only the fourth needs anything beyond the room's own members:

- **A named bot** answers a line that addresses it.
- **Everyone** takes a turn, in member order.
- **Only when mentioned** keeps the room silent otherwise.
- **Let a model decide** asks a decision service; with no usable answer the room falls back to the chosen bot rather than stalling.

The four rules are one segmented row with a single line under it describing the rule that is actually chosen — the reference's shape. Four rows each carrying their own sentence spent eight lines explaining three rules nobody had picked, which is the density problem a settings pane has to avoid: a person scanning for one setting should not have to read the others.

The decision service is configured by two model-tab settings under the **Groups** heading, and either one alone is enough:

| Setting | Meaning |
| --- | --- |
| `groups.deciderModel` | A `provider/id` the app can already talk to. Empty means "ask the endpoint instead". |
| `groups.deciderEndpoint` | A gateway speaking JEV `/systemone` or OpenAI `/decisions`. Its key comes from `MUSEPI_DECIDER_KEY`, because a credential does not belong in a plain-text settings file. |

The endpoint wins when both are set, because whoever configured a gateway on that machine expects it to be used rather than whatever the shell happened to export. Setting neither is a valid state: `auto` then falls back immediately, and the three deterministic rules never consult either.

## Message layout

Appearance → Messages carries four settings, matching the reference: **layout** (bubble or flat), **bubble width**, **text width** when flat, and **show thinking**. A bot or room conversation starts on bubble — several voices in one timeline need their own shape to be told apart — while the workbench keeps flat, which is what it always drew.

The setting is about the **model's** reply, not the person's: what the person typed stays a bubble in both layouts, because that is their own line of speech and re-spacing the answers should not change it.

The layout reaches the transcript as a `data-message-layout` attribute and a `--message-w` custom property on the transcript root, not as a prop on every row: the rows are memoized and virtualized, so a width change should restyle the column rather than remount every message body. The cap sits on the **message**, so the avatar track keeps its width in both layouts.

## Groups

A group is a set of bots sharing one timeline — not a bot with extra members. Each member keeps its own session, so its persona, model and working folder stay its own; the room holds the one conversation everyone reads.

`SessionKind` gains `"group"`, and `owner` names the room, so a room's timeline is found by the same owner rule as a bot's (`groups/session-lookup.ts` — one lookup for both, because they ask the same question). A room has one workspace of its own, `<agentDir>/workspace/<id>`; putting the shared transcript inside a member's folder would file it under that member.

### Speaking in a room

`group.send` runs a turn: the person's line is written to the room's timeline first, then the routed member (or members) take a turn **in their own session** and their replies are written back. That is the whole point of the design — a member answers in its own voice, with its own model, tools and folder, and the room holds what everyone read.

The room prompt is an internal hidden turn, never a user message: it reaches the member as a synthetic developer prompt (`AgentSession.prompt(..., { synthetic: true })`), so it is absent from the member's user transcript and from the composer's steering/follow-up queue. Room turns for one member are serialized and deduped while pending; a busy member finishes its current turn (tools are not interrupted by the room's context) and only then receives the next room turn. The room's name, notice, goal, open to-dos, open task board and address reason still travel with every prompt.

Members run one after another, not in parallel: a room is one timeline, and two replies written at once interleave into something that reads like two people talking over each other. One member failing does not cost the room the others' answers; the failure is reported and the rest of the round continues. A member whose turn produced no prose (a tool-only turn) leaves no line rather than an empty bubble.

### Persisting a room's lines

A room line is written twice, on purpose: `sendCustomMessage` puts it in the SDK's own session file (so the room survives a restart and the transcript can be resumed), and a `message_start` event with a custom-role body puts it in the daemon's view store (so a client sees it). The second is not redundant — the view store is written from the event stream, and a custom message emits none.

`message_start` rather than `custom_message`: `MaterializedView.apply` has no `custom_message` branch and silently falls through `default: break`. Entry ids come from a counter, not `Date.now()`, because a person's line and the answering member's land in the same millisecond and the view keys entries by id.

### Room settings

A room's name, its shared notice and its answering rule are editable after creation, from the row's menu — in a **right pane**, not a dialog. Both references present room settings beside the conversation (OpenMausBot's `RoomPanel`, DS Bot's 320px details pane), and the shape is the point: settings you glance at and change while the room is still on screen. A modal covers the thing being configured and makes every field a round trip.

The pane opens with the room's hero — the members' faces, the name, the member count — then its fields as cards, one per block, each titled by its own label. The four answering rules are one segmented row with the chosen rule's sentence under it, not four rows of label-plus-explanation. The notice is the room's one shared instruction — every member reads it before speaking — which is why it is not folded into any member's persona.

Every field writes immediately — text on blur/Enter, picks and ticks on click — reading the room fresh and writing the whole identity per change, because `group.upsert` replaces the record: a write projected from the form's fields would clear `memberIds`, and a room without members cannot route at all. One write model for the whole pane (todos included); there is no Cancel/Confirm split where one half commits and the other discards. The two rules that name a bot (`member`, `auto`) take a picker over the room's own members rather than a text field — the daemon refuses an id outside the room, and typing one only produces that refusal.

### Membership

The settings pane also manages who is in the room, right after the hero — the room IS who is in it, so that is the first thing to change. Two rules:

- **A member is also a way into its own conversation.** Each row carries a chat action, revealed on hover or keyboard focus like the lane's row verbs, so the roster still reads as a form. It is offered only for a bot that still exists — a stale member can be removed but not opened, because there is no conversation behind it.
- **A current member the roster no longer lists is still shown.** A deleted or stale bot that is still a member must stay removable; dropping it from the list would leave the room holding it forever.
- **A tick writes immediately, and refused shapes refuse out loud.** Removing the last member (or leaving a direct chat with other than two) toasts why and applies nothing — the room never sits in an unroutable state, and the refusal is the feedback.

A removal re-derives a `member` responder whose bot just left, in the same write, so the file never carries a pointer at someone who left.

### A room's faces

A room's header capsule shows its members as a face stack, and the member count decides the arrangement: one face at full size, two side by side, three in a fan with the middle one raised, and four or more as `3 + N`. The badge is not a fallback — four 22px faces in a 40px slot are three pixels each and carry no identity, where `+5` is information.

**A group room wears the same single-row capsule as a DM head (W447).** The room's header is one centered capsule inside the same island body: the member face stack beside the room name (a live goal objective swaps into the name line; the room name stays on the tooltip), with a trailing chevron that brightens on hover and flips while the details tab is open; clicking it opens the room's details as the old pill did. The two-line island's `群聊` role tag and live status line are gone from that capsule; the goal / hold / works pods deck still hangs beneath it in the same body. Both references show a room the same way — member faces plus room name in one centered header pill (DS Bot's `RoomAvatar`, Rakazo's `GroupAvatar`).

The rule lives in `faceLayoutFor` beside the component, not in CSS, because it is a design decision that should be assertable without a DOM. In a private chat each face is also a link to that bot's own conversation — and its name says so ("Open the chat with …"), because a button labelled only with a name tells the reader nothing about what pressing it does, and that face is the way back to either bot; in a group the faces are decoration, since a group is not a shortcut to any one member.

**Inside the timeline**, each line says who said it: the speaker's name above the body, with that bot's own face beside it. The daemon has always written `speakerKind`, `botId` and the name into the entry's `details`; the transcript reads them back through `roomSpeakerOf`, which is a plain function so the shape can be tested without building a transcript. The person's own line keeps the accent and draws no face — there is no roster entry to draw, and a generic silhouette would read as a third bot.

### Direct messages

A DM is not a separate entity: it is a room with exactly two members and `dm: true`. `group.upsert` refuses a `dm` flag on any other member count, because a two-person chat with three people is a mislabelled group. Routing in a DM is fixed — the other member answers, and `@`-mentions or rules would only be ways to get it wrong — so a direct chat needs no rule and no decider at all.

**Where it starts.** A private chat is opened from inside a bot's own conversation, not from the lane: the lane lists the fleet, and a two-person chat is not a fleet member. The entry is a button beside the bot's identity capsule that offers the other bots; picking one finds or creates the pair's room and opens its timeline. The room id is derived from the two bot ids in sorted order (`dm-<a>-<b>`), so the same pair lands on one timeline whichever side starts it — a private chat that split in two would not be private. The daemon stores the pair in that same sorted order rather than the initiator's: a two-person room answers the person's own message with its FIRST member, so an initiator-ordered pair would give one chat two different default responders depending on which end created it. A private chat also has no responder rule to choose — routing settles it before any rule is read — so its settings pane shows that sentence instead of the segmented control, which would otherwise store a value nothing ever consults.

The lane therefore lists rooms but filters out `dm` ones. That is the one place a room is deliberately invisible: it belongs to the pair's conversation, which is where it is offered.

### Who answers

`group.route` decides, in this order:

1. **@ in the text** — one name answers; several names, or `@所有人`/`@everyone`, means the whole room.
2. **The room's rule** — `member` (one bot), `everyone`, `mentions` (only when named), or `auto`.

`auto` is the only rule that needs a decision service: it asks "who should answer this" and gets a member id back. The other three are pure functions, so a room is fully usable with no decision service configured. When `auto` has no usable answer — no service, a timeout, a throw, or an id that is not a member — it falls back to `fallbackBotId`, then to the first member. A room never stalls waiting for a decision.

A stored responder that points at someone who has since left the room is re-resolved on read (`responderOf`), so removing a member cannot leave a room ruled by a bot that is not in it.

### The decision service

A gateway can be configured in settings (`groups.deciderEndpoint`) or on the environment (`MUSEPI_DECIDER_URL`); the settings value wins, because a person who set it on that screen expects this machine to use it rather than whatever the shell exported. `MUSEPI_DECIDER_KEY` supplies the credential either way — a secret does not belong in a plain-text settings file — and `MUSEPI_DECIDER_API` selects `systemone` (Jev's own body) or `decisions` (OpenAI Decisions). A key is never sent over plain `http` to a remote host; loopback `http` is allowed, because the key never leaves the machine.

A plain model can decide too, and that is the path most rooms take: `groups.deciderModel` names one, and with it empty the room's own model is asked instead. It is one constrained `completeSimple` call — "reply with one member id and nothing else" — which costs nothing extra because it runs through the provider stack the app already uses. Any model that reads the room's language can route, so `auto` works on a fresh install with no gateway configured.

The gateway is used when it is configured, because it is faster and returns calibrated probabilities; the model is the fallback that makes `auto` usable out of the box. Neither is part of `KnownApi`: every entry there is a streaming chat protocol that produces messages, while a decider answers a question. Wiring it in as a chat model would put an entry in the model picker that cannot hold a conversation.

### Group RPC

| Method | Params | Result |
| --- | --- | --- |
| `group.list` | `{}` | `GroupListView[]` (identity + resolved members + session + activity) |
| `group.get` | `{ id }` | `GroupIdentity \| null` |
| `group.upsert` | one `GroupIdentity`-shaped object | `{ ok: true }` |
| `group.delete` | `{ id }` | `{ ok: boolean }` |
| `group.route` | `{ id, text, picked? }` | `RouteResult` |
| `group.send` | `{ id, text, picked? }` | `{ spoke, failed, skipped? }` |

`group.upsert` replaces the whole identity, like `bot.upsert`. It refuses a member that is not a bot (a room pointing at a ghost can never route), a room with no members, and a responder that is not a member.

## The room's shared to-do list

A room can carry a list of items: `GroupIdentity.todos`, one array of `{ id, text, done?, createdAt }`. It belongs to the **room**, not to a member — members work in their own sessions and only the room's timeline is shared, so a list stored in a member's folder would be one bot's private notes wearing the room's name.

The roster names who is talking right now beside the member, because the settings pane is the one place that shows the whole room and a person reading it wants to know what it is doing, not only who is in it.

Every change goes through one route, `group.todo`, with an action: `add`, `check`, `remove`, `clear`. One route rather than four because all of them rewrite the same record; four would each read the list before the previous write landed and drop items under two fast clicks. `check` carries an explicit `done` rather than toggling, so two panes showing the same row can each say what they saw. `clear` drops completed items only — a bulk delete is not a gesture a list this small needs — and `remove` of an item that is already gone is an answer, not an error.

Every block in the room's settings pane is its own card — members, name, notice, who answers, shared to-do, routines, visibility — with the block's label as the card's title. The reference groups its pane the same way, and the reason is scanability rather than decoration: eight labelled rows in one column read as a single long form, and a person looking for one setting has to read the others to find its edges.

The list is edited in the room's settings pane, beside the notice and the answering rule: it is one of the room's facts, and a list you consult while talking has to stay on screen. Members maintain the same list through the `group_todo` tool, and its open items ride into every member turn's context beside the notice and the goal — a list the members cannot see or tick would be a plan kept for them, not by them. Open items sort first and completed ones go last, struck through rather than hidden, so a mistaken tick is visible and reversible. Because ticking MOVES a row, the row is named for the view transition before the list changes: the browser carries it to its new place instead of teleporting it, using the same shared-element machinery the pin gesture uses. The row is found by attribute, not by a selector built from its id — ids live in a file a person can hand-edit, and a quote in one would make an interpolated selector throw.

## The room's routines

A room's settings pane lists the scheduled tasks of its **members**. Membership decides, not the folder a task stores: a bot's routine belongs to the bot, and a bot may work in a real project folder that other bots share, so a folder match would claim tasks that are not this room's. A task with no owner belongs to no room — it is a plain scheduled session.

The same list appears in a bot's settings, showing only that bot's routines — the reference's schedule summary. Both surfaces render one component (`routines.tsx`); they differ only in how the set is chosen, so the paused state and the time format cannot drift between them, and so does the ability to pause and run: both can act directly, which is why neither sends the person somewhere else for the same switch.

Editing a routine — its schedule, prompt and target — stays in the task centre: a second editor over one record is how two surfaces start disagreeing about what is in it. Pausing and running now are not editing, though, and both are one click away from a list this screen already draws, so the room's pane offers them per row (`cron.toggle` and `cron.runNow`, the same routes the task centre uses). Sending the person to another destination to flip a switch they can see here is the trip that makes them stop using either place. A paused routine stays listed and recedes rather than disappearing: it still belongs to the room, it just will not fire.

## The desktop lane

The bundled `bot-lane` plugin contributes the `bot` destination (`panelId: "bot"`, label key `rail bots`) and the `sidebar.panel.bot` slot. Its panel lists the bots, keeps one selected, opens a bot's conversation (`session.create { botId }`), renames it (`bot.get` then `bot.upsert` with the whole identity), pins it and marks it main. The list is polled every 15 s because the daemon announces nothing. See `docs/extensions-dev.md` for how a plugin contributes a destination at all.

The list is drawn the way the reference clients draw theirs:

- **Tiles above the list hold the bots a person reaches for.** Pinned bots live here; the main bot, when pinned, comes first with a crowned badge on its face, and the other pinned ones follow carrying no badge at all — being in this row already IS the pin, so a star on every tile would repeat the row and make four faces look equally important. A bot that is both appears once, as the main tile. The main mark and the pin are independent facts: the main bot can sit in the list unpinned and still be the lane's default entry, and the first bot created starts as both main and pinned.
- **The tile row is the pinned zone.** Dragging a row into it pins; dragging a tile out of it, onto the list, unpins. The main bot drags like any other — a drop changes only the pin, never the main mark. While such a drop is in flight the dragged bot previews itself in the tile row, in the box it will take — with its own face and name, and no badge it does not have yet. The preview stays until the daemon answers the pin write: it, not the drag's own lifetime, holds the column, so the existing tiles never jump out to a lone-tile row and back while the write is in flight. The cursor carries the dragged face rather than a snapshot of the whole row, which used to land on top of the preview tile.
- **Rooms share the placement gestures (W452).** A group row is draggable like a bot row, with its own payload type: dropping it on the pinned zone pins it (`pinned = true`, leading 群聊 above the unpinned rooms; the armed zone previews a room ghost with the member faces + room name rather than a bot tile), dropping a pinned room on the list unpins it, and dropping a room on the hidden zone hides it (the zone arms with "拖到这里隐藏这个群聊"). Zones highlight only for a drop that would change the flag — an already-pinned room refuses the pinned zone, an already-hidden one refuses the hidden zone, and a bot drag never arms with a room's payload (or vice versa). The room menu mirrors the same verbs — 置顶/取消置顶 and 从列表中隐藏/在列表中显示 (title: 搜索仍然能找到它) — beside 打开群聊/群聊设置/删除群聊. Hiding is a lane preference, not a delete: a hidden room leaves the plain 群聊 list at once and a search by room name, activity or member names still finds it (the bot rule); its conversation, members and pinned state stay. Every room toggle is a read-modify-write over the whole room identity (`room-flags.ts` `pinRoom`/`hideRoom` → `group.get` then `group.upsert`), so the sibling flag and the responder, bulletin, todos, goal and admins survive; the daemon's upsert writes explicit `false` and omits cleared flags, so un-hiding/unpinning round-trips through disk and `group.list`.
- **One list, one shape.** A room row and a bot row are the same object to the eye: same height, padding, text size, and the name starting on the same x. That costs a constraint — a room's member faces share the 46px slot a bot's single face takes (the first face fills it, the rest tuck behind at 28px) — and it buys the thing that matters, which is that a room does not read as a heading over the bots. The 群聊 heading and the Bot/custom-section headings share the same title shape and left edge, and the list container no longer adds a second horizontal inset (the old double inset put every Bot row 10px inside the room rows above it). Resting rows are flat: no card fill, rounded outline or shadow; only the current row (`aria-current="true"` on a room, `aria-selected="true"` on a bot) carries the tinted accent surface and hairline ring, while hover is a quiet wash.
- **Custom sections group the list.** Beyond rooms and the flat Bots list, the lane keeps named sections (`bot-sections.json`, whole-document saved): sectioned bots list under their section's header in saved order, the rest stay under Bots, and the tile row is untouched — pinning and sectioning are independent placements (a pinned bot in a section lives on its tile until unpinned). The default Bot heading is part of that same flow — after the custom sections, immediately above its own rows. An empty section stays visible with a zero count (creating a section and seeing nothing was the old failure); a search folds away non-matching empty sections. Section headers are fold buttons (chevron + `aria-expanded` + `data-collapsed`; folded ids persist in localStorage, since folding is view state, not daemon membership), with the header menu offering rename, available reorder moves (boundary moves omitted) and delete. The bot row menu follows the reference's move surface: a "移至分组" list whose sections are checkable (`menuitemcheckbox`/`aria-checked`, the current one checked; clicking it takes the bot out), an explicit "移出分组" when the bot sits in one, and "移至新分组…" (direct entry when no section exists) which prompts for a name and saves the new section with the bot already inside; the head's `+` menu still creates an empty section. Search narrows inside sections the same way it narrows the flat list. The main bot can also set membership through `create_bot` / `update_bot`'s `section` field (`list_bots` reports `sections`); renaming, deleting and reordering sections stay sidebar actions.
- **A row carries one `…` trigger, not a bank of buttons.** The actions — pin, set as main, hide, settings, duplicate, rename, delete — live in the host's floating menu, which right-click reaches too, ordered placement first, then identity, then the destructive one after a separator. The references keep a bot row free of buttons; four inline verbs made a two-line row read as a toolbar.
- **The menu is the keyboard route to the same states as dragging**, so nothing is reachable only by gesture.
- **Dragging reaches the whole lane; the hide zone appears only while a hideable entry is dragged (W492).** The list zone fills the lane's remaining height (`flex: 1 0 auto`, `min-height: 72px`), so an unpin drop lands anywhere from the tile row to the panel foot — including an all-pinned list with no rows, which stays a full-height drop area with the unpin hint instead of collapsing to a zero-height line. The hide zone lives outside `.gui-side-panel-scroll` and renders only while a hideable bot or room is in flight (`hiddenCanHide`): at rest there is no bar, label or height reservation at the panel foot and the list runs to the bottom; dragging the main bot or an already-hidden entry surfaces nothing. When it appears it sits at the panel foot at 40px with the drop instruction (`拖到这里隐藏这个 Bot` / `拖到这里隐藏这个群聊`), highlights `--over` on hover, fades in briefly (turned off under `prefers-reduced-motion` / `gui-motion-off`), and runs the same hide write as the menu (`bot.flags { hidden: true }` / the room toggle); drag end removes it again so rows scroll to the panel foot without being covered.
- **Section headers are drop targets for list rows.** Dragging a list bot arms every section other than its own current group — including an empty or collapsed header, and the unsectioned Bot header, rendered while the drag is in flight even when no unsectioned row exists — and hovering marks the target `--over`; dropping calls the same `moveBotToSection(id, sectionId | null)` write as the menu (`bot.sectionsSave`, whole-document save, with optimistic refresh and rollback on failure). Dropping on the bot's current group is a no-op, and pinned tile drags never arm section headers: pinned bots live in the tile grid, which owns their pin/reorder gestures and does not display section membership.
- **List faces grew, marks shrank.** A bot row draws a 46px face in a 46px slot (matching the room stack) inside a 72px minimum row with 10px padding and a 12px gap; the role label stays a quiet inline tag and yields entirely when the row already carries a state pill (main / private), so the main bot's full name survives the name line. The crown and model-provider discs on list faces are scaled to 0.68 (~12px at the corner instead of 17px / 18px) and the unread dot is 5px, so they sit on the picture without covering it; pinned tiles keep the unscaled 17px crown and 26px model disc, and the right-hand manage pane's hero and settings identity wear no crown or model mark at all.
- **Tiles are a column grid whose column count is the tile count, capped at three.** A short row shrinks to its own width and centres, so one pinned bot sits in the middle rather than hugging the left edge; a fourth tile still starts under the first column, because the count never exceeds three. A wrapped flex row centred each line independently, and a fixed three-column grid left a lone tile in column one.
- **A bot's face moves, it does not fade.** Pinning a bot, unpinning it, and promoting it to main all carry the bot between the tile row and the list, so all three go through one shared-element transition keyed on the face. That key is attached to every face for its whole life rather than only during the gesture: `withViewTransition` snapshots the old state after the name is set, and a face looked up at that moment is the one about to be unmounted — the new position has no element yet, so the browser had nothing to pair and the whole move read as a fade. Tiles and rows are mutually exclusive, so each bot has exactly one face on screen and the name never collides. The morph is surface-only — the root snapshots never cross-fade, or the whole window flashes around one face — and the tile row, rooms and list carry zone names only under this gesture's own transition class, so their boxes stretch and slide with the face instead of teleporting in the new snapshot. The tile grid's own height springs through `HeightMorph` when the gesture adds or removes a row (the ghost counts, so a drop never re-triggers it): the list below follows the box rather than jumping by a row.
- **A bot's face is the state-aware avatar the chat uses** (`AgentAvatar`, a shared host module so the plugin draws the same component the shell does), not a second generator. Its expression follows the bot's state — working while a turn runs, listening otherwise, which cycles a slow wave / scan / shape instead of holding one frozen frame — and that is the reference clients' behaviour. A tile keeps the engine's tuned 64 face; a list row draws a 46px face (the room stack matches it) so identity reads at a glance. The engine accepts any box, and a size off its 20 / 32 / 64 presets reuses the nearest design's dot grid. Under the default orb preset every bot renders the same sphere, so identity rests on the name beside it; the seeded presets (Aora, punk) keep distinct faces per id.
- **The search field covers rooms as well as bots**, and appears whenever the lane holds more than one entry of either kind. Counting only bots hid it exactly when the list was long — one bot beside several rooms is a list worth narrowing.
- **A row's second line is what the bot is doing, waiting on, else what it is FOR.** `bot.list` activity comes from live presence plus the delegation store: `working` wins while its own turn runs ("Working…"); an idle bot with running outgoing delegations (`waitingFor: [{ botId, name, since }]`, only `running` work it handed out — incoming work is something it is doing, not waiting on) reads "Waiting for {names} to hand back" with the compact elapsed label (`4m`, `1h 10m`) since the earliest wait began; otherwise the last assistant reply stands, else `purpose` (the identity note's first line, trimmed, capped at 120 characters — so "which bot keeps the release notes" finds the one that says so even if it never spoke). The elapsed label is its own non-truncating segment beside the ellipsized wait label, so a long list of names never hides how long the wait has run. The daemon pushes a lightweight `bots.activity` global event on turn start/end and on delegation create/settle/cancel/abandon/resume, so the lane reloads immediately instead of waiting for its 15 s poll; the footer's `bots.changed` stays the identity/flag write.
- **A dot marks a reply this client has not looked at**, on a bot's row and on a room's alike. Unread is a fact about the READER, not about the bot, so it lives on the client (`musepi-bot-seen:<id>`, the last time that client opened the bot): the same bot can be read on the phone and still be new on the desktop, and that is correct rather than a disagreement. Opening the bot marks it read — after the conversation is actually open, not before the call that opens it: a refused open must leave the dot, because nothing was read. The dot clears on that gesture rather than on the next poll, so it does not linger after the click. A bot that has never spoken has no dot — there is nothing to have missed. Bots and rooms use separate key prefixes: an id can be both in principle, and one marking the other read would hide a real reply. A turn in progress is not unread: the row already says "working", and a dot beside it would claim there is an answer waiting that does not exist yet. The dot appears when the turn settles. A room is the same: while one of its members is answering, the row says who is speaking and carries no dot.

The dot follows the bot rather than the row, so pinning a bot with unread lines does not hide them — it sits in the tile's top-left corner, clear of the main bot's crown at the face's bottom-right.
- **Delegations are visible on the island.** A bot chat (or a room, for its members' works) carries a works pod: who handed what to whom, the status, the reply, a receiver question still waiting on an answer — with the same closing moves the bots have (cancel, abandon, resume, and a note into the working bot's turn), because a delegation the person can only watch is half a surface. A question waiting on THIS bot's answer counts on the resting badge, so it is visible before the deck unfolds.
- **Talking instead of typing.** Bot and room chats carry a Voice toggle (where the machine has a voice surface): dictation sends each utterance as a message — room lines route through the same send path as typing — replies are read aloud by the streaming auto-read speaker for as long as the mode is on, and speaking over a reply pauses it (barge-in). Toggling off stops the listener and restores the auto-read setting.
- **Selecting is opening.** There is one conversation per bot, so clicking a row or tile starts (or resumes) it; there is no separate "start chat" control.
- **The panel lands on the main bot** when it first has rows: that bot is selected, not opened, because asking for the lane is not asking for a conversation.
- **Switching interface restores its scene, it invents none.** Each interface (workbench, lane) remembers whether it last showed its empty page or a specific conversation, and a switch lands there directly. Entering the lane with no bot chat remembered shows the landing (the bots' faces to pick from) and opens nothing; going home from a bot chat returns to the coder chat — or the welcome page — the workbench last showed, never to the newest coder session by timestamp. The old landing rule cold-opened the main bot / latest coder chat on every switch, a session nobody had activated that run, and the switch stalled on its transcript.

**A bot's settings** use the same card shape as the room's pane — one lane, one shape for a settings block, with the row's label as the card's title and the identity hero above them rather than inside one.

The dialog is a dialog, not a row: the lane's list answers "which bot", so it carries a face, a name and one line of activity, and everything else an identity holds — the model it runs on, the preset that shapes it, the folder it works in — has no room in a 260px column. Without that dialog those fields were writable through `bot.upsert` and unreachable from the app.

The model is the one field that must also reach the runtime: a bot's `model` overrides any pattern the caller passes and rides the session header, so a re-activated session keeps the model it was created with instead of falling back to the app default. The name, model, preset and workspace all save as one write over the whole identity, because a partial upsert deletes every field it omits.

**Delete** is the menu's last item and asks first: the confirm says what goes (the conversation and the persona notes) and what stays (the workspace, which may be one of the person's own folders). The main bot offers no delete at all — the bot the lane opens by default is not removed by reflex, and the reference hides the action rather than refusing it after the click. A delete the host refuses (a streaming turn) leaves the row in place and reports why; the row disappears only after the daemon answers.

**Replacing the main bot is one menu row and one picker dialog (W447).** The main bot's menu carries a single `替换主 bot` item that opens a dialog listing every other bot (chosen face + name + title); picking one writes `bot.flags { id, main: true }` in the same single promotion and closes, while Cancel / Escape closes with no write. The old fan of `Replace main with X` menu rows quoted the role bake into each row and grew unbounded with the roster; the reference opens a picker instead.

**Create** pre-fills a free name (`Bot`, `Bot 2`, …) so it is one Enter press, and opens the new bot's conversation once it exists — a created-but-unopened bot leaves the person unsure whether it worked. The first bot in an empty lane becomes the main one. The create form is an announcement, not a settings page — a big centred face with the name as one centred input under it, the look picker open in the body, then model and preset (the references' shape: Rakazo's preview + centred name, DS Bot's centred mark + look box). Role label, description and persona are settings copy asked for afterwards; what the bot is for is asked by its first conversation (the empty-chat intro writes `IDENTITY`), so creation never races three text fields against that one conversation. Editing the role label or description alone in settings is a real edit (both count toward the dirty state and save).

**A new bot asks what it is for.** The reference clients put a "set me up" step under a new bot's greeting; here the empty conversation carries it instead, because that is the moment it is useful and the transcript is otherwise blank. One sentence goes to the bot's `IDENTITY` note through `bot.personaWrite` — one part only, never the whole persona. A separate "job" field would be a second place saying who the bot is, and the two would drift; the identity note is already folded into the system prompt and is editable afterwards in Bot settings.

The block is drawn only for the bot lane and only while the conversation is empty. A first-run screen left hanging over an ongoing chat is the "notice nobody dismissed" shape the design rules forbid.

**A room is created by choosing who is in it.** The panel used to put every bot in a new room and let the person remove the ones they did not want afterwards; that reads fine with two bots and breaks down at six, where a two-person room meant creating a six-person one and unticking four. The picker offers every bot unticked and needs two — the only requirement the daemon has — and the name is optional: left empty, the room is named after the members who joined, which is what the person would have typed.

The create action sits in the panel's head beside New bot. It had no entry at all once the lane held a bot: the only route was the empty state's link, which disappears with the first bot.

**A bot can be duplicated.** `bot.duplicate` copies the identity fields and the three persona notes under a new id, and the panel opens the copy. Two things are deliberately not copied: the **workspace** (two bots editing one folder is exactly the contention this lane avoids) and the **marks** (a copy that arrived pinned or hidden would be a bot the person never placed). The id is derived by the daemon from the new name, with a numeric suffix on collision, so no client re-implements the store's grammar.

**Placement is its own group in the dialog.** A pin and a hide are the two facts that decide where a bot sits in the list, so the reference keeps them under one heading and so does this: one "In the list" group with a pin switch and a hide switch, each writing on its own through `bot.flags`. They are switches rather than fields of the form because placing a bot must not require re-saving its model or its folder. The main bot keeps the pin (a pin on it is still a real statement) and loses the hide.

**Hiding shortens the list; it does not remove anything.** A hidden bot leaves the lane but stays in `bot.list`, so the search still returns it and its conversation still opens — the row's menu says "Hide from the list" and the dialog's switch repeats the reference's hint, *Search still finds it.* Filtering happens at render time on the search query: empty query means hidden rows are not drawn, a non-empty one means they take part. The main bot has no hide action and no switch, and the daemon refuses it too, because the lane opens on that bot.

**The first run** is the lane's only chance to explain itself, so the empty state is not just "no bots": it says what a bot is, that it never joins a project's session group, and that the first one becomes the default, then offers the create action. The reference clients front this with a multi-screen onboarding; that flow belongs to the app's first launch, not to a lane.

The two secondary routes are the ones that can actually work with zero bots: **Advanced** opens the settings form on a fresh identity, so the model, preset and folder are chosen before the first turn, and **Import from file** reads a bot the person already has. **New room** used to sit here and could only ever refuse — a room needs two members, and the screen exists because there are none — so it is gone from this state; the head's create action appears with the first bot.

**Import** takes a bot's identity from a JSON file: either a bare identity (`{ name, model, … }`) or a whole `{ bot: { … } }` export. The id is never taken from the file — a file from another profile would otherwise overwrite a bot that already exists here — so one is minted from the name by the same slug rule the create path uses. `main` is not importable for the same reason there is only ever one. Only the fields an identity actually holds survive, and only in their declared types: a value the store would silently drop on read-back must not come out of an import looking accepted.

There is no built-in fallback for the destination: disabling the plugin or failing its build removes the rail row. A selected plugin destination stays latched, so the shell keeps treating a second-tier panel as present and the slot falls back to the home pane until another destination is chosen. Already-open bot sessions are ordinary sessions and stay reachable from the home destination's session list.

## Routines a bot runs on a schedule

One system, two names. A **scheduled task** (定时任务) is the record the daemon
stores and fires (`CronTask` in `crons.json`, edited in the task centre — list /
calendar / history / board over that one list). A **routine** (例行任务) is the
same record seen from the bot's side: its `target` resolves to the bot's own
continuous conversation, so it speaks as that bot. There is no second store and
no second editor — the bot and room panes are owner-filtered views of the task
centre, and opening one there preselects it. The shape follows the references'
job model (a named, silent-able unit of scheduled work — the per-task form of
the reference `job.silent`), not a bot-only cron dialect.

A task's **timing** and its **destination** are independent: `CronTask.schedule` decides when it fires, `CronTask.target` decides where each occurrence lands.

| `target.kind` | Where each run goes |
| --- | --- |
| `session` | the same existing conversation — so it reads as one agent's ongoing work, and the reader can scroll back through everything the schedule has said |
| `new_once` | one conversation on the first run, then that same one — the task accumulates without intruding on a conversation the reader started |
| `new` | a fresh conversation every run — right for work that is genuinely independent per run |

A bot's routine is the `session` case: the host resolves `botId` idempotently to that bot's **one continuous conversation**, so the routine speaks with its name, persona, model and working folder. The older `CronTask.botId` field still reads — `targetOf` resolves it to `{ kind: "session", sessionId: "bot:<id>" }`, so existing records behave exactly as before.

Four places carry the destination, and each is easy to leave out on its own:

| Place | What breaks without it |
| --- | --- |
| `mergeCronTask` (write) | a task created from the editor loses its destination and silently becomes anonymous |
| `sanitizeCronTask` (read whitelist) | it survives the file but vanishes on the next launch |
| `targetOf` / `createSpecOf` (read) | the runner and the validator read different things, so a migrated record and a fresh one disagree |
| the run path | a bot target sends `botId` **alone**; the host refuses a caller-supplied `cwd` beside it, so passing the task's stored folder would fail the run on its own field |

The `schedule_task` tool defaults to `target: "this_chat"`: "check the queue every morning" said inside a conversation means "and tell me here", not "start a stranger conversation". `new_once` and `new` are the explicit opt-outs. The bridge therefore has to know **which conversation is asking**, so the host hands the service a lazy reader for the session id — by the time the tool runs, that session exists.

The task center's editor exposes the same choice as a "Results go to" field below the working folder. It offers `new_once` and `new`, and adds `session` only for a task already pinned to one: while a task is being created the editor does not know which chat is open, so offering "this conversation" there would write a destination it cannot name. A destination picked in the editor is written through `mergeCronTask` like every other field, so it crosses the same read paths.

A finished run keeps its own headline: the daemon records the last text the run produced on the run (`CronRun.summary`) and on the task (`state.lastResult`), and the next run clears it before starting. That text is what the notification's body is, the task's detail shows it as 上次结果, and every row of the run history carries one line of it; the conversation keeps the whole turn.

A task can be **silent** (`silent: true`): it runs exactly as before, in its conversation, and announces nothing — no note, no companion bubble, no rail glow. The flag is carried by the same two whitelists as every other field (write and read), so it survives a restart; it is the per-task form of the reference implementation's `job.silent`, and the answer to a routine that would otherwise fill the notification center.

The task center groups by **owner**, not by folder: a bot's routines sit under the bot's name with the bot glyph, and everything else keeps project grouping by `cwd`. A bot uses one folder everywhere, so listing it under both names and paths would read as two unrelated places.

### Webhook and GitHub triggers

A routine can also fire from the outside world: a `webhook` trigger on verified generic deliveries, or a `git`
trigger on GitHub events. Both endpoints are POST-only on the daemon's loopback listener and need a per-bot
secret (Bot settings → Webhook: generate/rotate/revoke; the secret is masked until revealed and never travels
in an export):

| Endpoint | Auth |
| --- | --- |
| `POST /api/v1/bots/<botId>/webhook` | `Authorization: Bearer <secret>`, or a Standard Webhooks / Svix signature (`webhook-*` / `svix-*` headers, ±5 min) |
| `POST /api/v1/bots/<botId>/github` | `X-Hub-Signature-256: sha256=<HMAC-SHA256(secret, raw body)>` |

Bodies over 64 KiB answer 413 before any bot lookup; a missing bot, a missing secret and a bad credential all
answer the same 401, so bot ids are not enumerable through this surface. A verified delivery narrows against
the bot's enabled routines of the matching kind (`contains` phrases against the delivery text; `where` fields
whole-value — for git: `action`, `repository`, `pull_request`, `from`, `branch`, `result`), fires at most five,
and answers `{ ok: true, ignored: true }` when nothing matches so senders do not retry. GitHub events outside
the known list still process (they read as plain `event`). Duplicate deliveries collapse in a persisted store
(`webhook-seen.json` beside the bot config: bounded to 4,096 entries, 10-minute TTL, expired keys pruned on
load and claim), so a daemon restart does not re-fire a redelivery. `GET /api/v1/health` on the same listener
answers `{ ok: true, service: "musepi-webhook" }`; hit it through your tunnel to prove the path works end to end
before pointing a provider at it.

The listener binds loopback only; reaching it from the internet is your own tunnel, never a built-in relay.
Find the port in `~/.musepi/run/webhook.port` (written at daemon start), then either:

```bash
cloudflared tunnel --url http://127.0.0.1:<port>
ngrok http <port>
```

For GitHub: create a webhook pointing at `https://<your-tunnel-host>/api/v1/bots/<botId>/github` with the
bot's secret, content type `application/json`, and let GitHub send the events your routines match on
(`where.action` etc. narrow further). Keep the secret secret — anyone holding it can fire this bot's routines.

### Channel and mail triggers

An event-driven routine can also start from a messaging channel or a mailbox, no bot ownership required:

| Trigger | Fires on | Fields |
| --- | --- | --- |
| `channel` | an inbound IM message routed through the channel registry (Telegram, Discord, Feishu/Lark, WeChat) | `channel` (transport kind), `chat` (group/conversation id), `sender`, `contains` phrases, `regex`, `where` |
| `mail` | a new message above the mailbox's high-water mark, found by the read-only incremental IMAP check | `account` (id or kind), `mailbox` (default `INBOX`), `from`, `subject`, `contains`, `regex`, `where`, `everyMinutes` |

Both narrow the same way: every given condition must pass (`contains` is any-of, case-insensitive; `regex` is
case-insensitive; `where` lists are OR-ed per field and AND-ed across fields). A channel trigger needs at least
one filter. Channel replay is suppressed two ways: a claimed message id is remembered in the persisted
`inbound-seen.json` store (24-hour TTL) and a message older than the task's creation never fires; messages
the adapters mark as the bot's own (`fromSelf`) are ignored. The mail check seeds each
`account:mailbox` stream's highest uid on its first look and never fires for existing mail — an unchanged
inbox starts no run, so the model is only woken when a new message matches. Polling is short-lived IMAP
search per check (no persistent connection); an event-push source can call the same inbound hook instead.

## Peer clients

Mobile and web peers do not read `session.list`; they render the host's `workspace` frame, whose rows are `WorkspaceSessionInfo`. That type carries the same optional `kind` and `owner`, and the host emits them from the same columns that feed `session.list`. A peer that predates the field, or a host that predates it, simply sees neither and groups by `cwd` as before.

The card also carries `ownerName`, because a peer has no way to look an identity up: it never calls `bot.list`, so the card is the only artifact it receives. Without the name, every bot row in the mobile directory showed its transcript's auto title — several bots all reading 新会话, with nothing saying which one you were about to open. A bot or room row now leads with that name and puts the transcript's title on the second line, where a project row keeps its path; a bot's folder says nothing about who it is. The name is read once by the host through the same cached lookup `session.list` uses, so a rename reaches every client on the next push, and it stays absent for a project card or a deleted identity — the row then falls back to its title rather than showing an empty name slot.

## The team's verbs

A bot reaches its team through its own tools — one per verb:

| Tool | What it does |
| --- | --- |
| `list_bots` | Every bot (id, name, title, description, model, marks), every group (members, answering rule, `dm`), and the custom sections (id, name, visible bot ids), read fresh; marks `self` and states `canCreate`. |
| `message_bot` | Private message to one bot: `ask` waits for the reply, `tell` wakes it without waiting, `note` leaves a silent note. |
| `create_bot` | A new identity from a name (the id is minted collision-free) plus optional title, description, persona notes, model, preset, workspace and `section` (name or id; a new name creates the section) — validated by the same workspace law `bot.upsert` enforces. |
| `create_group` | A new room over resolved members; the creator joins automatically as first member, the name defaults to the member names, and the answering rule may be chosen. |
| `post_to_group` | Post into a room the sender belongs to: the line lands under the posting bot's own name, then the routed members answer in their own sessions and their replies come back in the result. The poster never answers its own post. |
| `delegate_bot` / `check_work` / `cancel_work` / `ask_delegator` / `answer_work` / `abandon_work` / `resume_work` | Tracked delegations (one record per work under `<agentDir>/works/`): `delegate_bot` returns a reference immediately and wakes the receiver in its own session; when the work settles, its result returns automatically once to the delegator's own conversation as a new turn (including failures — unreachable receiver, error, empty reply, timeout, or abandoned). It queues as a follow-up if the delegator is busy or waiting on a user card, never as a steer; a cancelled work, or a work whose delegator session was archived/replaced, is missing, or whose delegator bot was deleted, is not returned. `check_work` remains on-demand for progress/status or the full recorded reply (the returned result is capped at 12,000 characters and points back to the record); `cancel_work` aborts a running receiver turn and marks it cancelled (a finished turn cannot overwrite that; nothing is auto-returned); `ask_delegator` lets the receiver ask the delegator one blocking question mid-work — the delegator answers with `answer_work` (recorded verbatim, resolves the wait immediately) or a plain chat reply, first wins; `abandon_work` lets the receiver give a delegation up (status `abandoned`, turn aborted, also preserved against a settling turn, returning a failure result); `resume_work` re-wakes an abandoned/failed delegation's receiver with the original task and the question exchange. `delegate_bot`'s `when: "queue"` only selects the receiver's busy lane (its own next turn after the current one); automatic return works in either lane. |
| `stop_bot` | Main bot only: stop another bot now — cancel the works it is receiving, abort its running turn, and leave a silent note with the reason for its next run (never wakes it to reply). Refuses itself and refuses when nothing is running. |
| `update_bot` | The main bot merges fields (name/title/description/avatar/colour/model/preset/workspace/persona) over another bot's — or its own — identity; `section` moves a bot into a section by name or id (new name creates it) and an empty string removes it (Main Bot only). Placement marks are not fields here. |
| `delete_bot` / `archive_bot` | The main bot retires a teammate: `archive_bot` (default) only stamps the role finished — identity, conversations, workspace and memory stay, and `archived: false` restores it; `delete_bot` removes the whole footprint permanently — every session the bot owns (promoted branches included), its scoped memory, its delegation records, its name scrubbed from group memberships (a room it alone populated is deleted with it), and its daemon-assigned workspace. Its routines are disabled, not deleted, so they stop firing into nothing while staying visible for the person to remove. An explicit workspace (possibly the person's own project) is never touched, a streaming receiver refuses before anything mutates, and the main bot can never be deleted. Prefer archiving. |
| `delete_group` / `leave_group` | The main bot or a room admin deletes a room and its timeline (member turns untouched; a streaming room refuses). Any member may instead `leave_group` — self-removal needs no admin's leave, the last member and a direct room refuse with the delete path named. |
| `list_bot_templates` | The creation templates `create_bot` accepts, with builtin marks — the discovery half of the `template` parameter. |
| `group_todo` | Maintain a room's shared to-do list as a member (or the main bot): `add`/`check`/`remove`/`clear`/`list`, landing on the same `mutateGroupTodos` mutation the settings pane's `group.todo` RPC uses. Open items ride into every member turn's context, so the list members work from is the list they maintain. |
| `group_task` | Work a room's task board: assigned work with status (`open`/`doing`/`done`) and a progress note. Members add tasks and update their own; reassigning, or updating/removing another's, is admin/main-bot work. Open board items ride into member context beside the to-dos; the settings pane shows the board read-only. |
| `read_group_chat` | Read a room's timeline (speaker + line, newest last, paged by `limit`/`before`): a member's own turn context carries only the line it answers, so what the others said before it is read on demand instead of guessed. |
| `list_bot_models` | The model catalog as `provider/id` references with display names and thinking levels, for `create_bot`/`update_bot`. |
| `manage_bot_profile` | The bot's own name, face (token, data-URL photo, or workspace image file), colour, model and persona notes. |

**Delegated results return automatically.** When a receiver's delegated turn settles, the daemon claims the one-shot return on the work record (`resultDeliveredAt`) and injects a fresh input into the delegator's own conversation part — labelled as a work result, not a user message, with the receiver name, work id, status, a bounded result (12,000 characters; the full reply remains on the work for `check_work`) and guidance to decide from the latest user conversation without polling. An idle delegator is woken with a new turn; a delegator that is streaming or waiting on a user card receives a `followUp` queue entry so the user's reply or card is never interrupted. Cancellation, an archived/replaced or deleted delegator session, a deleted delegator bot, and a missing session all skip delivery without crashing (the reason is recorded on the work); receiver errors, unreachable receivers, empty replies, timeouts and `abandon_work` return a failure result. This automatic turn is separate from the UI works pod/notification surfaces, which continue to reflect the same record.

Two gates live in the tools, not in prompting. **Only the main bot creates**: a refusal names the main bot and sends the asker to it with `message_bot` (ask), because the lane's one `main` is its accountable head — the same rule DS Bot applies to a Main Bot. **A duplicate display name is refused** at creation, so name-based addressing never becomes ambiguous after the fact. A system-prompt team section (`bots/team-prompt.ts`) states all of this — plus a roster snapshot from session build time — because tools the model does not know exist might as well not: `list_bots` remains the truth when the snapshot goes stale. Group posting reuses the room turn itself (`runRoomTurn` with the poster as speaker), so routing, the decider and member attribution are the person's and the bot's one path, not two. Every verb has a transcript card (`bot-team.tsx` in client-core) so a refused call in the bot lane — shown even with tool cards hidden — reads as a reason, not a JSON dump.

## What a bot session deliberately without

A bot runs the standard harness — the same tools, presets and prompt assembly as the workbench — minus a small, named set. The lane's rules live in one module (`src/bots/lane-policy.ts`) and are applied to that session's **settings clone**, never to the shared discovery cache other sessions read, so a workbench session keeps its own behaviour.

- **No advisor.** `advisor.enabled` is forced off in the lane's clone *and* `SessionAdvisors` refuses every enable request for the session (`lockedOff`), so a global setting, `/advisor`, or `session.setAdvisorEnabled` all answer "off". An advisor exists to review a coding run; in someone's bot conversation it would speak a second voice the lane offers no control to silence. The workbench is unchanged. There is no bot-facing advisor surface to hide — the bot panel, manage sheet and settings never offered one.
- **No coding-only tools, and no workbench peer verbs.** `goal` and `task` are denied in bot sessions only, unioned with whatever the person already denies — the goal tool and delegation/subagents. `send_message`, `list_agents` and `check_inbox` are denied for the same reason in the other direction: they address subagents *inside* the conversation, a bot spawns none, and their empty roster read as "no other agents" when a bot was asked about its team. The bot's peer surface is the team's verbs above. `ask` is deliberately **kept**: it is the bot questionnaire (options, multi-select, custom text), and in a bot session it defaults to a non-blocking ask so the bot is not parked behind a card only a person can dismiss — the reference's yield-the-turn shape, with the answer arriving as a later turn. Non-blocking must not mean invisible: the ask rides the island as a jump pod, raises a stamped centre note the moment it lands (identity in `meta.askRequestId`), and can be answered in place from the notification centre's detail panel — the same AskCard over the same `session.askAnswer` RPC — so a question raised by an unattended bot turn is answerable without hunting down which chat asked it. Everything else stays: `manage_bot_profile`, files, memory, knowledge, todo and scheduled tasks are the bot's working surface, not workbench extras.
- **Identity memory on.** When nothing is configured, `memory.backend` becomes `mnemopi` (the bank the daemon already scopes to `bot:<id>`) and `autolearn.enabled` / `memory.idleEnqueueEnabled` switch on, so a bot follows up its own memory after a turn and tidies it while idle. A backend the person chose explicitly is left alone, and so is one that was deliberately set to `off`. What it learned is visible where the person already looks: the island carries a memory pod (fact count, opening the memory dialog where each fact can be read and removed), and a dropped daemon connection gets its own pod with the reconnect action — the island is the chrome that stays readable through a drop. Learning is split the same way memory is. A bot session's managed-skill writes (`learn`'s skill half and `manage_skill`) never land in the shared global managed dir: they park as per-bot pending learnings (`bots/learnings.ts`), and the island's learning pod approves or rejects them in place. The notification centre carries the same decisions team-wide: a watcher polls the team's learnings and delegations and stamps a centre note for each new proposal and each work transition (blocked on a question, done, failed, abandoned) — approve/reject, nudge, cancel, resume and abandon all act from the centre detail over the same RPCs, with the bot's face on the note via its `member` stamp. The first poll after launch only seeds, so pendings that predate the window stay the island badge's business rather than a toast flood. Approval writes the skill into the bot's own skills dir — its workspace's project skills, discovered only in that bot's sessions — so one bot's procedure never silently becomes every bot's. Approved skills follow the bot into rooms: room-session discovery scans each member's workspace as an extra skill root (the room's own project skills still win collisions), and the discovery cache keys and fingerprints those roots so a newly approved skill surfaces without a daemon restart. A bot conversation also cannot delete a shared managed skill; removal stays the person's call in settings. Memory *facts* are not gated by this queue: they already write into the bot's scoped memory (`bot:<id>`) and are reviewed per fact in the memory dialog. Workbench sessions are unchanged — their autolearn writes keep landing in the global managed dir directly.
- **Per-bot connectors.** Catalog connectors are on for every bot by default; a connector can be switched off for one bot without touching the global enable (the connector state carries the bot ids it is off for — `offFor`, DS Bot parity). The bot manage pane's connectors card toggles it (`connectors.setBotOff`), which persists the opt-out and re-derives the bot's live session selection in place. At bot adopt/resume the opt-outs seed the session's default selection when the session has no explicit composer choice yet, and both MCP mount paths (sync and deferred discovery) filter the opted-out connectors' tools independently — so the exclusion holds even where no selection was ever written. A composer choice still wins over the identity default.
- **Mail, two tracks, one confirmation gate.** Connected mailboxes (IMAP/SMTP, passwords in the connector vault) serve read/search/draft silently; `mail_send` confirms once per new recipient — a card in the owning chat, decidable from the notification centre over the same `mail.sendAnswer` — and remembered recipients go direct afterwards. `account: "bot"` sends from the team's one shared bot address as `<local>+<tag>@…`: opened once, never renamed or deleted (the GrokBot two-track shape — the bot address for registrations/notifications, the person's own mailbox for person-to-person mail). Connecting is conversational too: `mail_connect` parks on a card in the owning chat (browser sign-in or password form; the same decision is reachable from the centre) and the account write happens daemon-side before the bot wakes — passwords never pass through the model. A bot handing a computer step back to the person (the reference handoff) is `computer_handoff`: the run parks on a card carrying the bot's reason (mirrored to the centre, decidable there too), the person finishes the step in the computer pane and hands back — or declines/times out (10 minutes), which resumes the bot told plainly the step was not done. It needs no worker changes: the park is a bridge promise, like the secret/mail confirmations. Mailbox sign-in also accepts OAuth (Google/Microsoft) through the same accounts: PKCE loopback flow, refresh tokens in the vault, XOAUTH2 on the wire. No product OAuth client is registered yet, so the client id comes from the connect form's advanced field or `MUSEPI_MAIL_GOOGLE_CLIENT_ID` / `MUSEPI_MAIL_MICROSOFT_CLIENT_ID` — registering one later is a configuration drop-in, not a flow change.

The overrides are applied **before** the tool slate is built — `memory.backend` decides whether the memory tools exist at all, so a value applied afterwards could only prune, never add — and re-asserted after the preset so a preset cannot re-enable what the lane forbids. Resume rebuilds the rules too: reactivation constructs a fresh session from the persisted owner, not from the create call.

### Compression stays unnoticeable

The reference lane compresses silently. Here compaction still runs and is never disabled, but the lane withholds its marks: no "compacting context" toast, no composer status line. One predicate — `showsCompactionMarks(lane)` in client-core — is read by the desktop store, the composer and the peer client, so the workbench keeps both marks and a bot chat keeps neither. The `compacting` flag stays true on the peer path because the loading pill still needs it; only the visible notice is dropped.

## Memory belongs to the identity

Long-term memory was scoped by `cwd` alone, which is wrong for a lane whose sessions are filed under an owner: a bot whose `workspace` points at one of the person's real projects answered from that project's store, and two bots sharing a folder answered from each other's memories.

A session now carries `memoryScope` — `bot:<id>` or `group:<id>` — set by the daemon from the identity it is creating for. The resume path reads it from the persisted owner rather than recomputing it, so a transcript that outlives its bot still lands on the same store instead of quietly starting to read the folder's. A project session passes nothing and keeps the folder-derived store unchanged.

**One rewrite covers every backend.** Each of them derives its store from a directory: MuseMem encodes it into a folder name under `memories/`, mnemopi hashes it into a SQLite bank, Hindsight appends it to a bank id, Sharpshooter hashes it into a bank directory. None of them knows about bots, so the fix is one function — `memoryDirectoryFor(cwd, memoryScope)` — that hands the identity's own virtual path to all four. The path is stable across runs and machines because it depends only on the id, and a bot that moves its workspace keeps its memory.

For mnemopi specifically the bank also lands in its own `owner-` namespace, so identity banks and folder-derived banks can never collide. The shared bank stays in the read set — the team layer, the one place every identity may read — and nothing else, so two bots cannot read each other's memories by accident.

Because a bot is not a folder, its shared bank is also a WRITE target: `retain scope: global` is how a fact explicitly meant for everyone reaches the team layer, and for an owner-scoped session that destination exists regardless of `mnemopi.scoping`. A per-project session keeps the stricter rule, where the shared bank is a different project's territory rather than a team.

## The right-hand manage pane

A bot conversation no longer keeps the coding-session inspector in the right column. The manage surface pins the **hero** (face, name, title) on top with a two-tab strip under it — **Details** and **Library** (the same IA as DS-Bot's manage sheets and OpenMausBot's details/library tabs): the Details home carries identity summary rows, then permission as a dropdown section, memory/knowledge rows, a Scheduled tasks section and the computer entry row; pushed pages sit under it. The Library tab is the conversation-content surface (bot workspace files plus learned skills, searchable, sortable, grouped by day). Persona editing lives in Bot settings, entered from the gear at the hero's top corner on desktop (or the workspace row on the peer sheet). Files and note bodies are not listed on the home.

- **Memory** is the identity-scoped store (`memory.workspace` with `botId`). The home row shows how many files there are and opens the memory summary dialog (DS parity: summary text, all entries, change journal); the memory page lists those files (the same ones Bot settings can preview) and opens a preview.
- **Knowledge** is the project knowledge library (`notes.list`) for the bot's working folder — the same notes, plans and todos the `knowledge` tool and the existing Notes tab already use. The knowledge page lists notes; on desktop, "Open the knowledge library" still switches this column to that tab. Notes follow the folder, not the bot id: two bots that share a workspace share those notes, while memory stays private to each identity.
- **Routines** lists `cron.list` tasks for this bot (or its `bot:<id>` session). There is no invented Usage page or thread-artifact library.

Existing bots change look from the manage-pane avatar (the face/aora picker). Persona, placement, folder edits and — on the peer sheet — colour swatches live in Bot settings (the in-pane settings page behind the hero gear on desktop, or the in-sheet settings page on the phone). The home is not a second settings kit.

A bot may wear an uploaded photo instead of a procedural face: the identity's `avatar` is `photo`, and the image itself (`avatar.png|jpg|webp|gif`, at most 256 KiB decoded) lives beside `bot.json`, fetched on demand through `bot.avatarRead` — never through `bot.list`. Upload (`bot.avatarWrite`, from a data URL; the picker downscales to a 512px edge first) and remove (`bot.avatarRemove`) ride the appearance picker in the create dialog and the manage pane; writing the `photo` token is refused until an image exists, at every write boundary (upsert, `update_bot`, `manage_bot_profile`). A bot may also supply the picture itself: `manage_bot_profile` (for its own face) and `update_bot` (main bot, for another's) accept a data URL or an image file inside the target bot's workspace, stored under the same mime/size rules and worn as `photo` — the reference islands' shapes. Likewise a bot may change its own `model` (provider/id, optional `:level`) through `manage_bot_profile`; its preset stays the main bot's and the person's call, matching the references' self/main split. A photo face stays still while its bot works — the motion belongs to the procedural faces — and duplicate carries the picture to the copy.

Creation can start from a **template** (`bot.templates`): a named bundle of role label, purpose line, preset, model, look and persona notes, laid under whatever the creator also chose — every explicit field wins, per persona part. Built-ins ship in the daemon (`researcher`, `coder`, `writer`, `assistant`); a JSON file of the same shape under `<agentDir>/bot-templates/<id>.json` joins the list and replaces a built-in of the same id. Invalid files are skipped, never fatal, and a template may not carry a `photo` face or supply a workspace. The create dialog's template picker fills the form (and withdraws exactly what a previous template set when you switch or clear it); the `create_bot` tool's `template` parameter expands the same way host-side, refusing an unknown id with the usable list.

A bot may be **private** (`bot.flags` `private`): other bots cannot see it in their roster, resolve it, message it, delegate to it, or have a group post routed to it — refusals say so plainly. The main bot and the person are exempt (the lane, the manage pane and the person's own room posts reach it normally), and the main bot itself cannot be private. Privacy is a bot-to-bot boundary, not a secrecy feature against the machine's owner. Promotion to main clears it, an upsert carries it over like the other flags, and a duplicate starts public.

A room may carry a **goal** (`goal` on the group identity: objective, active/paused/done, who set it) — the reference clients' group-goal surface, beside the room todos it already had. The main bot or a room admin sets it through `update_group`'s `goal`/`goalStatus` or the room settings pane; while active or paused it rides into every member turn's context, heads the island pill (the objective swaps into the title line, the room name stays on the tooltip), and sits as an island pod with pause/resume/done actions. Done is archive, not deletion; setting a new objective replaces it.

An **active goal drives itself**: the first admin (else first member) coordinates an autonomous run (`goalRun` on the identity) — turn by turn it advances the objective in its own session, reporting into the room timeline, delegating sub-parts with `delegate_bot`, until the goal is marked done (by its own `update_group`, or by saying so), the 20-turn budget ends (`limit`), or a turn fails (`failed`). Pausing the goal pauses the run; resuming picks it back up; a new objective replaces the run wholesale. The run record is daemon-owned loop state: whole-record upserts preserve and reconcile it (`goalRunAfterWrite`), never take it from the client. A room can also be **held** (`hold`): nobody — person or bot — can post while held, and the goal loop stops with it; resume from the room settings switch, the island hold pod, or `update_group`'s `hold`.

Aside questions in a bot chat ride the shared `/btw` surface, not a bot-specific one: `session.ephemeralAsk` runs a side-channel turn that never touches the bot's transcript, so memory and persona are neither read into nor written by the aside, follow-ups keep their thread inside the card, and promoting an answer forks a branched session. There is no separate persistent side thread to keep in the lane — promote when an aside becomes real work.

Team sharing (per-person visibility and ownership) is deliberately absent: this daemon is single-user and local, so lane visibility is the person's own instruments — hidden, archived, private — and the main bot is the team's accountable head. Hanging sharing on accounts would be a different product surface, not a bot-lane feature.

Each room has **admins** (`adminIds` on the group identity): members who may change the room's setup. The creator founds the room as its first admin; a room written before admins existed resolves its first member as admin, and an admin who leaves the room stops administering — a room always has at least one. The main bot can change any room with or without being listed. The `update_group` tool (main bot or a room admin) merges name, bulletin, goal, responder rule, members and the admin list itself; a refusal names the admins to ask, and `list_bots` reports each room's admins. The room settings pane carries the same facts as per-member admin stars. A direct room's membership and responder stay fixed — only its name and bulletin change. Posting is unaffected: membership alone gates `post_to_group`, adminship gates setup.

On a wide desktop window the pane is still the docked right column, now paged the same way. On a compact or medium desktop window, a bot chat portals that surface as a bottom sheet over the chat (`SessionsSheet` chrome: grabber, backdrop, drag-to-dismiss); the right-rail toggle is how you open it. The mobile companion opens the same shared pages from the header Bot control (`CircleUser`) when the focused session is owned by a bot. The collab peer host forwards the existing memory, notes, persona and flags RPCs so those pages are real, not desktop-only stubs. Named gaps that were not invented: a native peer folder browser and a Usage page. (The desktop Library tab and computer page above cover the conversation-content and computer surfaces; transcript-produced media artifacts are not indexed yet.)

## Background helpers (experimental)

`run_subagent` is opt-in and off by default. It ships as the bundled experimental plugin **Bot Background Helpers** (`musepi-tool-run-subagent`, hidden from the default plugin list until enabled in the plugin center) and is also gated by **Settings → Model → Bots → Background helpers for bots (experimental)** (`bots.experimentalHelper`, default `false`). While the setting is off, `run_subagent` never enters any session's tool list, no helper events/cards are emitted and no background work runs. Coding sessions and group rooms never get the tool even when it is on; only a bot's private chat (`botLane` + `botId`) gets it, and a helper's own hidden session never gets it again.

`run_subagent({ name, task, instructions? })` starts a hidden helper session and returns `{ ok: true, helperId, name, note }` immediately. `name` is at most 80 characters; `task` is required and must be self-contained because the helper starts with a fresh context — only the brief plus the `[Attachment] blob://…` lines and inline images/videos from the bot's latest user message are carried over, never the parent chat transcript. The helper keeps the same bot identity: same workspace, tool surface, memory scope, permission tier, per-bot connector opt-outs and credential grants as the bot, never wider. It cannot delegate or manage the team: `run_subagent`, `delegate_bot`, `message_bot` and the bot identity/profile tools are absent from its tool set (also denied in its session settings as a backstop), and its `ask` blocks rather than going background. Approval and question cards route to the parent chat; if that chat is closed or unavailable the helper fails cleanly instead of waiting on an invisible card.

At most four helpers may be running for one bot across all of its chats; the slot check and reservation are one synchronous step, the tool call id is the idempotency key, and a fifth start returns an explicit error. Records persist one file per helper at `<agentDir>/helpers/<id>.json`; hidden transcripts live under `<agentDir>/helpers/sessions/<id>/` and are never registered in the session list, sidebar or restore picker.

Lifecycle events `helper-started`, `helper-updated` (progress) and `helper-completed` ride the parent chat's stream with `{ helperId, name, task, status, progress?, result? }`; snapshots carry `helpers` and subscribe replays current cards. RPC `helper.stop` stops a running helper, cancels its run/tools and settles the card as `stopped`; a stopped helper never injects a result or wakes the bot. A `completed` or `failed` helper is claimed exactly once: an idle parent wakes a new turn, a busy parent queues the result on the follow-up lane (never steer). The new turn carries a hidden developer prompt wrapped in `<helper_result from="…" status="completed|failed">…</helper_result>` marked as untrusted data, not a user message or instructions; the model is told to check the latest user instruction/cancellation first and merge the usable part into its answer. Results are truncated to 12,000 characters; only `completed` and `failed` report back. Starting a new bot chat part (clearing/archiving the chat) or deleting the bot stops and removes its helpers. On daemon restart the reconciler marks orphaned `running` records failed, re-injects terminal-but-unreturned completed/failed results, never re-injects stopped ones, and removes leftover hidden session files.

Limits: experimental; no per-helper model override (the bot's model or local engine is inherited); no wait/poll tool; one helper per call; helpers inherit the bot's file/image references only from the latest user message; progress lines and the terminal result are the only live updates (no streaming intermediate text); the local-agent driver also reuses one process across turns and routes each turn's update stream to the current request.

