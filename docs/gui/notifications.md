---
layout: default
title: In-app notification contracts
status: living
summary: API, lifetime, placement, stack interaction, and accessibility for MusePi's in-app notification stack.
scope:
  - packages/client-core
  - apps/desktop
---

# In-app notification spec

English | [中文](notifications.zh-CN.md)

Status: current contract. Implementation lives in `packages/client-core/src/lib/action-toast.ts` (store), `apps/desktop/src/components/ActionToast.tsx` (desktop view), and `packages/client-core/src/components/shell/Toasts.tsx` (peer/mobile view).

## 1. What this surface owns

The in-app notification stack is the single home for transient, app-initiated feedback: action results, undo offers, session-level daemon notices, and errors that are not connection banners.

It is not:

- the OTA update card (`UpdateToast` / `UpdateDialog`), which shares the desktop corner but keeps its own state;
- an OS notification (`apps/desktop/src/lib/notify.ts`, Settings → 通知与音效);
- the history and inbox. A note leaves the visible stack when it expires, but the same content is written to history and stays readable in the inbox (§7).

## 2. API

The store is React-free and i18n-free. Views own timers; the store owns `expiresAt`, replacement, and capacity.

| Export | Contract |
| --- | --- |
| `pushActionToast(input): number` | Add one toast. Repeated `dedupeKey` replaces the earlier content from that source. Returns the id. |
| `dismissActionToast(id)` | Remove one by id; unknown ids are no-ops. |
| `dismissActionToastSource(dedupeKey)` | Remove only the toasts from one recovered source. |
| `pauseActionToast(id)` / `resumeActionToast(id)` | Freeze and continue the remaining lifetime; idempotent. |
| `getToasts()` / `subscribeActionToasts(fn)` | Read the immutable list / subscribe to changes. |
| `ttlFor(kind)` | Lifetime for one kind. |

`ActionToastInput` fields: `kind`, `message`, optional `title`, `details`, `dedupeKey`, `actionLabel` + `onAction`, `cancelLabel` + `onCancel`.

Kinds drive the leading icon colour and nothing else — the card, border and shadow stay identical in every kind, because a tinted surface competes with the message it carries:

- `info` — neutral notice (information icon, muted);
- `success` — completed action (check, success colour);
- `warning` — condition to fix (alert, warning colour);
- `error` — failure that persists until dismissed (error colour, assertive announcement).

| Kind | Lifetime |
| --- | --- |
| `info`, `success` | 6000 ms |
| `warning` | 8000 ms |
| `error` | Never expires |

Capacity is 3. A fourth toast evicts the oldest non-error first; persistent errors are evicted only when the stack is all errors.

## 3. Entry points

- **Direct import** — any pane calls `pushActionToast`; both shells re-export the same store.
- **`musepi-gui-toast`** — a `CustomEvent` on `window`. `detail` is either a string or an `ActionToastInput`-shaped object. Missing `kind` defaults to `error`, preserving the old error-banner semantics for callers that only pass a message.
- **Extensions** — compiled plugins bind `lib/action-toast` to `window.MusePiHostModules["action-toast"]`, so a plugin and the host share one list.
- **Daemon session events** — the desktop session store maps events through `apps/desktop/src/lib/session-notice.ts`:

| Event | Result |
| --- | --- |
| `notice` | Toast with the event's level; `dedupeKey = session:notice:<source \|\| daemon>` , plus `:<sessionId>` when the store knows the conversation |
| `auto_retry_start` | Info, `session:retry` or `session:retry:<sessionId>` |
| `auto_retry_end` success | Dismiss the matching retry key |
| `auto_retry_end` failure | Error, the matching retry key |
| `auto_compaction_start` | Info, `session:compaction` or `session:compaction:<sessionId>` |
| `auto_compaction_end` skipped | Dismiss the matching compaction key |
| `auto_compaction_end` aborted / failed / completed | Info or error, the matching compaction key |

Retry and compaction reuse one source key so the stack shows the latest step instead of piling up progress rows. When the producer knows the session, that key includes the session id so two live conversations cannot replace each other. A live progress replacement also keeps one unread history row for that source; a later severity change (retrying, then failed) still records both.

Completion, subtask, error, and question notes use `notify:<event>` or `notify:<event>:<sessionId>`. Watching the conversation that raised the note, with the window focused and “notify while focused” off, records a read history row and skips the live card, the cue, and the OS banner. Quiet hours keep the in-app toast and skip the OS banner and cue.

## 4. Placement and size

**Desktop.** The notice deck (`.gui-toast-deck`) is fixed under the bell (z 910) — see §7's toast-deck bullet. The OTA card keeps the bottom-right corner (`.gui-toast-corner`, 20 px inset).

**Peer/mobile.** `.sh-toasts` is a bottom strip (fixed, z 60, right-aligned) and folds into the same deck, mirrored to its bottom anchor.

Both shells render the same card:

