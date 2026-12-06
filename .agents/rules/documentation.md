# Documentation Maintenance

Load when editing documentation, agent instructions, skills, READMEs, or user-visible contracts.

## Information ownership

Keep each rule in one authoritative place. Other documents link to it and describe only local consequences. Code, configuration, package scripts, directory layout, and `--help` are already sources of truth; docs should capture non-obvious contracts, reasons, and workflows rather than cache easily queried facts.

Use progressive disclosure:

- Root `AGENTS.md`: only always-loaded execution boundaries, project routing, and cross-cutting constraints.
- `.agents/rules/`: detailed English-only engineering rules loaded by task domain.
- `.agents/skills/*/SKILL.md`: reusable procedures with trigger-focused frontmatter; large task-specific references live beside the skill.
- `docs/`: current product/implementation documentation. Planning and audit records belong in `docs/review/`; Superpowers design and execution records live under `docs/superpowers/` only while their change is open and are deleted when it lands. Closed plans are deleted, with git history as the record, and never kept as a second tree of living docs.
- Package-local README/`DOCUMENTATION.md`: module ownership and invariants that do not belong in the root guide.

Do not create summary/handoff documents as repository deliverables unless requested. Scratch plans and reports stay in ignored work areas.

### One home per fact

| Tier | Its job | Does not belong there |
| --- | --- | --- |
| Root `AGENTS.md` | Standing orders and routing: one to three lines per row, each naming its home | Stories, worked examples, situational procedures, anything restated from a linked home |
| `.agents/rules/` | Engineering rules loaded by task domain | Product contracts, decision rationale |
| `.agents/skills/*/SKILL.md` | Reusable procedures with a trigger in the frontmatter | Product or runtime contracts |
| `docs/gui/design.md` | The shell's visual, layout, motion and interaction standard | A single component family's own contracts (→ its sibling below), implementation mechanics |
| `docs/gui/<subject>.md` | One sibling per subsystem whose contracts are read on their own: `dialogs`, `widgets`, `sliders`, `companion`, `settings`, `model-menu`, `composer`, `right-panel`, `notifications`, `components`, `context-and-session` | Behavior of the surrounding shell (→ `design.md`), daemon RPC and IPC shapes (→ `implementation.md`) |
| `docs/gui/implementation.md` | The factual record of what `apps/desktop` and `packages/client-core` actually do: RPC shapes, algorithm semantics, pitfalls, verification | Design intent (→ `design.md`), rationale (→ `docs/adr/`) |
| `docs/adr/` | The why, what was given up, and the rejected alternatives | Spec language for shipped behavior |
| `docs/review/`, `docs/superpowers/` | Open work and verification records; deleted when closed | Anything a reader must still consult afterwards |
| Generated reference | Regenerated from source and freshness-gated | Hand edits |
| `docs/index.md` | Routing only | Any explanation of its own |

**Split by owner, not by length.** A subsystem whose contracts a reader consults on their own gets its own living doc under `docs/gui/`, and the design spec links to it. When a section of `design.md` grows its own vocabulary, windows or process, extract it the same way rather than appending another numbered section to the design spec. A design spec that owns everything answers nothing well: a reader editing the pet has to scan modal motion, and a reader editing a dialog has to scan the pet. Name the file for its subject — `dialogs.md`, not `gui-dialog-spec.md` — because the directory already says `gui/` and a filename that repeats its directory is a prefix, not a name.

**Place, then write.** Locate the document in this table before drafting; a paragraph belongs where its tier says, and anywhere else it is either restated (delete it and link) or misplaced (move it).

## Living-document metadata

`docs/documentation.md` and its Chinese pair own the metadata schema, status meanings, splitting criteria, and change checklist. New docs and adopted living docs require `title`, `status`, `summary`, and `scope`; do not add manually maintained dates.

Run `bun run check:docs`. Moving a document out of legacy debt requires valid frontmatter, not a weaker checker. The opening body gives a reader map and omits historical narration.

## Living docs and the diary ratchet

A current-state doc states behavior in the present tense; a dated decision belongs in one `docs/adr/` file; a user-visible change belongs in the changelog. `scripts/check-doc-hygiene.ts` (dated-marker counts) and `scripts/check-doc-budgets.ts` (hot-doc word ceilings) only fall — touching a topic migrates history to an ADR and lowers the baseline, rather than appending a dated entry.

Second consumer of a hand-written surface → converge; third → extract one primitive before a fourth copy. Extraction ships one owner, tokens for every value, a documented API, a contract test, and deletion of the call-site copies. Call-site tests that re-prove the primitive are deleted; a real-browser check proves only the cascade and pixels it measures.

## Bilingual pairs

A paired document consists of `X.md`, `X.zh-CN.md`, and `X.i18n.yaml`. Both languages have equal authority and mirrored structure. Paired documents live under `docs/` and in package READMEs. `.agents/rules/` are English-only; `.agents/skills/*/SKILL.md` are Chinese procedures with English frontmatter. Both trees stay outside `scripts/verify-translation-pairing.ts`.

- Update both languages in the same change whenever the final state retains a pair.
- Keep language switchers immediately after the H1.
- Use `bun run verify-translation-pairing <stem...>` for strict named-pair checks.
- After confirming semantic parity, record only the edited pairs with `bun run verify-translation-pairing --write <stem...>`.
- Corpus-wide report mode is informational; never mix unrelated historical hash refreshes into a task.
- Temporary or closed documents are deleted rather than translated or retained as living docs.

Every package under `packages/` has `README.md` and `README.zh-CN.md`. Existing exceptions live only in `scripts/verify-package-readmes.ts`; translating one removes its exception.

## Writing contract

Preserve every operative proposition when pruning: actor, action, condition, timing, modality, exceptions, ownership, side effects, failure modes, and consequences. Shorter is not better if a contract disappears.

Current-state docs describe how the system works, not how a change happened. Remove dead design-session references, review dialogue, phase labels, speculative generalities, and control-flow narration. Changelogs and ADRs are the appropriate homes for history and rationale.

GUI behavior updates both `docs/gui/design*` and `docs/gui/implementation*` as applicable. Extension API changes update `docs/extensions-dev*`. Model-visible prompt and UI text changes need behavior or snapshot evidence.

## Settings and plugin UI

`docs/plugin-settings.md` owns the value/UI ownership model: core schema keeps type/default/credential, a plugin owns its row through `registerUi`, and removing the plugin must not change behavior. Load it before adding, moving, or exposing a setting; code and the schema remain authoritative when the guide and implementation disagree.
