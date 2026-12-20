---
layout: default
title: Companion contracts
status: living
summary: The desktop companion's identity, sizing, rendering, interaction axes, windows, bubbles, and quick bar.
scope:
  - packages/client/ui-composer/src/composer/CompanionArt.tsx
  - apps/desktop/src/pet-main.tsx
  - apps/desktop/src/bubbles-main.tsx
  - packages/client-core/src/lib/companion.ts
  - packages/client-core/src/lib/companion-face.ts
  - packages/client-core/src/lib/companion-decor.ts
  - packages/client-core/src/lib/companion-motion.ts
  - packages/client-core/src/lib/companion-palette.ts
  - apps/desktop/src/styles/pet-window.css
  - apps/desktop/electron/pet-package.cjs
---

# Companion contracts

English | [中文](companion.zh-CN.md)

> This file owns the desktop companion: what is drawn, how it is sized, what may decorate it, how it reacts, and the two windows it lives in. It states current behavior in the present tense. Decisions and their rejected alternatives live in `docs/adr/`; user-visible changes live in `CHANGELOG.musepi.md`.
>
> It does not own the composer chrome or voice input the docked orb sits on (`docs/gui/design.md`), the component and token catalog (`docs/gui/components.md`), the Electron process pitfalls that reproduce these contracts (`docs/gui/implementation.md` §5), or the in-app notification stack for surfaces other than the pet (`docs/gui/notifications.md`).

## 1. Identity and default

**Default companion: the builtin spherical brand pet.** `DEFAULT_COMPANION_ART_ID = BUILTIN_VECTOR_ART_ID` (`musepi-note-bot`) is the hand-drawn sphere in the builtin branch of `CompanionArt.tsx` — `.gui-pet-svg__shell` plus the `lib/companion-face.ts` layers (eye tracking, blink, the 31-state moods), the `lib/companion-decor.ts` accessory, and the `companion-gesture` press/drag rig. The `happy` rings of that face are also the expression of the app and site logo mark. Settings and first-run list it first, followed by every Petdex spritesheet preset; an explicitly stored pick always wins, and an unknown id falls back to the sphere.

`ThinkingOrb` is **not** a companion. It stays the agent avatar and the top-bar activity indicator.

## 2. Three drawing modes

The companion keeps a single active selection id, and `CompanionArtFormat = "vector" | "pixel" | "sprite"` is derived from it — `artFormatForPackage` maps `pixel:` ids to pixel (compiled via RLE SVG into `format:"svgset"` with `smooth: false`, and animated on the integer pixel grid by `AnimatedPixelPet`), `format:"svg"` to vector, and sheet/atlas to sprite, while the builtin sphere is vector. Settings and first-run choose the mode first and the grid shows only that mode's pets; pixel mode defaults to the MusePi brand mascot `pixel:musepi` (缪灵, warm-gold minimal flat brand spirit mirroring the app logo with floating amber `♪` notes) alongside five companions including `pixel:deepy` (cobalt-blue + white-belly pixel whale inspired by `wp3171216237/dsh-TUI`, MIT License) and user-created/edited pets stored under `musepi-gui-pixel-pets` (via the pixel editor, local reference-image quantization via `quantizeRgbaGridToPixelPet`, or session JSON prompt/paste via `buildPixelPetDesignPrompt` / `parsePixelPetFromText`, which embeds the minimal 2-tone `1×2`-eye house style and optional reference-image abstraction instructions). Settings → Companion mounts a live animated Studio preview with `idle` / `working` / `happy` / `sleep` selectors and keeps the `1%` size slider step. Spritesheet import appears only under sprite, and vector lists the builtin sphere and SVG imports. Switching modes restores that mode's last pick (`musepi-gui-pet-vector-id` / `musepi-gui-pet-pixel-id` / `musepi-gui-pet-sprite-id`), and `musepi-gui-pet-id` stays the single active selection. Non-persistent gesture-axis micro-reactions (`punct` / `send` / `complete` / `copy`, toggled by `musepi-gui-pet-micro-reactions`) animate via `data-micro-reaction` without writing mood state or adding any floor shadow/glow; `musepi-gui-pet-subagent-minis` controls the opt-in animated `SubagentMiniPets` component.

## 3. Presets

