Create a new bot identity on this team.

- **`name`** (required) — its display name, 1–40 characters. The id is derived from the name; a taken slug gets a numeric suffix, and a name another bot already has is refused (use that bot instead).
- **`title`** — a short role label ("画师", "Code reviewer").
- **`description`** — one sentence saying what this bot is for; it shows in the lane list and search.
- **`identity` / `soul` / `user`** — the bot's persona notes: who it is, how it behaves, who it serves. They become part of its system prompt from its first turn. Write concrete instructions, not a vague wish.
- **`template`** — optional starting bundle by id (`researcher`, `coder`, `writer`, `assistant`, or a user template the person keeps in `bot-templates/`). It supplies role label, description, preset, model, look and persona notes; every field you pass explicitly overrides it, per persona part too. Use it when the ask is "a bot like X" rather than a bespoke brief.
- **`model`** — optional `provider/id` (optionally `:level`). Leave unset to inherit the app default, like the creator does when unset.
- **`preset`** — optional agent preset id. **`workspace`** — optional absolute path of an existing folder; leave unset for the bot's own folder.
- **`section`** — optional sidebar section to group this bot under: an existing section's name or id, or a new name (the section is created at the end of the list). Empty or omitted leaves it ungrouped. Sections only organize the sidebar; they never change the bot's identity or conversation.

Only the MAIN bot may create bots. Check `list_bots` first to avoid duplicates. If you are not the main bot, ask the main bot with `message_bot` (mode `ask`) to create it, stating the name and purpose. Creating a bot does not open a conversation with it and does not message it — afterwards use `message_bot` or `post_to_group` to talk to it.

A new bot is never made main, pinned or hidden by creation.
