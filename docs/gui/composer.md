---
layout: default
title: Composer contracts
status: living
summary: The input card's autosize and focus morph, its footer controls, the voice strip, the stats row, and image preview.
scope:
  - apps/desktop/src/components/composer
  - packages/client/ui-composer/src/composer/HeroComposer.tsx
  - packages/client/ui-composer/src/composer/SessionComposer.tsx
  - apps/desktop/src/styles/gui-composer.css
  - packages/client-core/src/components/composer
---

# Composer contracts

English | [中文](composer.zh-CN.md)

> This file owns the input card: how it sizes and morphs, what sits on its footer, the voice strip inside it, its stats row, and the one-take image preview it opens. Shared floating layers are `docs/gui/design.md`; the component catalog is `docs/gui/components.md`; the model capsule and its menu are `docs/gui/model-menu.md`.

## Sizing and focus
- **Input boxes**: Composer/HeroComposer share `autosize` (data-focused aware); the focus-mode morph must use `useLayoutEffect` (a passive effect paints one full-width frame before snapping back).
- **Focus-mode composer morph (⌘⇧E)**: the composer changes SHAPE — a compact box becomes a full-height editor. The toggle runs inside a same-document View Transition when the browser has it: the wrap carries `view-transition-name: composer-surface` only inside the focus toggle's own transition class (`gui-vt-focus`, never the generic transition window — unrelated morphs capturing it read as the input box flickering through the palette and pin animations), so one composited group morphs its rectangle and the snapshots keep their own size — the one-take standard, not a hand-written height/translate pair. The WAAPI spring below is the fallback where the API is unavailable; under a transition it is skipped (and the CSS height transition frozen), because two animations writing the same height was the original stutter. These transitions are surface-only — the root snapshots are dropped, so the rest of the window never cross-fades (a full-window cross-fade read as a flash). The spring language is unchanged: `springEasing({ visualDuration: 0.28, bounce: 0 })` sampled into `linear()` stops for the WAAPI animation. It is critically damped on purpose: the composer is bottom-anchored, so ANY overshoot pushes its top edge past the surface it is growing into and the settle reads as a bump against the window edge; the welcome form runs the same 280ms morph with no overshoot, and the two states must feel the same. The animation is WAAPI, which CSS `@media (prefers-reduced-motion: reduce)` does NOT reach, so the reduced-motion check is explicit in JS and returns before anything is pinned. A rapid toggle CANCELS the in-flight animation (`anim.cancel()`), not merely its release callback — two animations writing the same height property every frame was the original frame-rate collapse. The `gui-composer-wrap--morphing` marker keeps the wrap's CSS `transition` and the textarea's own autosize transition from double-driving the same property during the morph, and it also silences the composer-inset `ResizeObserver` for the morph window: publishing every frame re-rendered the whole view and re-measured the virtual transcript, the frame drops the welcome form never had. The target inset is published once when the morph starts (the pinned target height) and once on release.
- **Image preview is a one-take shared surface**: composer chips, transcript galleries and the preview→board edit run in a surface-only View Transition (root snapshots dropped, so the window never flashes). The lightbox stage carries `composer-image` / `transcript-image` and the sketch board `sketch-stage`; runtimes without the API fall back to the WAAPI flight or the plain fade — occlusion timing is identical on every path (see implementation.md). A sketch chip is preview-first too — a single click opens the lightbox, and its edit button (or a double-click on the chip) reopens the board. Image groups replace instead of cross-fading, so thumbnail glass/accent never washes over the photo, and the host closes the lightbox inside the preview→board update — the lightbox no longer closes itself first, which used to start a second transition. The welcome ⇄ session composer is one persistent host (openchamber's layout): the wrap lives under the scenes layer, positioned over the active card (measured, so the session-info seat narrowing the column carries), and the cards are only surfaces behind it. A flip moves that single node with a translate FLIP while the cards cross-fade around it — no second composer is mounted, no View Transition pairs two skins, and the draft, attachments and focus stay on the same node. The hero seat gives the wrap the card's full height — the hero root centres its own sections inside it, exactly as it did when it lived in the card — the session seat docks it to the bottom, and focus mode keeps it in flow (the host box keeps the card's height, so the size morph targets the same height it always did). The flight anchors on the composer card, not on the seat: the hero seat is taller than the card it centres, so the card's own rect is what reads as the moving object. Card entrance is opacity-only for the same reason — a rising card would drag the measured host under the flying composer. `surfaceOnly` is the default for every named-surface morph (dialogs included); only a plain layout transition (`withViewTransition`) keeps the root cross-fade unless asked.
- **Empty-state accent is an entrance, not a loop**: the welcome composer's beam runs for 3 s when the welcome page mounts and then stops — focusing the input no longer restarts it, so the conic repaint cannot compete with typing — and focus mode never shows it. Creation type chips carry one glyph each so the rail is scanned rather than read; the design-output gallery filters by artifact kind once a scan holds more than one kind.

- **Live Markdown in the composer**: Settings → General → Input stores `musepi-gui-composer-markdown` (absent = on). `ComposerEditor` paints headings, emphasis, inline code, and fenced blocks over the raw draft; send, copy, and undo keep that source. Off restores plain text immediately. IME mapping is in `implementation.md`.
- **Input form (frame / capsule pill, W574)**: Settings → Appearance stores `composerInputStyle` (`localStorage` `musepi-gui-composer-input-style`, absent = frame). Both editors publish `composerForm` / `composerContentHeight` / `composerFormThreshold` on their own element: the textarea from its transition-free scroll probe, `ComposerEditor` (CodeMirror) from `view.contentHeight` in `requestMeasure`, each using its own line-height and padding (threshold = padding + 1.5 lines; session rests at one row). `ComposerFrame` observes only its own shell subtree, so mounted composers never cross-read; one line under the pill preference becomes a capsule (shell + frame `--radius-full`, attach/quote/footer rows and spotlight glow hidden), re-checked next frame against the stored threshold, while wrapping, multiline content, attachments and the welcome hero (`frameOnly`) stay frame. The hero preview follows `inputStyle` (tools hidden, long placeholder ellipsized); the appearance row uses `.gui-settings-field-control` with render-time labels and stacks below 600px.

## Footer controls

- **The tray is the glass pane; the input card repeats only its edge** (`gui-composer.css`): the shell floats over the page, so `.gui-liquid-glass` lives there. A child of the tray cannot refract — its backdrop is the tray's own fill — so the inner card reuses the material's 1px edge only: both lit bands and the two side lines between them, nothing closing the corners. The tray steps the shared neutral to 62% under a 14px frost — the reference's thick step — so it reads over moving text without becoming a panel; 外观 → 玻璃底色 clears that tint for every pane.

- **Every control on the tray wears the same on-pane material** (`gui-composer.css`): the header's project / memory / connector chips and the footer's approval, design-style, round-icon, model-capsule, queue and send controls are ONE group — the material's own 1px edge (both lit bands, two dark sides, the pane's bevel), one more tint step of the same neutral (`--glass-on-pane-tint`), flat fill with no gradient wash. No `backdrop-filter`: the pane is their backdrop root, so a frost would bend an already-smoothed fill. The edge is never a border, and the two lit bands break the side lines so the outline never closes. Hover is one more tint step plus a drop under the rim; armed states let colour carry the state. Welcome suggestion chips sit on the page below the tray, so they wear the pane itself.
- **One class, one owner: `.gui-approval` belongs to the approval card, not the footer chip.** The class is used by BOTH the approval CARD (`ApprovalCard.tsx`, which paints `--color-warning-soft`) and the footer pill (`approval-mode-button.tsx`); restyling the shared class put a warning capsule behind the borderless chip. The footer chip therefore carries a `--pill` modifier that strips padding/radius/background (`padding: 0; border-radius: 0; background: transparent`) instead of making the shared class transparent. **Grep every consumer before restyling a shared class.**

**Companion.** The desktop pet — its gaze, avatar preset, accent-following palette, size, decoration, accessories, the two windows, bubbles and quick bar — is owned by [`docs/gui/companion.md`](companion.md).


## Voice input

- **A 30px capsule is a motion budget, not a copy budget** (`composer/action-buttons.tsx` `VoiceButton`): the button carries state through tint + pulse (recording) and a spinner (transcribing) only — the seconds clock, the phase copy and the cancel hint never go back in. When a control is too small for its feedback, move the feedback to where there is room; shrinking the type inside the capsule reads as broken, not compact.
- **Feedback lives INSIDE the input card without a second box** (`VoiceStatusStrip`, composer children above the textarea — the same slot as the error capsule): a compact status row prioritizes a glass microphone, the current phase, and live recognized text; the waveform is only a level aid, with an Esc keycap and cancel copy on the right. Recording shows a red microphone and timer, while transcription switches to an accent processing ring and retains feedback for the whole wait. Announced via `role="status"` / `aria-live="polite"`.
- **Real audio drives the visual state**: microphone RMS scales the bars and layered rings directly; there is no autonomous waveform loop. The waveform disappears during transcription so it cannot imply that recording continues. Live ASR text takes priority in the flexible preview, while an empty preview explains the current phase. Narrow composers hide the auxiliary wave first, then the cancel label. Reduced-motion mode retains static state, progress, and all text while stopping wave transitions and the processing ring.
- **Preview and committed text are different channels** (`use-dictation.ts`): `partial` updates only the volatile preview, while `segment` inserts finalized text. Any `uncertain` segment keeps the utterance as a draft and disables auto-submit; `reject` produces no transcript. Cancellation invalidates late events. The recording/transcribing phase still starts as soon as the user stops.
- **Enrollment uses one fixed, vertically centered `DialogFrame`**: four prompts plus independent verification, visible progress, and a single primary action. The liquid-glass orb distinguishes idle, preparing, recording, processing, accepted, error, and complete. Recording responds to actual RMS; processing rotates; acceptance and completion use short settled feedback. An error retains the current clip and exposes Retry, while completion restores a Done action. Reduced motion retains static progress, status text, and errors. Raw clips are released after embedding, and only the local voiceprint vectors are stored.
- **Voice settings remain complete and manageable**: the authoritative `voice` tab and `Speech` group keep speech input, read-aloud, speech-provider, and Live Voice controls together instead of splitting them across Providers and Interaction. The package detail and full settings page share one input-device control: a device menu beside a live RMS meter, with hot-plug refresh and inline permission or availability feedback. There is no separate detection button and no extra recording panel; closing or hiding the owning surface stops capture immediately. Disabling the STT or TTS package hides only its dependent controls, model picker, and test actions; persisted domain settings remain intact and reappear when the package is re-enabled. Cached STT/TTS models can be deleted after confirmation; the corresponding worker stops before cache removal, and the current view does not immediately download the deleted tier again.


## The stats row

> Scope: a persistent statistics line docked with the composer — two pills (time / usage) that surface session performance and token accounting next to the input, absorbing dsh 0.2.0's composer-dock stats without adding any statistics RPC.

### Layout & placement (decision ① — plan A)

- The `ContextRing` stays in the existing capsule row (`footerRight`), untouched. The stats row is a **new independent line directly below the composer footer row**, rendered outside the input card's frosted surface via a `belowRow` slot on `ComposerFrame` (mirroring `aboveRow`). Right-aligned to the same grid as `footerRight`; initial, empty and pill-less states keep the same 32px minimum row height and show `—`.
- Mounting follows the composer (not the chat transcript), so the figures stay visible while the transcript scrolls — dsh `conversation.composer.dock` parity.

### Glass & motion (§5s tiers, zero new tokens)

- Pills at rest: **L1 card** — base + edge from the footer-pill family recipe (`.gui-stats-pill` joins the pill family group in gui-composer.css; colour carries state, same discipline as 批次 C1).
- Popovers: **L2 float** through the single `.gui-menu-popup` recipe (`useFloatingMenu`, two-phase transform-only enter) — the same convergence contract as 批次 C2; no pill may declare its own background/backdrop-filter/box-shadow.
- Motion: pill entrance 180ms `var(--spring)` (the chip step of the §5s duration ladder). Popover positioning and motion use separate layers: the outer anchor keeps `translate(-50%, -100%)` while the inner layer runs matching enter/exit morphs.

### The two pills (decision ②)

- **Time pill** — `N 轮 M 步 · tok/s` (turns · steps · decode speed). Popover detail rows: 模型用时 (Σ request wall time) / 工具用时 (Σ tool-call→tool-result wall time) / TTFT (average) / 输出速度 — each row only when its data exists; when the window carries **no timing data at all**, the pill degrades to a plain reading with no popover (dsh contract).
- **Usage pill** — `总 tok · 缓存命中 %`. Popover: exact buckets input / cacheRead / cacheWrite / output (cacheWrite row drops when zero, dsh parity).

### Data contract (decision ③ — zero new RPC)

- **Token figures ride the daemon's durable projection**: `session.contextUsage` already returns `usage { input, output, cacheRead, cacheWrite, totalTokens, cost, cacheHitRate }` (TUI `cache_hit` parity, computed daemon-side). Composer already polls this RPC for the ContextRing — the stats row consumes the same state. Total = input + cacheRead + cacheWrite + output (billed input buckets + output). Paging/compaction never rewrites these numbers. A null response or RPC failure keeps the last valid readings for that session; switching sessions clears them before the new session responds.
- **Time/turn/step figures ride a visible-window fold** (`deriveWindowStats` in `apps/desktop/src/lib/derive-window-stats.ts`): daemon has no per-turn timing projection, so the fold answers "what is on screen" from `SessionEntry[]`, with field names deliberately mirroring dsh's `WindowStats` for a wholesale future swap.
- **Fold 口径 (the contract tested in `apps/desktop/test/derive-window-stats.test.ts`)**:
  - `turns` = non-synthetic user messages in window; `steps` = *settled* assistant messages (`stopReason` present — a streaming entry is not a step yet).
  - `llmMs` = Σ `AssistantMessage.duration` over settled steps; `ttftMs`/`ttftSteps` = Σ/count of `ttft` where recorded.
  - `decodeMs` = Σ `max(0, duration − ttft)` over steps carrying both; `decodeTokens` = Σ `usage.output` over those steps; displayed speed = `decodeTokens / (decodeMs / 1000)`.
  - `toolMs` = Σ `max(0, toolResult.timestamp − hostAssistant.timestamp)` for `toolCallId` pairs where **both** sides are in-window; unpaired calls/results contribute nothing.
- **Performance boundary**: the fold is O(n) over the visible tail (≤ ~200 entries). It may re-run per render (cheap field reads), but the row component is `memo()`-gated on the derived numbers + usage identity — a streaming delta changes no settled figure, so the comparator returns equal and the row does not re-render (contract test guards this).

### Compact / detailed (decision ④)

- Setting「性能与用量」(settings → 外观 → 聊天 section, `ChatSection`): Segmented **简洁 / 详细**, renderer-local `localStorage` key `musepi-gui-stats-mode` (`detailed` default) + a `musepi-stats-mode-changed` window event — the same pref pattern as `musepi-gui-chat-*` (GUI-only pref, zero daemon change).
- **Detailed** (default): both pills with popovers, per above.
- **Compact**: only two plain readings — decode speed and cache-hit — and only when each has data; no popovers, no counts. Both empty → the stable row shows `—`.

### Interaction contracts

- The two popovers share one open slot — opening one closes the other (the `useFloatingMenu` module mutex already enforces this app-wide).
- Both empty (no steps, no tokens) → the stable row shows `—`; a window of pure user messages shows the counts pill as a plain reading.
- Figures never move because of paging or compaction: token figures are projection-backed; window figures only change when the window's settled content changes.


## Chrome details

Four regressions around the composer's chrome, one root pattern: async-mounted rows the layout did not account for.

- **`conversation.composer.dock` is a BELOW-input slot** (amending any "上方" wording): the host mounts it in `ComposerFrame`'s `belowRow` as its own centered row (`.gui-composer-below-dock`) directly under the input card. Readout plugins (性能与用量) belong to the composer's footer line; the above-dock (`gui-composer-dock`) is for input state (connector, message queue, swarm). Session status is not composer chrome: the todo board and the background-job HUD live in the agent island's pod deck (see `design.md` → The island's pod deck). Slot table in `collab-proto/extension-slots.ts` carries the position so the daemon-side contract agrees.
- **Plugin platform surface**: compiled plugin modules bind `React` → `window.MusePiReact`, which now spreads the host namespace PLUS `react-dom`'s `createPortal` (the react namespace has none — a plugin that portals its popover crashed on open with "React.createPortal is not a function"). Same exposure in the peer-client web entry.
- **Tail-inset warmup** (`lib/composer-tail-inset.ts`): the resting-height minimum only latches after a 2s window from the first real measurement. Structural rows (connector chip after its RPC, plugin rows after the registry import) land inside that window; latching the pre-async minimum froze the reservation too small and the transcript's last row hid under those rows for the whole session. During warmup the current height is reserved; after it, the min-ever semantics are unchanged (typing growth still absorbs into the 80px gap).
- **Connector panel design**: popup rows get a custom drawn checkbox (accent fill + clip-path check, `appearance: none` — the native blue square broke the glass), a titled header (面板名 + 服务器数, links right-aligned), and a 280px max height. The narrowed chip reads `{chosen}/{total}` — the word 连接器 stays only in the default state.

