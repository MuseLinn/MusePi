Capture reusable lessons in long-term memory; optionally mint/enhance a managed skill in the same call.

Use after solving insight likely to pay off again: a non-obvious fix, discovered project convention, or workflow that worked.

`skill` optional; provide only for a repeatable procedure worth codifying as `SKILL.md`, not a fact. Managed skills: isolated `~/.musepi/agent/managed-skills`; surfaced as normal skills next session; NEVER touch user-authored skills. Frontmatter: generated from `name` and `description`.
Capture sparingly, specifically: one strong reusable lesson > several vague ones.

`scope` optional. Omit it (or pass `project`) for anything tied to this workspace: paths, build quirks, local conventions. Optional `topic` files the lesson by subject (e.g. a project name) inside the memory root: topic lessons stay searchable by recall but do NOT load into every prompt — use it for bulky detail you may need again but do not want resident. Pass `global` only for knowledge that holds in every project (tooling behaviour, personal workflow preferences, cross-repo constraints); the tool returns an error naming the setting if the active backend has no cross-project destination. In a bot-owned conversation, pass `bot` for facts about the person, their preferences, and ongoing work that should follow this bot into every folder and conversation; the tool errors when the conversation has no bot identity.
