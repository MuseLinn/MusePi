Read this app's settings: which settings exist, what they do, and their current values in THIS session.

Use it to answer configuration questions accurately ("are you using MuseMem?", "is idle compaction on for me?", "what model/provider is configured?") instead of guessing, and to diagnose behaviour ("why did that notType happen?") from the effective value rather than the file on disk.

Actions:
- `list` (default): every setting with its label, description, current value, and whether it was explicitly configured or is still at its default.
- `search`: same rows filtered by text over key/label/description — start here when you only know roughly what the setting is called.
- `get`: one setting by exact key (keys are the `list` output's first field).

Values are the EFFECTIVE values for this session: lane overrides (for example a bot conversation always runs MuseMem with idle compaction on, whatever the global setting says) are already applied. Credential values are always redacted — the tool reports that a setting holds a credential, never its content. This tool is read-only: changing a setting is the person's action in the settings panel; tell them exactly which setting to change.