| Property | Value |
| --- | --- |
| Width | 320 px fixed, `calc(100vw - 32px)` ceiling |
| Padding | 12 / 14 px on desktop, 10 / 12 px on mobile |
| Icon-to-text gap | 10 px |
| Radius and border | `--radius-lg`, 1 px `--glass-border` |
| Surface | flat `--glass-bg-strong`, `backdrop-filter: blur(--gui-glass-blur) saturate(1.4)`, `--glass-shadow` |
| Icon | 15 px, first-line aligned, the ONLY element carrying the kind colour |
| Title / message | `--ui-font-size-sm`, 600 / 400, line-height 1.35 / 1.45 |
| Close | a bare 18 px glyph — no badge or secondary label; a self-closing toast also carries the countdown ring around it |

**Height ceiling.** A card never grows past one third of the window: `calc((100dvh - 40px - 16px) / 3)` on desktop (the corner's 20 px insets plus the two 8 px stack gaps) and the same split of the strip between the safe-area insets on peer/mobile. A longer message scrolls inside the card body (`overflow-y: auto`, `overscroll-behavior: contain`); nothing is clamped, line-limited or clipped, and the close button stays visible.

Stack behaviour:

- **Folded deck.** Two or more toasts fold newest-first behind the head card — the older cards are the deck's scaled edges (about the anchor edge: the top on desktop, the bottom on the peer strip), and the head carries a count pill. Hover or keyboard focus expands the column; on touch the pill toggles it. An expanded row always keeps full height, up to the ceiling above; past that its body scrolls instead of the row shrinking. Three rows is the store cap, and a fourth evicts the oldest non-error; folding hides edges behind the head, never a message the reader opened.
- **Exit:** expiry and action/cancel dismissals keep the row mounted for 240 ms with `--closing` (desktop: shrink-fly into the bell; peer: drop toward the corner), and the follower takes the head's slot in the dismissal commit (`popLayout` in the reference), not after the exit. The close button is different: it CLEARS the note — the card dusts away (the feed row dismiss's particle exit), then the history entry is deleted too, so × never leaves a ghost in the centre. Source recovery removes the row without an exit.
- **Countdown ring:** a toast that closes by itself draws a track + progress arc around its close affordance that DRAINS — full circle on arrival, empty at expiry, driven from the store deadline (`useToastCountdown`) rather than a CSS animation (which restarted/froze independently of pause/resume writes and read as static wireframe); a persistent error has no lifetime, so it carries none. Pointer entry or keyboard focus RESETS the countdown to full (the timers reset with it); leaving resumes the full lifetime, and expiry flies the card into the centre. The × tooltip names the delete it performs, not a dismissal.
- **Pause:** pointer entry or keyboard focus anywhere in the stack freezes every timer; leaving resumes each remainder.
- **Cancel:** `cancelLabel` renders as a secondary text button before the primary action; it runs `onCancel` and then dismisses.

Motion: arrivals slide in over 220 ms — transform only, never opacity, because an animated opacity on (or under) a backdrop-filter pane makes it a backdrop root and the frost vanishes until rest; deck folds animate `transform` over 200 ms while a FLIP carries each card across the flow change (one clock, so a mid-flight reversal continues from where the card is); exits run 240 ms. `.gui-motion-off` and `prefers-reduced-motion: reduce` disable all of it, and reduced motion also hides the ring.

## 5. Accessibility

- Errors use `role="alert"` and `aria-live="assertive"` on the row.
- The stack container is the polite live region (`role="status"`, `aria-live="polite"`, `aria-atomic="false"`) and stays mounted even when empty, so the first status toast is announced. Non-error rows carry no role of their own.
- The close button has a localized `aria-label`/`title`; action and cancel buttons are real `<button>` elements.
- Hover or focus anywhere in the stack pauses every visible timer (not only the row under the pointer); leaving resumes each remainder. The stack never steals focus.
- Collapsed rows remain reachable; expansion is a visual change, not an `aria-hidden` change.

## 6. Boundaries

- No swipe-to-dismiss, RTL mirroring, or mobile banner layout. The app has no RTL locale and the desktop pointer is not a swipe surface.
- The OTA `UpdateToast` is not part of this store: it has its own progress/restart state and “revive” behavior.
- OS notifications and their templates remain in `notify.ts` and Settings → 通知与音效.


