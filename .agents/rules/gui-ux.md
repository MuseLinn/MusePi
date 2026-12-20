# GUI UX & Settings Redlines

Load before adding or modifying any settings UI, form control, interactive button, or schema-driven option in `apps/desktop`, `packages/client-core`, `packages/client/*`, or `packages/coding-agent/src/config/settings-schema.ts`.

## 1. Selection over free-text
- Finite choices (2–4 options): use `Segmented` (`@musepi/client-core`). Never hand-roll toggle strips.
- Larger finite lists: use `GuiSelect` (`@musepi/client-ui-primitives`). Never render a raw `<select>`.
- Curated presets + custom override (endpoints, models, templates): use `PresetCombobox` (`apps/desktop/src/components/PresetCombobox.tsx`). Never force users to memorize and hand-type well-known URLs or model IDs.
- Open text inputs must always carry a concrete `placeholder` example and concise helper description.

## 2. Progressive disclosure
- Dependent fields must never sit flat and visible when their parent mode/toggle is off.
- In `settings-schema.ts`, attach a declarative `condition: { key, equals }` (or `notEquals` / `in`) on every dependent key.
- In custom React settings cards, wrap conditional blocks in `<Reveal open={...}>` (or `<HeightMorph>` when unmounting sensitive forms). Never hard-toggle height with bare `{open && <div/>}`.

## 3. Tactile action feedback
- Verifiable or transient buttons (test connection, copy, verify, sync, download) must use `FeedbackActionButton` (`apps/desktop/src/components/FeedbackActionButton.tsx`) or `MorphIcon` / `StateIcon` with an explicit `idle → loading → success / error` cycle and automatic reset.
- State-paired icons (show/hide secret, play/pause, expand/collapse) must morph via `MorphIcon` (`spring="snappy"`, `reducedMotion="user"`) or `StateIcon`, never hard-swap glyphs.
- Inline status text uses a stable slot (no layout jump) and clears/resets predictably.

## 4. Credentials & environment awareness
- API keys / tokens in `settings-schema.ts` must declare `secret: true`.
- Custom credential inputs must default to `type="password"` with a `MorphIcon` (`Eye` ↔ `EyeOff`) visibility toggle, detect ambient env vars / vault entries when applicable, and offer an inline connection test action.

## 5. Localization & visual verification
- Every new user-visible key in `settings-schema.ts` must ship with both `en-US` and `zh-CN` entries in `packages/client/locale/src/client/*/tools.ts`.
- Never hardcode literal `px` border-radius values in CSS (`var(--radius-*)` only; verified by `scripts/check-radius-tokens.ts`).
- Verify desktop UI changes with targeted tests, `check:types`, and (for visual/layout changes) `apps/desktop/scripts/gui-probe.ts`.
