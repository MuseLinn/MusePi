Update another bot's identity (main bot only), or read it in full.

- **`bot`** — the target, by exact id or unambiguous display name from `list_bots`.
- **`action: "get"`** reads the target's full stored identity (workspace, preset, avatar, flags) plus its persona notes (`identity`/`soul`/`user` text) and writes nothing. `list_bots` never carries persona text; use `get` before replacing a note you have not seen. To read or change your OWN profile, use `manage_bot_profile` in your own session instead.
- Fields left unset keep their current values; sending an empty string clears `title`, `description`, `model` and `workspace`. `name` must be 1–40 characters; `avatar`/`color` follow the same catalogues as `manage_bot_profile`; `workspace` must be an absolute path of an existing folder (leave unset for the bot's own folder). A bot's agent preset is **not** a field here: only the person can change it, in the settings face.
- **`section`** — move the bot between sidebar sections: pass an existing section's name or id, or a new name to create a section at the end of the list; an empty string removes it from every section. Main Bot only (like every other `update_bot` write). `list_bots` returns the current `sections`; renaming, deleting or reordering sections themselves is the user's sidebar action and has no model tool.
- **`identity` / `soul` / `user`** replace that persona note.

Placement marks (main/pinned/hidden) are not fields here — the lane owns those. Only the main bot may update another bot; if you are not the main bot, ask it with `message_bot` (mode `ask`) stating exactly what to change. To discover valid model references first, use `list_bot_models`.