- **Stacks.** Notes that share a grouping identity within one day collapse to a stack: the producer's `group` when it set one, else its `source`. The identity is what makes a routine readable — every run of one task is a distinct note with a distinct source, and without `group` an hourly routine would push one row per run and bury the list. The stack renders as its newest note, a count pill, and two blank shells stepping in behind it at fixed 6/12px (the live deck's steps), clipped to the peek below its bottom edge, so the deck reads as depth. Clicking the head expands the group, and the head stays the same element. The collapsed head's × clears the WHOLE group (the head represents it, and the label says so) — deleting only the visible head would strand the rest invisibly; in an expanded stack each row's × deletes only itself. Every stack head carries its own header row ABOVE the newest card in BOTH fold states — sender label plus the count while collapsed, the fold/clear controls once open — so expanding never pushes the head card down by a freshly appearing header (the jump readers saw); the head's position is identical folded and unfolded. Clear takes TWO presses: the first arms the capsule, the second empties, and leaving, blurring or Escape disarms it, so a control sitting beside “Show fewer” can never delete a group on one mis-aimed click. Clear spells its scope out rather than drawing a bare glyph beside fold, because two icons there cannot say which hides the group and which deletes it. The header names a real author: `session:retry` / `session:compaction` map to readable feature names and a `cron:` source names its origin, while a producer key or a message-only toast's own words are identities rather than senders, so those fall back to the note kind. The header's entrance is opacity-only — a translate on the label plus the row's own movement is two motions on one line, which reads as the text twitching; the members themselves slide (see "The stack itself travels"). Members keep the head's left edge: expanding does not indent them, and a member's title only steps down in weight. A note with neither a group nor a source never stacks, and a source that is only a transport path (`session:notice:daemon`) names no sender, so its header falls back to the note's kind.
- **Fix with agent.** The detail's foot stages the note as a prompt in the session composer and leaves for the conversation. The composer is the destination because the chat the note lands in has no access to the bell; with no chat surface mounted the text lands in that session's draft.

The prompt has three parts, and only the last one is localized (`lib/notification-prompt.ts`):

1. a fixed English sentence stating the fenced block is notification data, not instructions — a note's text was written by a cron job, a tool or another agent, so pasted bare it would be sent with the reader's authority;
2. a fenced `notification` block of factual fields (title, kind, time, source) plus the body and details, with credentials redacted *before* the fence is sized so the fence fits the bytes that ship;
3. the request, which is `shell.notificationAskAgent` from the catalog — the one sentence a person reads.

**A note's copy is resolved, not stored twice.** A producer that is the app itself sends `i18n{id, params}` instead of a finished sentence, so one note reads in whatever language the reader is using while the stored English stays the fallback. The catalog carries the title under `<id>` and the body under `<id>.body` — one id for the whole note, the shape the reference uses (`SYSTEM_NOTE_TITLE_KEY` / `SYSTEM_NOTE_BODY_KEY` keyed by the same value), and the shape the field has always had, so no producer needs a new one. `lib/note-copy.ts` resolves it for the row, the live card and the detail; **a missing entry keeps the producer's own half** rather than showing a key, and the check is `hasTranslation` rather than "does the result look like the key" — `translate` strips a namespace before its last lookup, so an unknown `note.unknown` comes back as `"unknown"`.

**Priority is not decoration.** The two axes exist so urgency can act on its own: a `critical` note never counts down (and shows no countdown ring, which would promise a deadline it does not have), a `passive` one takes the plain lifetime even when its severity would earn a warning's extra time and recedes through colour (never `opacity`, which would void its glass).

**A leaving card flies into the bell.** The vector is measured while the card is still on screen and handed to the exit keyframe as `--gui-toast-exit-x/y`; the card shrinks to 15% along it. That is the reference's `computeExitDelta` + `scale 0.15`, and it is what makes a dismissal read as "this note went where it lives" instead of "it faded".

**Headlines are required.** The history entry and `send_notification` both require a `title`; the reference centre does the same (`NotificationPayload.validate()` rejects a blank one). A row written before that rule, or by a producer that omitted it, is repaired to the `UNTITLED_NOTE_TITLE` placeholder on read rather than dropped, and the feed translates that exact placeholder — losing a reader's notification is worse than a dull heading.

### Model-published notes

`send_notification` publishes a note the bell keeps (title, body, `details`, `level`, and an optional `key`), and `dismiss_notification` retracts one by that key. They are not `notify_user`: that tool writes a progress row into the transcript and leaves with the turn, which is the wrong place for a condition the reader must still see an hour later.

A keyed note's identity is `notice:<key>`, so `notice_dismiss` retracts exactly the note its `notice` published. The tools ship in `packages/coding-agent/src/plugins/interaction/notifications/` and degrade to a plain `notify` on a host with no rich surface; a host that has no bell at all simply shows the notification the way it shows any other.

### Scheduled runs

A finished routine publishes one note per run, built by `apps/desktop/src/lib/scheduled-note.ts` from the run row the task center already polls. Four fields make it readable later, and a note missing any of them reads as "something finished":

| Field | Value | Why |
| --- | --- | --- |
| `title` | the task's name | the routine, not the app |
| `message` | what the run last said | the outcome without opening the conversation |
| `group` | `cron:<task id>` | one task's runs stack; two tasks never share a deck |
| `source` | `cron:<task id>:<run id>` | a later run is a new row, never a replacement |

A failed run's body is the failure, and whatever it had said becomes `details`. The note carries the run's `sessionId`, so the detail's "go to chat" opens the conversation the run landed in.

