# `apps/desktop` Local Guide

Scope: Electron shell, desktop GUI pages, and desktop plugins. Read root `AGENTS.md` and `.agents/rules/gui-ux.md` before changing UI or settings forms.

## Principles & boundaries
- **Thick backend, light frontend**: Keep full capability in the daemon and model-facing tools, while exposing only the 1–2 primary decisions in the default / simplified UI. Place advanced or rarely changed options behind `<Disclosure>` (default-collapsed when unset), `<Reveal>`, or full layout mode.
- **Shared primitives over custom controls**: Prefer shared UI primitives (`Segmented`, `GuiSelect`, `Checkbox`, `Disclosure`, `DialogFrame`) over raw `<select>` or ad-hoc toggles.
- **Tokenized styling**: Never hardcode literal `px` border-radius values; use `var(--radius-*)` tokens.
- **Bilingual i18n parity**: Every new user-visible string must ship with matching `en-US` and `zh-CN` entries and pass the locale parity test.
- **Preserve daemon-owned fields**: Round-trip unknown or advanced task fields cleanly on save/edit without silently stripping them or breaking existing status states.

## Verification
- Run targeted `bun test` suites under `apps/desktop/test/` and `packages/client/locale/src/client/i18n.test.ts`.
- Run `bun check` from the repo root (never `tsc` or `npx tsc`).