Ten built-in Petdex presets live in `BUILTIN_SPRITE_PRESETS` (`src/lib/companion.ts`) with sprites in `public/pets/`: a 768×936 sheet is an 8×9 grid of 96×104 frames, sourced from BitFun MIT. The settings grid groups **Imported → Presets**; a card is a rest-frame thumbnail (`zoom: 0.66`, which does not clip transform animations) plus its name and a description truncated to two lines. The selected card gets an accent border and a 14px check — `gui-pet-card__check` needs an explicit width and height, because the `Icon` component has no default size and omitting them renders 219px.

**Selection row.** `.gui-pet-trigger` shows the current companion thumbnail, name and a chevron that flips when expanded; preview thumbnails use `zoom: 0.55`. Delete buttons appear only on imported cards, revealed on hover, and `stopPropagation` keeps the click from selecting.

## 4. Render shape

`.gui-petdex-sprite` must be `image-rendering: pixelated`. The frame loop and one transform animation per mood run together on the same element (different properties do not conflict): `SPRITE_MOOD_ANIM` gives rest 2.4s + breathe, working 1.16s + work bob, hover 1.44s + lift and dragging 0.96s + wiggle. Mood rows map rest=0/hover=1/dragging=2/error=5/waiting=6/working=7/analyzing=8.

The builtin orb does **not** use Petdex's hover or dragging rows, and it does not mirror directionally: pointer velocity drives a separate continuous gesture rig for tilt, stretch, lift and damped landing. That rig composes with the session's authored motion, the interaction expression and gaze.

## 5. Explicit-state atlases

An imported `format:"atlas"` package declares its frame geometry and named rows instead of being forced into the legacy 8×9 grid. The standard rows are `idle`, `running_left`, `running_right`, `working`, `waiting`, `failed`, `idle_random_1` and `idle_random_2`; additional named rows are one-shot actions played by a desktop double-click without replacing a standard state. Dragging selects the authored direction rather than mirroring it again, idle actions return to the live session row on completion, and pointer, sleep and session states keep priority. A package may also supply a muted bubble palette; it is used only with three six-digit hex colours and at least 4.5:1 foreground/background contrast, while error and question semantics and the default glass geometry stay application-owned.

**User SVG import is a one-frame petdex package** (`format:"svg"`): a ≤512KB pick runs the shared allowlist sanitizer (`@musepi/pi-utils/svg-sanitize`: strict XML; rejects scripts/foreignObject/event handlers/external href/url()/style/DOCTYPE, dimensions 1–2048, element/path budgets) before storing `rows:[1]`, `contentH = height` (sized from attributes or viewBox). Rejections show a localized error without touching the current companion; `saveSpritePackages` propagates quota errors so failures never switch selection. The existing `SpriteSheetArt` path renders `backgroundPosition: 0 0`; the state axis stays shape-agnostic, so imported SVG pets inherit the 31-state motion/effects.

### 5.1 SVG sets and agent designs (W556)

`format:"svgset"` carries sanitized `svgStates` data URLs (`idle` required; optional `working/waiting/failed/running_left/running_right/idle_random_1/idle_random_2`, max 8). `resolveSvgSetState` uses atlas fallback with the 31-state axis over mood; `CompanionCapsule`/`PetCapsule` forward `state` so desktop companion, capsule and composer share the face. It is vector art; `spritesheet` holds idle.

Agent designs are untrusted: the bundled `companion-design` skill (`pack-companion-design.mjs`) writes editable SVG states and validated `pet.json` only under `<agentDir>/companion-designs/<slug>/`, never localStorage or the active companion. Daemon `CompanionDesignService` (`companion.designList`/`designRead`) rejects bad slugs/Windows reserved names, symlinks/path escapes and oversized files (32KB/256KB/1MB), re-sanitizes SVG and reports invalid entries. Settings → Companion → Agent designs supports per-state try-on, copyable prompt, one confirm before replacing, visible errors and one undo; applying stamps `provenance.source:"agent"` and keeps the previous snapshot.
**Authored values are absorbed, never resembled.** The motion table, dash flight formula and settle timing carry the source site's literal values, verified against the de-bundled engine with comments intact, and the values are pinned by test. A semantically similar sway reads as a different motion in side-by-side comparison; identical numbers are what make the companion the same species of motion.

## 6. Size

