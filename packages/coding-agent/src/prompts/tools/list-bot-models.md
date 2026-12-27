List the built-in models (`models`) and detected, drivable local third-party agent runtimes (`engines`) a bot can run on.

- **`models`** — `provider/id` references for `create_bot` and `update_bot` (`model`). Each row carries its display name, provider label, and the `efforts` (thinking levels) it serves — append `:level` to the reference to pin one, e.g. `provider/id:high`. An empty `efforts` list means the model takes no level suffix. Leave `model` unset instead of guessing when the person has not named one: the bot then follows the app default.
- **`engines`** — detected local third-party CLI runtimes (`route: "local:<id>"`, e.g. `local:opencode`, `local:claude`, `local:codex`) that can be passed as `engine` to `create_bot` when the user asks for a bot backed by a local agent runtime.
