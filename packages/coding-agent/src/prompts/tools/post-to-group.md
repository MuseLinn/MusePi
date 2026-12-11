Post a message into a group (room) you belong to, and collect who answered.

- **`group`** — the room's exact id or unambiguous name from `list_bots`. You must be a member; a bot cannot post into a room it is not in.
- **`message`** — what to say, self-contained: members read it in the room without seeing this conversation.

Your line lands in the room timeline under YOUR name (never disguised as the person's), then the room's routing — an `@name` in the text, or the room's answering rule — decides who replies. You never answer your own post. Replies are returned in `spoke` (who said what), with `failed` listing members whose turn broke and `skipped` when nobody was routed to answer.

Use this to actually run a group conversation: post a question or task, read the answers here, and only then report to the person. For a private exchange with one bot, use `bot_message` instead — a group post is visible to every member.