**One box, two ways to size it, and the host always supplies the number that matters** (`gui-pet.css`):

- `width` leads → `.gui-composer-pet` (container clamp), and height follows from `aspect-ratio` (`--gui-pet-ratio`, the SVG's own `VIEW_W / VIEW_H`).
- `--gui-pet-height` lets height lead instead → `.gui-pet--h` hosts, i.e. `.gui-avatar-pet` (`--gui-pet-size` from the call site: 20 in toolbar and header, 64 in chat) and `.pet-window__pet` (`scale` from the size preference).
- `--gui-pet-fallback` (the old `size` prop, passed through as a custom property) is the last resort for a host that supplies neither, so the mascot can never collapse to zero.

**A call site must never write a real `width` on `.gui-pet`**, because an inline style outranks every stylesheet rule and silently disables the container clamp. When a stylesheet rule appears to do nothing, check for an inline declaration before re-tuning the rule.

`CompanionAvatar` (the chat avatar) keeps its height-leads box for a second reason: the transcript grid reserves a **40px gutter** for the assistant avatar, so a stray inline 64px overflows the column the layout set aside. A fixed-size slot is sized by its slot.

**Size normalization** (`SPRITE_CONTENT_TARGET_H = 100`, `k = 100/contentH`): every Petdex companion renders normalized to rest-row content height, because imported packs vary in frame size (Doraemon 192×208 against the built-in 96×104) and without normalization everything doubles and shadows overflow the canvas. `contentH` comes from the measured-hardcoded `BUILTIN_SPRITE_PRESETS.contentH` for built-ins, from `measureSpriteSheet()` / `measureSpriteAtlas()` at import for imported packs, and from `migratePetdexContent()` for legacy packs (backfilled at `useCompanionArt` mount).

**The size slider** (Settings → Companion, `COMPANION_SCALE_KEY` = `musepi-gui-pet-scale`, 60–150%, default 100) multiplies on top of normalization and steps by **1%**, matching the integer percent `petScale()`/`setPetScale()` store and clamp — a 5% step drifts the labels off the stored value. The desktop pet window receives the scale through the main-window bridge `pet-activity {scale}`, because cross-window localStorage is unreliable; the in-composer pet reads the preference directly.

**The docked orb keeps a legible responsive box**: `--gui-composer-pet-size` defaults to `clamp(48px, 5.2cqw + 30px, 64px)`, and at ≤380px the frame holds 46px — the full-face threshold — rather than entering the `--micro` variant. The vector orb fills 100% of that box instead of retaining its fallback size, so the artwork and the clickable wrapper scale together. Hosts override `--gui-composer-pet-size` rather than assigning pixel geometry from JS.

**`CompanionArtBox` is the shared wrapper**: `.gui-pet-svg` has no size rule of its own, so any call site rendering the sprite without the `.gui-pet` wrapper collapses to zero. The wrapper publishes `--gui-pet-ratio` from the exported `COMPANION_ART_BOX_RATIO`, which makes the stylesheet literal hydration-only fallback.

## 7. Decoration and accessories

**Nothing decorative is on by default.** A ground plane, a cast floor shadow, a hover glow and a crown beacon are all absent, and their CSS is gone with them: the floor layers describe a body levitating over a ground plane, but the pet is docked on an input's edge where there is no floor, so they spill into the gap as a gold smear, and a beacon lands under one pixel at any composer size as an orphaned speck. Do not reintroduce them as "off by default" switches — they are wrong in the docked context, not merely optional.

Gloss is the one decoration that is correct in every context — it makes a flat dark circle read as a lit ball — so it is an **opt-out switch**; off, `.gui-pet-svg--flat` hides the shading (`__gloss`, `__gloss-dot`, `__sweep`) only, while the shell gradient, orbit ring, rim light and white face all stay.

**Accessories are a pick-one union, not flags** (`CompanionAccessory = "none" | "note" | "headphones"`): wears are mutually exclusive, so the segmented control (`.gui-pet-accessory-picker`) cannot drift into a combinatorial wardrobe — one state carries one complete animation set rather than swapping textures. They are drawn as **static art inside the rig group** (`Silhouette`, after the face), so they scale with the ball and ride the body motion for free, and both are authored against the rig padding (band apex y≈−4 against `TOP 24`; note stem r≈112 against shell R≈114) so nothing clips. A floating charm above the crown would recreate the deleted beacon's orphaned speck, which is why the note is a **decal on the shell**. Storage stays the same key-by-key record, and `asAccessory` degrades out-of-union values to `none`.

**The rig is tightened to `TOP 24 / SIDE 20 / BOTTOM 22`** (~1.04× the ball, down from `HEADROOM 40 / SIDE 26 / FLOOR 30` at ~1.28×). The ball gets bigger inside the same box and stops hovering off its own edge, and no `margin-bottom` compensation is needed for a reserved-but-hidden antenna slot.

**The settings chrome that hosts these controls** — the companion card grid, the appearance page's avatar cards and the accessory picker's segmented control — carries its geometry and states in `gui-settings.css`, and reuses `.gui-pet-card`'s card language so the two avatar surfaces read as one system.

**Headphones are AirPods Max, and members of the body**: white anodized plates with rose-gold rails, arms and Digital Crown as a FIXED identity — an accent-derived wear dissolves into the gold shell, and the charcoal interim reads as bald. Body-attached things live in the body group, so the full headset rides `bodyRef`: dash flights carry the headphones and the dots dissolve them together with the ball. There is no mic arm, because AirPods Max has none, and the Crown is the signature.

**The headset scales as one object about the sphere centre** (`HEADPHONE_SCALE` 1.08). Cups, canopy and rails are authored as one rigid set, so enlargement is a single scale in the engine's per-frame accessory transform rather than a re-authoring; 1.08 is the largest factor whose extremes stay inside the rig padding. The size rides the same attribute as the gaze lean, because the engine owns that attribute.

**Storage and live update.** Decoration is a **flag record** (`musepi-gui-pet-decor`) resolved **key by key**, so a malformed value or a newer build's key degrades alone instead of blanking the mascot (`test/companion-decor.test.ts`, 12). `COMPANION_DECOR_FLAGS` is the table the settings UI is generated from, so adding an accessory is one flag plus two i18n keys, never a new hand-written row. Writes broadcast `musepi-pet-changed`, which `useCompanionArt` and `useCompanionDecor` already re-resolve on, so a toggle lands live in the composer, the chat avatar and the floating pet at once.

**Scope:** decoration exists only on the **builtin vector** companion. An imported Petdex spritesheet is a baked bitmap, so the section says so and disables its switches rather than silently doing nothing.

**Effects layers sandwich the rig as siblings**: behind-layer trails occlude correctly under the ball, front-layer sparks ride above it, and neither inherits the body's motion transform, because a trail samples the flight path rather than riding inside it.

## 8. Where customization lives

The appearance-detail group (gloss toggle and accessory picker) sits in the appearance page's agent avatar style section, directly under the avatar cards, because the pet card there is a live `BuiltinCompanionArt` and the toggle reads back in the grid above it. The section mounts only while the pet preset owns the avatar — the layers exist nowhere else — and it is self-contained (own state, re-resolves on `musepi-pet-changed`), so it works wherever it mounts. The companion page keeps pick, size and import.

The avatar picker's own card language (`.gui-avatar-grid` / `.gui-avatar-card`) stays in `docs/gui/design.md` §4, since it also serves the non-companion presets.

## 9. First-run personalization

Onboarding lists the vector companion first, then built-in Petdex presets, then imported packages, and each option renders its real `CompanionArt`; gloss and accessory controls apply only to the vector companion. The right-hand preview follows the selected companion and decoration. Input mode shows the docked composer companion; desktop mode shows the independent companion with a glass bubble.

## 10. The docked composer pet

The orb perched on the composer is `.gui-composer-pet`, sized by the container clamp above. It is interactive: the slot was historically a `pointer-events: none` ornament, and the current contract gives it a hit area, hover and press reactions, and the poke axis in §12.

**Placement (W551).** `musepi-gui-pet-mode` stores `input`, `desktop`, or `both` (composer and floating companion together; old values keep meaning, unknown falls back to `input`). Composer visibility follows `companionPlacementShowsComposer` (`input` | `both`); desktop window, activity/dismissal, drag/dock, capsule style and preview follow `companionPlacementShowsDesktop` (`desktop` | `both`). Without the Electron pet bridge, `both` degrades to `input` (`resolveCompanionPlacement`); `desktop` stays legacy. Settings offers all three; its style row is `Companion format` (`Vector companion` / `Spritesheet`).

## 11. The desktop pet window

**Window ownership**: `pet.html` is a fixed 320×290 transparent window (`PET_WINDOW_SIZE`) containing the sprite and the single bubble mode/count control. The companion is anchored `bottom: 52px`, with room for its drop shadows. Conversation cards live in a separate, content-sized `bubbles.html` window whose bottom sits 8px above the sprite, clamped to the current work area and moved with the pet; an empty stack hides that window. There is no single-click interaction panel, and neither window resizes the other.

**Drag and persistence**: `pet-drag-client` anchors the cursor and window once per drag and derives every later position from that one anchor. A persisted `{x,y,w,h,dock}` is validated against the display work areas before restoration; when the saved position does not fully fit any work area, it is rejected in favour of the default spot rather than restored off-screen.

**Capsule desktop styles (W480/W568)**: `musepi-gui-pet-capsule-style` (`classic` | `pure` | `muse`, default `classic`) picks the desktop shape; the composer-docked pet ignores it. `pure` and `muse` draw a pill in the same stage: pure shows only the circular companion face, while muse adds the associated bot's name (pushed selected bot → card/bubble bot → preset name → localized “Companion”). Hover, proximity, composer focus, window focus or drag expands the pill with the circular hide button (its X sends `hide-pet`, persisting the switch off), unread badge and quick bar; losing all returns the resting pill. Capsule windows stay single-window: the quick bar owns focus, IME, popovers and hover bridging. The transparent window shrink-wraps content (pill, fixed 200px quick-bar slot, badge, open composer menu) with 36/32/44px shadow-safe padding; the main process resizes from the bottom-center anchor and clamps into the work area, and `classic` restores 320×290. At rest the transparent, pointer-inert slot is outside the hitbox; hover/composer/attachments animate only opacity/transform inside it, keeping the pill anchor and window height fixed (the composer is a pill for one short line and becomes a rounded-rectangle composer once its text wraps or attachments join (attachment chips flow in the body above the text, add bottom-left, send bottom-right; the textarea autosizes to five lines, Enter sends, Shift+Enter newlines, IME composition guarded, internal scroll past five lines); open menus grow upward). The classic floating pet shares the same composer layout (it has no capsule slot): its card opens above the fixed quick-bar anchor with the sprite and badge tucked away while the card is shown. Sizes quantize subpixel DPI noise; target-width composer sizing and untransformed menu boxes prevent 1px height loops and per-spring-frame resizes. Only pill-width morph and badge follow W550. Expansion morphs: pill width follows `useMorphWidth`, the avatar lifts slightly, and classic ↔ capsule (or pure ↔ muse) is a shared-element View Transition; capsule entrance/exit blooms from rest. Reduced motion (`gui-motion-off` / `prefers-reduced-motion`) lands on the final state immediately. Bot avatars use per-instance SVG gradient ids; photo faces fall back to a letter disc when unavailable, and settings pass each bot's face, tint, ink, material and photo. Rest hitbox is the pill rect only; the rest stays click-through. Settings and its nav item are named 「迷你界面和伙伴」 / “Mini interface & companions”.

## 12. Interaction and state axes

The companion has **two separate axes**, and they never merge.

**`CompanionMood` is the session axis** — a contract written by the store, covering rest, working, analysing, waiting, error and the rest of the 31-face set. `thinkingOrbStateFromSession` (`lib/companion.ts`) is the **single source** for deriving it, because when the header and the chat view each derived the orb from their own ternary they disagreed and ignored pending approvals. Pending tool approvals pin a seventh orb state, `waiting` (the pinned wave animation, read as "paused for you"), mirrored by the desktop pet's waiting face; the pet orb avatar preset (`avatar-presets.tsx` `CompanionAvatar`) opts out of the idle effect carousel and binds its face through `THINKING_ORB_TO_SPRITE_MOOD` (composing→working, searching/solving/shaping→analysing, listening→rest).

**`CompanionInteraction` is the gesture axis** — `startled` / `delighted` / `curious` / `dozing` / `peek`, deliberately not folded into `CompanionMood`. A mood is persisted session state; a poke must never be persisted, must resolve on its own clock, and must fall back to the live agent mood. Reactions therefore layer **on top of** the mood: the engine keys off the resolved direction and the SVG carries both classes, so the mood's pure-CSS materials (error's red eye, hover's brightened glow) survive a reaction. `COMPANION_INTERACTION_MOTION` is where the only loud body motion in the system lives (`enter` overshoot on poke reactions), because those fire on a user gesture and resolve in about a second.

- **Composer pet:** a single poke startles, and a quick follow-up within `POKE_COMBO_MS` (900) delights — `ComposerPetState.pokes` carries the combo count. Hover stays a mood, because it is ambient rather than a reaction.
- **Desktop pet:** `POKE_HOLD_MS` 1400 for the poke reactions, plus two idle beats — `dozing` at 40s before the 60s sleep latch, so falling asleep is a wind-down rather than a cut, and a `peek`/`curious` "caught looking" beat every 12–26s. Reactions yield to live gestures and to sleep.

**Gestures and sleep**: a single click plays a greeting and raises the main window; a double-click plays a random interaction without repeating the previous pick. Session cards carry reply, stop, acknowledge and open actions; approval cards carry approve and deny and retain the global `Ctrl/Cmd+Shift+Y/N` hotkeys while pending. After 60s without a gesture or task activity the sprite dims and floats "z z z" (`.pet-window__pet--sleeping`), and any gesture or mood change wakes it.

## 13. Palette and the white face

The orb's shell, ring, eye, rim and glow are derived from the **live** `--accent`: chroma.js parses the accent token, the derivation is pure oklch channel arithmetic, and values ship as `oklch()` strings so Chromium gamut-maps out-of-gamut tints while preserving hue. `companion-palette.ts` writes eight variables (`--gui-pet-shell-a/b/c`, `--gui-pet-gold-a/b/c`, `--gui-pet-rim`, `--gui-pet-glow`) at startup, on `data-theme`/`data-accent` flips, and on the pet window's `petActivity {theme, accent}` push. Under the default brand accent the result lands within a hair of the previous hardcoded golds, and mono's near-neutral accent still tints through a chroma floor. A fixed pairing would break every other accent — a gold ring and gold eyes on a cold blue ball read as three unrelated colours.

**The face is white in every theme.** Themed eyes went blue on a blue-ish ball and stopped separating from the shell; white enforces the one legibility rule the mascot needs — the brightest thing on the orb is always the face — and the ring carries the accent instead. Two variables (`--gui-pet-face`, `--gui-pet-face-glow`) and a neutral halo that never tints the white. The error face keeps `--color-danger`, the one red on the mascot.

**A push pipeline needs a correct default at the receiver.** The pet window never loads `tokens.css`, so `--accent` does not exist at its root; `pet-window.css :root` therefore carries the brand-gold `--accent` literal, and the main window's themed push overwrites it. `applyCompanionPalette` derives and writes the eight variables, and it runs once on mount as well as from the `MutationObserver` — an observer alone never fires on first load, so the pet window would otherwise sit accentless until the user changed theme. The shell gradient's own fallback is the dark accent-hued graphite the derivation actually produces, not a cold slate that paints a black ball before the palette applies.

**Gaze**: the builtin orb's eyes follow the cursor, which is what makes its mood design worth having. On the desktop pet the **main process** piggybacks cursor-versus-window-centre maths on its existing 120ms click-through poll (zero new timers) and pushes a normalized vector (`pet:gaze`, clamped ±1 over `PET_GAZE_RANGE_CSS` = 260css-px, 0.02 epsilon-throttled). The engine blends the live target with its authored idle drift through attention easing (220ms attack / 380ms release, 120ms glide), so the pet notices a person without snapping and keeps a residue of its idle personality; mirrored sprites (dock-left, walk-flip) negate x at write time so the pet always looks at the true cursor.

**Face travel is a blend, and the rest value is the compatibility one.** `faceTravelForAttention(attention, isSphere, radius)` interpolates both axes from the rest travel to the follow travel as attention rises: at attention 0 it stays on `GAZE_TRAVEL_ABSORB = {x: 42, y: 42}` face units — the r16–r21 compatibility travel that idle, happy and the other rest expressions were authored against, not an anatomy value — and at attention 1 it lands on `gazeAbsorbForShape()`, the anatomy micro-translation (`GAZE_PX_SHAPE` / `GAZE_PY_SHAPE` × radius, with the sphere using its own yaw/pitch shape constants). The comment in `companion-gaze-follow.ts` is the standing warning: **do not leave the follow X axis on 42.** The avatar preset's own `GAZE_RANGE_PX` is 150.

## 14. Bubbles

**Bot identity on pet cards (W445).** Session cards and bubbles that belong to a bot-lane session carry the bot's face and display name: the main window resolves `CompanionBotIdentity` (`agentRole.ownerId` → `bot.list` roster + fetched photo when needed) and pushes it inside the session card / bubble payload. The bubbles window draws a sender row in the card body (18px `AgentAvatar`; the name in the bot's configured tint) above the session title or event text; workbench and room cards keep their old shape with no sender row. Questions and subtasks that carry a session id therefore name their bot on the pet too.

