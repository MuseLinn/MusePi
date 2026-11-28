# Notification center and inbox design

## Intent

The in-app toast stack is transient by contract: when a toast leaves, it is gone. The bell in the
desktop header keeps a 100-entry in-memory history so the last notices are still readable, but a row
shows one line of text and cannot be opened, so a long error is unrecoverable the moment the toast
expires, and nothing survives a restart.

KiroCrew's bell answers the same need with a persistent notification center: a feed of durable notes,
a detail panel reachable from a row, and a full inbox page. Its structure — one feed component behind
both the bell popover and the inbox, the host owning the selected row, date-grouped rows, a detail
card beside the list on desktop and over it on a narrow window — is what this change absorbs. Its
server (a JSONL log, ack/unack RPC, per-channel settings, Web Push) is not: MusePi has one renderer and
no notification service, so the store stays local.

## Goals

- A history entry carries everything a reader needs after the toast is gone: kind, title, body,
  technical details, the source that produced it, when it arrived, and whether it was read.
- History survives a restart, bounded and migration-safe.
- One feed component serves the bell popover and the full inbox; the host owns which row is selected.
- A detail panel shows the full body and details, and offers "clear this notification" plus the row's
  provenance.
- A full-window inbox with a summary strip, search, date grouping, per-row dismiss, clear-all, and
  mark-all-read.
- The toast stack keeps its existing contract: transient, capacity 3, TTL by kind, no behaviour change.

## Non-goals

- Server-side persistence, cross-device sync, ack/unack RPC, per-channel mute/priority settings, Web
  Push subscriptions. All of that assumes a notification service MusePi does not have.
- Approvals, cron results, or task-runner hand-offs as notification kinds. Those are chat-surfaced
  cards in this product, not notes in a bell.
- Changing which events raise a toast, or the toast's placement, lifetime, or capacity.
- A rail destination for the inbox. The inbox opens over the shell; promoting it to a first-class
  view is a later decision that does not touch the feed.
- Swipe-to-dismiss and RTL mirroring.

## Constraints

- `notification-history.ts` stays React-free and i18n-free, like `action-toast.ts`. Views own
  formatting and copy.
- Toast history keeps writing through `pushActionToast`: one write path, every producer covered.
- The store is the single owner of read state; a row's read toggle and "mark all read" go through it.
- Persistence is renderer-local (`localStorage`), matching the app's other renderer preferences. A
  failed write must never break a toast.
- The desktop bell keeps `MenuPopup` for dismissal/anchor behaviour; the inbox reuses `DialogFrame`
  for portal, Escape, focus trap, and enter/exit.
- Extension identity is untouched: `action-toast`'s exported names and module path stay as they are.

## Approaches

1. **Server-backed center.** Reproduce KiroCrew: a daemon-side notification log with list/ack/delete
   RPC and a renderer slice. Faithful, and the only version that survives a client reload on another
   device — but it adds a daemon service, a wire contract, and a migration for a single-renderer
   product, for a feature whose whole value is "what did I miss while this window was open".
   Rejected.
2. **Local history, one feed, bell + full-window inbox.** Widen the existing history entry, persist it,
   and split the bell's body into a shared feed + detail pair that the inbox also uses; the inbox is a
   full-size `DialogFrame` over the shell. Smallest change that delivers the reported need, keeps the
   toast contract, and leaves the store the single place a server would later plug into. **Chosen.**
3. **Detail-on-row only.** Make each history row expand in place instead of routing to a panel. Cheaper,
   but a long error body pushes every other row off screen, and there is no page to hold a summary or a
   search field. Rejected.

## Design

### Store: `packages/client-core/src/lib/notification-history.ts`

```ts
interface NotificationHistoryEntry {
	id: number;
	kind: ActionToastKind;
	title?: string;
	message: string;
	/** Technical context the toast carried but could not show in full. */
	details?: string;
	/** The toast's dedupe key — who produced the note. */
	source?: string;
	createdAt: number;
	read: boolean;
}
```

- `recordNotificationHistory(input)` prepends, dedupes by id, caps at `MAX_NOTIFICATION_HISTORY` (100),
  and persists.
- New: `markNotificationHistoryRead(id)`, `removeNotificationHistoryEntry(id)`.
- Existing: `listNotificationHistory`, `unreadNotificationHistoryCount`,
  `markAllNotificationHistoryRead`, `clearNotificationHistory`, `subscribeNotificationHistory`.
