Managed skill: `SKILL.md` in isolated `~/.musepi/agent/managed-skills`; surfaced as a normal skill in future sessions.
Use: repeatable procedures worth codifying — setup sequence, debugging recipe, project-specific workflow.
User-authored skills separate; tool NEVER edits them.

- `action: "list"` — names what exists (`name` ignored). In a bot's own conversation it also returns your pending proposals (still awaiting the person's approval) and your approved skills, so check it before proposing a name you may already own.
- `action: "create"` — fails if skill exists.
- `action: "update"` — overwrites body; fails if skill absent.
- `action: "delete"` — fails if skill absent.

In a bot's own conversation, writes do not land directly in the shared managed dir: they queue as pending learnings for the person's approval on the island (create/update), and delete is refused — shared managed skills are removed by the person, not by a bot. A queued skill is not active; never claim it exists until the person approves it.

`name`: kebab-case (lowercase letters, digits, hyphens).
`description`: specific; drives discovery.
No frontmatter in `body`; generated from `name` and `description`.