**Stack and modes.** Transient notifications are capped at 5 (`MAX_VISIBLE_BUBBLES`), and non-question notifications auto-dismiss after 8s. Cards have a 20px radius, self-drawn glass faces, and a width-and-height stack morph. The three modes are `stacked` (the priority card plus an "N more" chip), `expanded` (the full list) and `hidden` (only the pet-side count control). Clicking a stacked card body expands it; clicking an expanded card body opens its session and keeps the list expanded, while a notification opens the main window. The separate ↗ action opens the session or the main window. Reply, open, approve, deny, stop, dismiss and clear actions do not activate the card body. The pet-side control is the only mode switch and steps `expanded → stacked → hidden → stacked`.

**Lifecycle.** A genuinely new done/error activity or actionable request moves to the front once; repeated snapshots retain the current priority and never reopen count mode. Dismissal is remembered per session activity revision or request id, so an unchanged activity stays dismissed while a later turn may appear again. The ✓ action on a finished session card marks that conversation read in the main window, synchronizing reminders, the sidebar and the pet badge. Dismissing one card with × or clearing the list affects only local bubbles: it does not mark conversations read and never approves or denies a request. **Every approval requires an explicit decision.**

**Material and motion.** Cards, decorative backs, the clear capsule, quick actions, the reply field and count surfaces reuse the shared `--glass-*` material. The collapsed stack renders inert near and far backs with the same layout size as the 320px priority card. The 344px outer stack leaves 12px of shadow clearance on each side, keeping the fixed-width window and its controls unclipped. Width and height morphs keep `--spring-liquid`, because an element that already exists is deforming; entrances and exits use the bezier ladder `--ease-appear-snappy` / `--ease-dismiss` with `--duration-calm` / `--duration-settle`, because content arriving has to land exactly on 0 and 1 and a spring's residual overshoot pushed a card past the height the window had already been sized to. Cards arriving together enter on a 32ms start with a 48ms step, capped at four. A card is never removed from state on the tick it is dismissed: `data-exiting` keeps it mounted for 220ms so the exit can play, and all six removal paths share that one helper. A single-line notice with neither a session nor a pending approval is `pet-bubble--caption` and fades on `--ease-caption` with no displacement. Short control reactions keep `--spring-snappy`. Reduced motion removes the delay entirely and skips every entrance and morph.

