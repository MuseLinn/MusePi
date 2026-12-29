# `@musepi/client-ui-primitives`

Shared UI primitives organized into four categorized entry points (with the root barrel re-exporting all of them and keeping deep `./src/client/*` imports intact):

- **`./controls`** — interactive form and menu controls: `Button`, `Checkbox`, `Switch`, `GuiSelect`, `PresetCombobox`, `SearchField`, `Disclosure`, `MenuPopup`, `useFloatingMenu`, `shortcuts`, `shortcut-registry`.
- **`./surfaces`** — glass/raised containers and scroll chrome: `Card`, `DialogFrame`, `InspectorCard`, `FloatingNoticeCard`, `RailTooltip`, `SplitterGrip`, `FadeScroll`, `ScrollEdgeBlur` (`ScrollEdgeBlur.css`), `scroll-shadow`.
- **`./data`** — indicators, readouts, and brand marks: `StatTile`, `StackedMeter`, `LiquidPrismGauge`, `SlidingNumber`, `StatusText`, `ChannelBrandIcon`, `oc-icons`.
- **`./motion`** — structural UI motion primitives: `FoldRegion`, `Reveal`, `HeightMorph`, `SlidingIndicator`, `IconSwap`, `FillWipeIcon`, `StateIcon`, `useCollapse`, `useFlipList`.

Spring physics, send-flight curves, and classic micro-effects (macOS Dock Poof, Genie, Attention Bounce, Invisible Ink, Gooey Pill Morph, Magnetic Sheen, Micro Confetti, Stamp Thud, Disintegrate) live in `@musepi/client-motion`. `seasonal-touches.ts` remains re-exported from the root barrel only for compatibility.
