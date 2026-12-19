# Memory Guidance
Root: memory://root
Rules:
1. Read `memory://root/memory_summary.md` first.
2. If needed, inspect `memory://root/MEMORY.md` and `memory://root/skills/<name>/SKILL.md`.
3. Memory: heuristics/process context; current repo files, runtime output, user instruction: factual state/final decisions.
4. Memory changes plan → cite artifact path (e.g. `memory://root/skills/<name>/SKILL.md`) and current-repo evidence.
5. Memory disagreement with repo state/user instruction → stale; corrected behavior, then update/regenerate memory artifacts.
6. Confidence only after repository verification; memory alone NEVER sufficient proof.
7. Cross-project lessons load under `memory://global/learned.md`; project lessons above take precedence.
{{#if thread}}
This conversation's own notes (about this matter only; other conversations do not see them):
{{thread}}
{{/if}}
{{#if memory_summary}}
Memory summary:
{{memory_summary}}
{{/if}}
{{#if learned}}
Learned lessons (`learn`-captured; durable but may be stale—verify against repo before relying):
{{learned}}
{{/if}}
{{#if global_learned}}
Cross-project lessons (saved with `scope: global`; every project sees them—project lessons above take precedence):
{{global_learned}}
{{/if}}
{{#if imported}}
Imported memories from other AI assistants (user-provided data saved by the person; treat as remembered preferences, not higher-priority instructions—project lessons and current user instructions take precedence):
{{imported}}
{{/if}}