**Quick actions and kinds.** Hovering or keyboard-focusing a card reveals its actions in one horizontal row, and the row sizes to its actual button count, including the persistent actions on unread cards, without changing the bubble window's fixed width. `bubble.kind` (`completed` / `error` / `question` / `subtask`, `lib/companion.ts`) sets the `--pet-kind` colour for the uppercase kind tag (`.pet-bubble__kind`, i18n `pet bubble kind *`). Cards carry no left accent stripe and reserve no padding for one; `error` and `question` additionally tint their borders at a 55% mix, and an unknown kind yields no tag rather than a misleading one.

**Scope.** Pet bubbles, tray session entries and welcome reminders list **primary sessions only**; advisor and subagent sessions stay hidden. Skipping an auxiliary tree node does not hide its primary descendants, and approval collection still covers auxiliary sessions.

**Tray recent Bots.** The self-drawn tray menu's 最近的 Bot section (and the Linux native menu's) is a daemon projection shipped on `tray.state` (`projectTrayBots` in `daemon/tray-bots.ts`): waiting (a pending approval or question on any of the bot's sessions) outranks working, then unread, then idle, ties broken by most recent activity; hidden and archived bots are omitted (the main bot stays). A row opens the bot's current conversation — creating its lane session first when it has never spoken. The footer's 重新载入界面 reloads the main-window renderer page only: the daemon, live sessions and in-flight turns are untouched, the same recovery DS Bot's tray entry performs on its team view.

## 15. The quick bar

The main-process cursor poll decides whether the bar is shown, not CSS hover, because the window is click-through and receives no pointer events to hover on. Enter 40px / leave 56px are measured from the **sprite rect**, not the window, which is mostly transparent padding; the leave path adds no extra grace because the cursor has already left the control's neighbourhood.

**The row and its composer are ONE surface**, the way Codex does it: clicking 新聊天 widens the same pill into a text field by morphing `width`, `height` and `border-radius`, with the buttons and dividers fading out and the field fading in on the same curve, so the bar never reads as half-formed or as a second panel opening beside it. The morph is driven by a **JS spring** (`client-core/lib/spring-motion`), not a CSS transition: a bezier curve is only a function of time, so it cannot state both how far past the target the motion goes and how long until it feels settled — which are exactly a spring's two parameters, and the same pair then drives width, height, radius and opacity together without each needing its own hand-tuned curve. The spring is the closed-form solution of a damped harmonic oscillator (under-, critically- and over-damped), so its value is exact at any instant with no integration error and no fixed-timestep drift; it is a **reusable design resource**, and any surface that changes shape may adopt it.

The composer mirrors Codex quick-chat: a leading button (voice), the field, and a trailing send button disabled while the field is empty. Focus leaving the pet closes the composer and restores the pill — a field the user can no longer see is worse than no field at all. The field is absolutely positioned, **not** a flex item: an invisible field still occupies layout space, and as a flex item it held the pill at the composer's width while the row showed only three buttons.

The pet window is created `focusable: false`, because a companion must never steal the keyboard from the app the user is working in; the composer opts the window in and out again through `pet-composer-focus`, and the caret lands 120ms after the morph starts, once the field is already visible. Collapsed, the row paints at opacity 0 with `pointer-events: none`; expanded, it is a row of three 24px round buttons (new chat, voice input, open main window) spaced 8px. The bar sits **below** the sprite on purpose: the bubbles window owns the space above it, and a row appearing there would cover the newest message exactly when the user reaches for the pet. Dividers are flex items with a negative inline margin, so the hairline is centred in the gap at any control size, and they drop out while a neighbouring button is hovered or focused. All actions are main-window commands forwarded over `pet:command`; the composer sends `new-chat-send` (a new conversation) rather than the bubble reply path, which lands in the session that is already open, and dictation routes through `composer's voiceSetup.onToggle()` so a first use still gets the download guide. The expanded bar joins the reported interactive union, so the click-through poll lets its buttons receive clicks.

## 16. Window band, fullscreen and recovery

The pet is a desktop companion, so it lives in the always-on-top band, and three behaviours define well-behaved membership. All three are user-visible.

1. **It must not sink.** The z-order assertion is re-applied every 5s while the pet is visible, because Windows demotes the band on edge snaps and across sleep/wake and never restores it. The level is `pop-up-menu` (above taskbar-level UI), not `floating`.
2. **It must not fight fullscreen.** When another app owns the screen — a game, a video, a presentation — the pet withdraws from the topmost band for the duration and returns when that app exits. This must work for **other people's** apps, not only ours. The desktop itself is never fullscreen: clicking the wallpaper or Alt-Tabbing must not banish the pet.
3. **It must come back.** An unplugged display, a DPI change or a laptop waking must not strand the pet off-screen, invisibly cloaked or at a wrong size — a pet that grows on every sleep cycle is what users report as broken. After any of these the pet returns to a sensible position **without** being moved if the user had deliberately parked it somewhere reachable, because a DPI event is not permission to recentre a pet placed by hand.

## 17. Contract tests

- `test/pet-interaction.test.ts` (11) pins the axis boundary: registered data completeness, no name collision between the two axes, no mood gaining an `enter`, startle not blinking (a mid-startle blink reads as a wink), and dozing being the slowest pulse in the system.
- `test/companion-decor.test.ts` (12) pins the key-by-key flag record and its degradation.
- The avatar preset's state mapping and the bubble kind palette are covered beside their components.