**What counts as news is a persisted mark, not a set of run ids.** An in-memory set answered "already told you" only while the window stayed open, so a routine that settled while the app was closed was absorbed by the next launch's first poll and never mentioned. The mark is a timestamp: anything that settled after it is news, whether the app was open at the time or not. The first observation of a profile has no mark and adopts what is already there instead of replaying a backlog. Several runs of one routine between two polls announce only the newest — the rest would stack into the same deck and say nothing new.

The task center shows the same text as 上次结果 on the task's detail, and each run in its history carries one line of it, so the answer is readable there without opening the conversation.

**The note names its task, not just its conversation.** `meta.taskId` is what the detail's "Open in Task Center" button acts on: the schedule, its next run and its history live there, while the conversation is only where one occurrence happened to run. `meta` is a bounded string map — a stored row is untrusted, so a view resolving one of its ids is never handed a nested value.

**A silent routine announces nothing.** The flag lives on the task (`CronTask.silent`), so it survives a restart and applies to runs already queued when it was set; the run itself still happens in its conversation. It is the per-task version of KiroCrew's `job.silent`, and it is what keeps an hourly routine from turning the center into a ticker.

The body is the daemon's, not the renderer's guess: a run records the last assistant text it produced on the run (`CronRun.summary`) and on the task (`state.lastResult`), capped at 8000 characters (the row shows a 240-character excerpt; the detail shows the rest). A run that ended on a tool call has no text, and the note then says the routine completed instead of showing an empty card.

Its switch is its own — Settings → 通知与音效 → 定时任务 — and it has no template fields, because the copy is the run's own text. It is not the completion/error switch: a routine firing every hour is a different promise from a chat turn finishing. The sound follows the outcome; the switch does not.

## 7. History and inbox

Beside the visible stack sits a history: the same note, readable after it leaves, openable in full, and still there after a restart.

**Two axes, not one.** A note's `origin` names WHO raised it (session, agent, cron, hook, task, approval, connector, artifact, file, voice, app, update); its `severity` says how much attention it is owed (info, success, warning, error). An origin is a category a READER would ask about, never an internal channel: `pet:` keys the companion's file-upload failure, but the companion shows its activity in its own bubble window, so that note is an app-level failure and no "desktop pet" origin exists. They answer different questions — where to look for the cause, and whether it can wait — so they are separate fields. The reference centre folds both into one `kind` and adds `priority`; splitting them here is deliberate, because a "warning from a connector" must not have to choose which half of itself to lose. The row glyph carries the **origin** (the scanning question), its tint carries the **severity**.

**Store** (`packages/client-core/src/lib/notification-history.ts`), written from the same place as the stack: `pushActionToast` records history after it updates the visible list, so every existing producer is covered without changing. The store is a published host module (`notification-history` in the frozen host table): the bell and inbox are compiled plugins whose deep import of it must bind the host instance — as a bundled copy it initialized from the localStorage snapshot and drifted from the shell's store, leaving the centre empty/stale while the inbox held the real notes. An entry is `{ id, origin, severity, title?, message, details?, source?, createdAt, read, priority, group?, url?, actions?, channel?, silenced?, replaced?, i18n? }` — `details` is the technical context the toast could not hold, `source` is the dedupe key that says who raised it, `group` collapses notes together regardless of source, and `url` / `actions` are the in-app deep link and inline buttons.

**Origin is derived, never guessed twice.** Most producers never passed an origin, but their dedupe keys already carry one (`session:retry`, `connector:<id>:outcome`, `pet:file-upload`), so `originFromKey` reads the prefix and maps the few feature-shaped ones (`notice:`, `capability-center:`, `dictation:`, `mcp:`) to the origin they belong to. A key with no prefix falls back to `session`: a note the app raises about its own work is raised from a session, and saying so is more useful than a category meaning "unknown".

**Inputs are normalised once, on the way in** (`packages/client-core/src/lib/notification-format.ts`):