- Persistence: one `localStorage` key holding `{ version: 1, entries }`. Reads tolerate a missing key,
  malformed JSON, an unknown version, and rows with wrong field types — a bad row is dropped, never
  thrown, and the store starts empty rather than failing the app. Writes are attempted on every
  mutation and swallow quota/availability errors. `action-toast.ts` records `details` and `dedupeKey`
  alongside the text it already copies, so no producer changes.

### Feed: `apps/desktop/src/components/notifications/NotificationFeed.tsx`

Presentational, no router, no store ownership beyond subscribing. Props: `entries`, `selectedId`,
`onSelect`, `query`/`onQueryChange` (inbox only), `variant: "popover" | "page"`, plus optional header
and footer slots.

- Rows are grouped by day: 今天 / 昨天 / 本周 / 更早, computed from `createdAt` in the active locale's
  day boundary.
- A row is a button: kind glyph, title or message as the heading, a two-line body excerpt, relative
  time, and an unread dot. Selection paints the accent tint.
- Each row carries a dismiss control (bare ×, revealed on hover/focus) that removes one entry.

### Detail: `apps/desktop/src/components/notifications/NotificationDetailPanel.tsx`

Header (glyph, title, close), a meta bar (kind label, full timestamp, read/unread toggle), a body card
showing `message` and — when present — `details` in a monospace block that wraps, and a footer with the
row's source and a "delete this notification" action. The close control returns focus to the list.

### Bell popover

`NotificationCenter` keeps the trigger, badge, `99+` cap, mark-all-on-open, and `MenuPopup`. Its body
becomes the shared feed at `variant="popover"`; the popover widens to hold the detail panel beside the
list (`min(640px, calc(100vw - 16px))`) and the detail stacks over the list below a 520px container
width, matching the page's breakpoint. A footer link opens the inbox and closes the popover.

### Inbox

`NotificationInbox` is a full-size `DialogFrame` mounted by the header next to `NotificationCenter`,
opened by the popover's footer link. Content:

- a summary strip: total, unread, and one count per kind that is present;
- a toolbar: search field, mark-all-read, clear-all;
- the shared feed at `variant="page"` on the left, the detail panel on the right (over the feed below
  the breakpoint);
- an empty state that says the inbox is empty and offers nothing else.

Opening the inbox marks all read once, like the popover does today.

### Copy and styling

New locale keys live in `packages/client/locale/src/client/{en-US,zh-CN}/shell.ts` under the existing
`shell.notification*` block. Styles go to `apps/desktop/src/styles/gui-widgets.css` beside the current
`.gui-notification-*` rules, reusing `--color-surface-raised`, `--color-hover`, `--radius-lg`,
`--ui-font-size-*`, `--color-danger`, `--color-success`, `--color-warning`.

### Documentation and changelog

- `docs/gui-notification-spec.md` + `.zh-CN.md`: §1 drops "no persistent notification center" and
  names the history/inbox split; a new section documents the store fields, persistence and versioning,
  the feed/detail contract, the inbox layout, and the boundaries that remain (no server, no channels).
- `docs/gui-implementation.md` §45 appendix: the history entry now persists and the feed is shared.
- `packages/coding-agent/CHANGELOG.musepi.md` under `[Unreleased]` with an inline English line.

### Verification

- Store: `bun test packages/client-core/src/lib/notification-history.test.ts` — covers the new fields,
  per-row read/remove, persistence round-trip, and corrupted-payload tolerance.
- Views: `bun test apps/desktop/test/notification-center.test.tsx` (popover opens the detail, the
  footer link opens the inbox) and a new `notification-inbox.test.tsx` (summary counts, search,
  grouping, dismiss, clear).
- Gates: `bun --cwd=packages/client-core run check`, `bun --cwd=apps/desktop run check`,
  `bun check:docs`, `bun check:changelog-i18n`, `bun check:css-structure`.
- Manual: raise a toast, let it expire, open the bell, open the row, read the details, open the inbox,
  search for it, restart the app, and confirm the entry is still there with its read state.

## Decisions left to the builder

- The exact breakpoint for stacking the detail over the feed (520px is the starting point, measured
  against a 360px minimum comfortable list width).
- Whether the inbox is a `DialogFrame` or a shell view; `DialogFrame` is the call here because it
  needs no change to the view matrix, and swapping it later leaves the feed untouched.
- Whether day grouping uses locale week start or a fixed Monday; the fixed Monday matches the task
  center's calendar.