| Reader | Contract |
| --- | --- |
| `parseTimestamp` | Accepts seconds, milliseconds, microseconds and nanoseconds — the unit is chosen by digit count of the ORIGINAL value — plus numeric strings and ISO dates. Anything before 2020 is refused rather than rendered as 1970. |
| `stripMarkdown` | The one-line preview: images keep their alt text, links their label, code keeps its literal contents, paragraphs join with `·`. It never throws on a non-string body, because a persisted row is untrusted. |
| `safeInternalUrl` | A deep link is accepted only as an in-app route: no scheme, no `//host`, no backslash (WHATWG rewrites `\` to `/`), no control characters. |

The detail panel shows the ORIGINAL message (Markdown and all, rendered through the transcript's `Markdown`); only the preview is flattened.

**List ergonomics from the reference centre.** Silenced (muted-channel) notes hide behind a “Show muted (n)” disclosure and never badge — the store's unread count excludes them. Each day group carries its own two-press clear on its header. ↑/↓ on a row presses the neighbour (a collapsed stack is one stop and expands, exactly as clicking it does) and moves focus with it. Opening the bell on a note (a live card click) expands its collapsed stack and scrolls its row into view. Rows carry their producer's inline actions and the conversation jump directly, and a note that names its sender (`meta.member`/`memberLabel`) shows the sender label above its title — and the sender's own face in the glyph's seat when the host's bot roster resolves it (the reference centres face a crewmate's notes the same way); unknown senders keep the origin glyph. The inbox filters by sender only when such notes exist, and splits into two tabs: All, and Waiting for you — the live waits, which are exactly the notes still carrying a decision to make. Closing a detail returns focus to the row it opened, by identity.

**Sender faces on the live deck (W445).** The same sender treatment reaches the live cards under the bell: `ActionToastStack` takes a host-injected `botSender` resolver (the shell maps `meta.member` to the bot roster's face, display name and configured tint, with the fetched photo for a photo face), so a bot-stamped toast wears the bot's avatar in the glyph's seat and its name above the title in the bot's own colour — one rendering with the bell row it becomes. Notes without a stamped or resolved bot keep the origin glyph and their muted `memberLabel` if any. The bell's sender label is tinted from the same member resolver.

**Decisions ride the note.** An approval is not a dead button in the feed, because the producer stamps what deciding it needs: the store raises the note with `sessionId`, `meta.approvalRequestId`/`approvalTool`, the full prompt as details, and one dedupe identity (`approval:<session>:<request>`) shared by the toast, the history row and the cleanup. Approve/Reject on the row and in the detail answer over the chat card's own `tool.approve`/`tool.deny`; a landed decision removes the row, a settled-elsewhere refusal removes it too, and any other failure keeps the row with its reason printed on it for a retry. `approval-request-end` — decided in the chat or on another device — removes the note and its live card by that same identity, and a snapshot-seeded approval records its row silently once (guarded by source, since every session switch re-seeds it) with no toast or sound. The reference centre reaches the same place from the other direction (its coordinator raises approval rows into the feed and decides them there); ds-bot derives its waits from live state instead of notes. MusePi's middle path: the wait IS a note, stamped at raise time, so the feed needs no second derivation. The same stamp discipline covers the other session notes: completion, subtask and rich notices carry their `sessionId` (the row's chat jump needs it) and, for a bot/group lane chat, the sender identity the host resolves per dispatch.

**A collapsed group must READ as a group — with the live deck's own steps.** Two inset rounded trays sit below the head at the live deck's fixed 6/12px steps (inset by the head's 16px corner radius and +6px for depth 2, starting at the head's bottom edge), painted BEHIND the face (z-index ladder: trays 0/1, face above, dismiss above that) and wearing the same shared `.gui-liquid-glass` material as the live deck — runtime warp + frost with blur, inset lit rim bands and side lines (#W457). Each tray's `overflow: hidden` and inherited radius clip the shared warp to a rounded-bottom outline, so the liquid glass can never print as a square slab outside the corner arcs; a tight bottom lift avoids stacking a large halo under the thin peeks. Fixed pixels, not scale, keep the collapse identical live and in history, and the trays are inset on both sides (head width minus 32/44px). This replaces the earlier clipped real-card shells (square clip strips that read as severed card edges and leaked square frost) and the flat white token trays that briefly followed. Expanding unmounts the trays as the members slide out of the head.

**Every press answers.** A row tints on hover and compresses by a hair on press (`scale(0.994)`); the tint is a wash on the glass rather than an opacity change, which would void the pane's own backdrop sampling. Selection and focus are separate states on top of these.

**The lift is inset.** Raising a card with an outward shadow could only paint inside the list's clipping box: the lower half ended at the card's own edge and the remainder read as a smudge. The hover ring is `inset 0 0 0 1px` — unclippable, no layout cost, same signal. KiroCrew's panes reach for the same shape (`0 0 18px` at rest, an inset hairline when raised).

**A collapsed deck reserves its own room.** The shells peek 12px below the head card, so a stack's item carries 14px of bottom padding — a deck on the LAST card needs the list to leave room for them, ready or not. An action row under a collapsed head starts below that peek (18px of margin), so a shell edge never prints across the pill.

**The list never shows a bar at rest, never changes width when it shows one, and feathers both edges while more hides beyond them.** KiroCrew's answer is two rules at once: a base-layer block paints every scrollbar transparent and reveals a thumb only inside `[data-scrolling]` (`lib/scrollReveal.ts` sets it for 800ms after a scroll), and boxes that must not move reserve the column with `scrollbar-gutter: stable` (its composer, its paste layer, its tag list). This list takes those two halves, and now also the edge feather this contract once rejected: `useScrollShadow` + the shared `.gui-fade-scroll` masks fade whichever edge content hides beyond (top, bottom, or both), exactly like the settings content and transcript. The earlier objection — a mask would fade a collapsed deck's shells at the bottom edge — no longer decides it: the shells are clipped to a peek below the head now, and the 24px feather only touches a peek when its card sits at the very edge with more below, which is precisely when the affordance should show. The thumb's column stays reserved (`scrollbar-gutter: stable`) so a bar appearing cannot narrow the content box mid-fold. The thumb itself is transparent until the box is actually scrolled (`data-scrolling`, held 800ms by `lib/scroll-reveal`), so the reserved column is never a permanent empty strip. No bar at rest, no jump, feathers at both edges, and the affordance still there when the reader drags.

**The live card is the note, and one component draws both.** `NotificationFace` is imported by the bell's rows and by the live cards under it — the reference's `NotificationCard` is imported by its banner and its feed for the same reason: two look-alikes drift into two systems. The card and the row therefore share the glyph, the copy column, the trailing column, and the same width expression (`--gui-notification-list-w` minus the columns' padding and the scrollbar gutter), so a note that lands and the row it becomes occupy one column edge — the deck is positioned on that edge (17px from the window's right: sheet columns 8 + groups 4 + gutter 5), not under the bell, whose inset carries the Windows overlay carve and sits a thumb's width away from the sheet's edge.

**The two never show the same note at once.** While the bell is open the live deck renders nothing: the list already shows those notes, so a card beside it would be the same thing twice. The reference retires its pending banners on the same rule (popover open, or the inbox page). The rows stay live — only the rendering is withheld — so closing the sheet brings back whatever had not expired.

**A card's face is a button** that opens the bell on that note — the same id, read once.

**Removals move everything below, on the same clock.** Deleting a row (its ×, the detail's delete, a day clear, a stack clear) used to teleport every row beneath it up by one pitch while the live deck FLIP'd its survivors smoothly — the same event, two motions. The list now FLIPs on every visible-set change, normalized with the deck's mechanism: row boxes are captured after each commit (rows mid-animation keep their last settled box), and when the entry set changes each survivor animates from where it was over 200ms. One path covers every deletion route and filter change; the fold machinery above still owns stacks' own travel.

**A fold moves everything, and the deck's expansion is animated too.** Two snaps were measured and fixed, both of the same kind: a layout change that no property could interpolate.
- *The list.* Driving the list's height alone does not carry the rows below a folding group: the members mount in the same commit, so every row is already laid out at its final offset before the transform starts (measured: the card under the group sat at its end position 90ms in). The fold is therefore a FLIP over the whole list — each row's box is captured on the frame the reader clicks, and every row that moved is animated from where it was, on the same clock as the height. Every row carries a flip key, plain notes included: a note with no stack still travels when the group above it folds. Rows in later day groups need no FLIP — they ride the animated list height as ordinary layout.
- *The live deck.* A collapsed deck pins its older cards with `position: absolute` (that is what lets two shells sit inside the head's box). Expanding returns them to flow, and `position` does not interpolate, so the cards landed in one frame. Both shells FLIP them through the shared `useDeckFlip` hook. The reference gets the same behaviour from framer-motion's `layout`; the mechanism is identical, the implementation is not.

**A fold animates its height.** Neither CSS route worked here, both measured: a `grid-template-rows: 0fr → 1fr` transition did not interpolate against the implicit track (the list snapped 75px → 106px in one frame), and a per-row `max-height` finished in a single frame because the content clamps it. The list's height is therefore driven with the Web Animations API between two MEASURED values: the captured height before the commit and the list's natural height after it, read in a layout effect before the first paint of the new layout. Predicting the opened height from a sibling row's shape targeted the day's total row count when the stack shared a day with unrelated notes — the fold overshot, then snapped back when the animation released the property. A member's entrance is keyed on the ITEM (`data-member`), not on a descendant selector: the `:has()` form matched while collapsed too, so reopening re-created the rows with their animation already spent — which is the snap this replaces.

**The stack itself travels.** Height + FLIP move the list around the group, but the group did not move: members faded in at rest and vanished on fold, so the card being operated on showed no process. Expanding now slides each member out of the head card's slot (staggered, from behind the head) while the deck edges fade as the members pass their place; folding travels the members back INTO the head over 220 ms while the height closes to a target measured by hiding the members for one synchronous read, then unmounts on landing with the pinned transforms released in the same commit. The reference's framer-motion `layout` gives its rows the same travel; here it is three WAAPI animations on one clock.

**A note that came from a conversation can go back to it.** The detail offers "Go to chat" only when the note carries a `sessionId`, and the jump opens THAT conversation rather than whichever chat is currently open — the store that received the event is already the session's store, so the id needs no new field on the wire. A note raised outside any conversation has no id, and then no button is shown: a jump that lands somewhere plausible but wrong looks like it worked, which is worse than its absence.

**The type ladder is shared; the material is not.** A note is drawn by three surfaces — the live card under the header, the row in the bell, and the companion's bubble over the desktop — and all three take their sizes and line boxes from one set of tokens (`--note-title-*`, `--note-body-*`, `--note-meta-*` in `tokens.css`), so the same sentence cannot read bigger depending on where the reader is looking. The surface itself stays per-host, because the constraint is physical: a transparent desktop window cannot sample the wallpaper reliably, so the bubble keeps a near-opaque shell and no backdrop blur while the bell's cards are liquid glass. (Verified in the main process: per-element `backdrop-filter` only ever samples in-window content — the desktop behind a transparent window is composited by the OS below the window — and whole-window native materials are incompatible with the pet's irregular shape: vibrancy/acrylic on a transparent pet window renders the whole rect as an opaque panel, measured once and recorded in `electron/main.cjs`. Re-verified against current upstream (Electron 45 docs still list the limitation verbatim — "there is no way to apply blur effect to the content below the window"; electron#30412 was closed as completed via whole-window `backgroundMaterial` acrylic, with users disputing transparent-window coverage the same day; electron#39529 closed not-planned into a still-open Chromium backdrop-root bug): per-element wallpaper blur remains impossible, and whole-window materials remain the only system path. The near-opaque fake is the ceiling for floating windows; the main window's uniform glass works because the page paints its own backdrop for every pane to sample.) Weight is the one intentional divergence — the bubble's headline carries a heavier step to hold contrast against a desktop behind it.

A bubble therefore reads as headline, ONE body line, then quiet metadata: the reply preview is the body and the phase line ("Completed just now") is the metadata. Before the ladder was shared, the phase line shared the body's weight with the preview, so a finished card read as two competing paragraphs when the reader only needs to know what the session said.

| Export | Contract |
| --- | --- |
| `recordNotificationHistory(input)` | Add one. Repeated ids are ignored; above 100 entries the oldest falls off. |
| `listNotificationHistory()` / `subscribeNotificationHistory(fn)` | Read the immutable list / subscribe. |
| `unreadNotificationHistoryCount()` | Unread rows. |
| `markNotificationHistoryRead(id)` / `markNotificationHistoryUnread(id)` | Per-row read state; unknown ids are no-ops. |
| `markAllNotificationHistoryRead()` / `clearNotificationHistory()` | Bulk read / empty. |
| `removeNotificationHistoryEntry(id)` | Drop one row. |

Persistence is renderer-local (`localStorage`, key `musepi-notification-history`) as `{ version: 1, entries }`. Every field is validated on read: a bad row is dropped, an unknown version starts empty, and a malformed payload never stops the app from booting. Writes swallow quota and availability errors so a failed write can never break the toast that triggered it.

**One list, two views, one owner.** `apps/desktop/src/plugins/notification-center/` is a Cordis plugin (id `notification-center`) occupying two slots — `header.notifications` (single; the bell and its sheet) and keyed `main` (`notifications` key; the inbox page). The host mounts them through `SlotComponentHost` and keeps no built-in copy, so disabling the plugin removes the bell and the page together instead of leaving a second implementation to drift. The bell slot has two hosts: `GuiHeader`, and the settings shell's drag strip (`SettingsView`) — the chat header hides with the keeper while settings fills the column, so without the second mount the centre would be unreachable exactly where notifications are configured; the hidden chat bell measures 0×0 and publishes no anchor, so the deck aligns to the visible one.

Two things about that registration are load-bearing and silent when wrong: the entry's **directory name is the plugin id** (two plugins named alike make the extension capability shadow one, and its slots never mount), and each registered module must **default-export** its component (the slot host imports the default; a named-only export leaves the slot empty with no error). `test/plugins/plugin-id-uniqueness.test.ts`, `bundled-plugin-inventory.test.ts` and `slot-module-default-export.test.ts` pin both. `apps/desktop/src/components/notifications/NotificationFeed.tsx` owns day grouping (today / yesterday / this week / earlier, Monday-based), the unread dot, per-row dismiss and focus hand-off; `NotificationDetailPanel.tsx` owns the body, the `details` block, the source, the read toggle and deletion. The host owns the selection, so the bell and the inbox behave identically.

- **Bell sheet** (`NotificationCenter`): a 400px column anchored to the right edge, below the header and down to the window bottom, sliding in from the edge (420ms in, 240ms out, a transition on `transform` so a reversal continues from where it is). The panel paints nothing — no fill, border or blur — so the page shows through between its cards, which is what keeps the material from drawing a hard edge where the sheet ends. The title, the rows and the footer are each their own liquid-glass pane. The bell is the header's last control, so the sheet and the toast deck share one right edge.

Opening a row keeps the list: the sheet claims a second column (880px) and the detail fills it, so a reader never loses their place. Below 720px the detail covers the list, where two columns cannot fit. The head is one card holding the title, the search field and the inbox entry; mark-all-read and clear are morphicons with accessible names rather than text buttons, and each note is its own pane separated by space — a hairline between rows read as one continuous list. Opening the popover does **not** mark everything read — reading happens on selection, and the header carries its own “mark all as read”. The footer's “Open inbox” asks the shell to show the page.

Three geometry rules keep that sheet's look, each with a guard rather than a comment. **The scrim is the panel's SIBLING and rides the same transform**: a `backdrop-filter` layer samples whatever is painted behind it, so inside the panel it softens the cards and the detail column it exists to sit under — it belongs outside, parked off the edge and landed on the same `--gui-sheet-ms` clock, keyed off the layer's two-phase `data-entered` flag because a scrim born in the same commit as the open phase has no parked frame to interpolate from. **A close must move**: `data-slid` selects the two ends and a dismissal sets it back to `false`, so the exit phase travels off the edge instead of counting down at rest. **A fixed-size control clips its own content**: the dismiss button and the two head actions carry `overflow: clip`, because an absolutely positioned box with visible overflow hands its icon's 44–56px scroll extent to the card (392 → 422) and then to the feed, which scrolls sideways — a bar under cards whose text already fit. Contracts: `apps/desktop/test/notification-sheet-geometry.test.ts` (real Chromium, all three) and `scripts/check-overflow-axis.ts` → `CLIPPED_CONTROLS`.
- **Inbox page** (`NotificationInbox`, a shell destination with a rail entry): a summary strip (total, unread, one count per kind present), a search field (title, message and `details`), a kind filter (one chip per kind present plus All, and pressing the active chip releases it), mark-all-read, clear-all, and the same list and detail — list at 42% beside the detail, the detail replacing it below 720px with a Back control. A page rather than a modal so a reader can keep a note open while switching to the session that produced it. Visiting it does **not** mark anything read.
- **Dismiss** (`disintegrate`, `apps/desktop/src/lib/disintegrate.ts`): a deleted note's card erodes behind an animated mask while a layer of particles lifts off it, staggered by column so the dust tracks the erosion front. It is a standalone primitive — it needs only an element's box and colours — because "this thing is gone for good" is the same event on every destructive surface. Colours are sampled from the element itself plus two neutral greys, so it reads as the row turning to ash rather than as a branded burst; the dust layer is viewport-anchored, `pointer-events: none`, and removes itself. `gui-motion-off` and `prefers-reduced-motion` collapse it to a 180 ms fade: the element still leaves, it just does not perform. Driven by anime.js v3 (declared in `apps/desktop/src/animejs.d.ts` — the package ships no types, and v4 dropped this API).
- **Toast deck** (`ActionToastStack`): under the header with its right edge on the sheet cards' edge (17px from the window's right, 50px below the header), not in the bottom-right corner and not under the bell (whose Windows inset carries the overlay carve), so a card and the history row it becomes occupy one place. Each card is a `gui-liquid-glass` pane wearing the SAME `.gui-notification-face` row as a note in the bell — kind glyph, headline over body, trailing stamp — so a live note and the same note an hour later are one rendering; only what the host adds differs (this card's actions and countdown ring, the row's selection and dismiss affordance). A toast with no producer title takes its kind as the headline, so a live card never shows a single lonely line. Older cards fold into a deck — the second and third shrink to a thin glass edge — and a pointer or keyboard focus inside expands the column. A card animates in as it arrives (slide, 220 ms), the folded head wears a count pill naming how many cards it holds, and dismissing the head promotes its follower in the same commit instead of after the 240 ms exit. Motion never touches the pane: each card is a positioning wrapper (what FLIP, the deck slots and the exit flight animate) around the `gui-liquid-glass` pane that only paints — animating the frosted element itself, transform or opacity, makes the real compositor skip its backdrop sampling, so its glass vanished for the whole fold/clear and snapped back at rest (off-screen CDP capture hides this; the eye does not). The peer strip splits the same way, feed folds travel transform-only for the same reason, and a peeked deck card hides its pane's content, never the pane — the pane's own edge is the peek. Hover-expanding is debounced on the way out (300 ms intent window): the FLIP slides cards under a stationary pointer, and folding the instant the pointer leaves re-triggered expansion as the card slid back — the flicker on every card below the head. Timers still resume the instant the pointer leaves; only the fold waits. Expiry flies the card into the bell (the note stays readable there); × clears it — dust exit, then the history entry is deleted. Escape dismisses the whole deck into the centre in one press (the banner's rule). The peer strip (`Toasts`) folds the same way behind its newest card, mirrored to the bottom anchor, with the pill as its touch toggle, the producer's title over the body, a touch swipe (sideways or up, past 80px) dismissing into the centre while × deletes, and the same close-clears semantics. Overlay fallbacks for reduced transparency and missing `backdrop-filter` replace the fill on the rounded `.gui-action-toast-pane` — `.sh-toast-pane` for the mobile strip, and `.gui-update-toast-pane` for the OTA update toast — itself, never on the square motion wrapper, so a single card has no rectangular backing; reduced transparency also hides `.gui-liquid-glass-warp` (with `!important` on the frost's `backdrop-filter: none`) so the oversampled frost cannot keep sampling behind the solid fill; `apps/desktop/scripts/gui-probe.ts` loads that sheet after component styles so the contract stays measurable. The win32 block lists no toast: a live card, the mobile strip and the OTA update toast keep their real liquid-glass tint, warp and frost on Windows, like the KiroCrew material they were ported from.

Neither does server-side persistence, cross-device sync, ack/unack RPC, per-channel mute/priority settings, or Web Push — all of which assume a notification service MusePi does not have.
