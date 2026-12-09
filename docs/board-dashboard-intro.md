# MusePi Board: let the AI design your desktop widget wall

English | [中文](board-dashboard-intro.zh-CN.md)

> A plain-language introduction to the Board/Dashboard widget platform, for people who use
> the system and want to understand it. The widget rendering standard lives in
> `docs/gui/widgets.md`.

MusePi Board is the "widget board" platform musepi-omp started in August 2026. It is not a
dashboard in the traditional sense but an interactive, editable widget canvas that can stay
pinned to the desktop: you can use it directly, or let an agent lay it out, fill it with data
and even create new widgets for you through tools. It took its product shape from Kimi Work
(interactive, editable board cards and in-message widgets) and its technical stance from
BitFun Canvas (Agentic Mini Apps, iframe sandbox bridging), but settled on a route of its own:
**a whitelisted widget registry plus schema-driven data flow**.

## 1. One architecture across three processes: GUI, daemon, agent

The board spans three processes. At the top, `BoardPage` (React) in the Electron GUI renders
the board grid with drag and resize; each widget card is wrapped by `<WidgetShell>` around a
component from the registry, and the board can also open a small standalone window and stay
pinned to the desktop. In the middle, the daemon (`packages/coding-agent/src/daemon`) exposes
a set of methods over the existing WebSocket JSON-RPC channel: `board.list`, `board.save`,
`board.template`, plus `widget.data` (market and stock data-source proxy), `widget.schema`
(widget types and fields, exposed to the agent) and `widget.render`. At the bottom is the
agent itself: the model never reads or writes the DOM, it works on the board through the
`board` and `widget` tools, and the GUI and the agent share one authoritative store and the
same validation logic.

## 2. A whitelisted registry: build once, render in three places

The central decision is the widget runtime. Rather than choosing "the AI writes arbitrary
HTML" as the default, the team keeps a widget registry (`WidgetRegistry`) compiled into the
GUI: widgets are TSX source, drawn from reactbits visual pieces (CountUp, ShinyText,
SpotlightCard and others are already in) plus in-house functional widgets, and the agent can
only **pick a type and fill in data** through tools. The reasons are practical. First, a
Kimi-style in-message widget would pay for an iframe sandbox on every message, while a
registry widget renders straight into the message stream. Second, reactbits widgets are
declarative and controlled, so the whitelist is **isolation at the type level** and needs no
runtime sandbox. Third, data validated against a schema is more reliable, auditable and
diffable than arbitrary HTML.

One widget definition is reused in three places: a board card, an inline transcript card
(the kimi style), and a pinned desktop window. The existing `tool-render/registry.ts` in
peer-client (30+ tool renderers) is the forerunner of the inline widget; extending it with a
generic `widget.*` renderer reuses the whole pipeline.

## 3. The widget library: seventeen types and four tones

The catalogue is substantial. `WIDGET_TYPES` defines 17 types, each with fields and defaults:
`clock` (digital clock plus market state, dark), `ticker` (exchange-rate card with value,
change and a sparkline, dark), `metric` (metric card), `calc` (tax-calculator-style toggle,
inputs and progress bar, light), `slider` (parameter card with several sliders that redraw
live, light), `todo` (add, remove and tick items), `pomodoro` (ring progress, focus / short
break / long break modes and today's round count, blue), `video` (embedded playback),
`gallery`, `gauge` (market thermometer), `kline` (A-share candles plus a watchlist),
`heatwall` (gain/loss heat wall), `indextape` (index tape), `music` (retro vinyl player with
a 78 RPM queue), `history` (this-day-in-history timeline), `html` (free-form HTML card) and
`fx` (multi-pair exchange list). Every type carries a `tone` — one of four card shells
(default/dark/light/blue) — so the agent knows a card's visual register before filling it in.

## 4. Canvas interaction: drag, resize, edit and templates

The board page is a grid canvas; cards take one of four default sizes (1×1, 2×1, 1×2, 2×2
grid units, all with a 180×140 minimum). The interaction list follows Kimi Work's Hello World
sample board: **DRAG** by the top bar to move, **RESIZE** from the bottom-right handle with
the size readout following live, **OPEN** to expand collapsed content, **RUN** to execute the
card's local code and re-run it, **FOCUS** to enlarge into a modal view, and **PIN** to make
it a permanent desktop window. Edit mode changes title, data source, colour, order, and adds
or removes widgets; the template market creates boards such as "daily finance" and
"Hello World" in one click.

## 5. An agent designs the board itself

The most interesting part: **the agent needs no React or animation knowledge**, only the two
tools. The `board` tool offers four actions — `list` (every board), `get` (one board's full
layout), `save` (replace the board wholesale, validated against the schema before writing)
and `schema` (widget types, fields, defaults and tones). The `widget` tool renders an
interactive card inline in the conversation. The tool examples include "add a pomodoro card
to the hello board":

```json
{
  "action": "save",
  "id": "hello",
  "board": {
    "id": "hello",
    "title": "A living board",
    "widgets": [
      { "id": "w1", "type": "pomodoro", "title": "Pomodoro", "data": {}, "pos": { "x": 0, "y": 0, "w": 300, "h": 300 } }
    ]
  }
}
```

One call and the card is on the board. `widget.schema` is the key: the agent asks which types
and fields exist first, then the tool completes the arguments from the schema — a closed loop
of "solid foundation, exposed to the agent".

## 6. Task system and data-source proxy

Board cards do more than display. A widget's `data.task` can hang a runnable task on a card:
`{enabled, name, desc, schedule, runs[]}` — run it manually from the card's run button, or
schedule it hourly or daily (the scheduling engine is a later milestone); run records persist
and show success or failure. Typical examples are "fetch exchange rates (hourly, successful)"
and "computer checkup (daily, with a failure record)". On data, widgets never reach the
network directly: market and stock data go through the daemon's `widget.data` proxy, so the
data policy is auditable. The MVP allows static sample data plus one real source.

## 7. Persistence and builtin protection

Every board lives in `~/.musepi/boards/boards.json`, beside notes and plans, so it survives
restarts and can be backed up. The read/write layer (`daemon/boards.ts`) does three notable
things: writes are **atomic** via tmp + rename; reads round positions to integer pixels so the
canvas never shows half-pixel drift; and `validateBoards` checks, before touching disk, that
each widget type is in the registry, that an `html` card's markup is at most 64 KB, and that
id and title are strings. Builtin sample boards carry a `builtin` flag that neither the agent
nor the GUI may modify or delete — changing one means creating your own board.

## 8. Design system: from the kimi spec to MusePi tokens

Widgets do not each invent a look; they share one standard distilled from the official kimi
widget design system and mapped onto MusePi tokens (`docs/gui/widgets.md`). The core principle
is **black and white first, grey for hierarchy**: interaction emphasis uses text-primary plus
a grey tint, accent blue is reserved for data visualization and semantic emphasis and never
marks "this is interactive", and widgets set no default background so the host background
shows through; gradient orbs, bokeh and heavy shadows are banned decoration. Chart colour
follows colour-blind-safe rules (red and green never carry the same chart, greys stay
distinguishable, colour is never the only signal), numerals force `tabular-nums` without
switching to mono, spacing and radii sit on fixed ladders (4/8/12/16/20/24/32 and
4/6/8/10/12/16/full) with nested radii larger outside than inside, and motion stays within
60–300 ms and always has a purpose. The standard also constrains streaming: content early,
styles short, controls in inline style, `<script>` last, so a streaming DOM diff does not
flicker.

## 9. Security boundary and roadmap

On security, the iframe sandbox remains the advanced path: an AI-generated single-HTML widget
runs isolated, reaches data through a postMessage bridge with origin allowlist validation, and
follows the bitfun-style "notice → draft → preview → permission review → apply" flow with a
mandatory preview and human confirmation before it takes effect. `allow-scripts` must be on
and `allow-same-origin` must be off to prevent escape. The whitelist and the sandbox coexist,
and sandboxed widgets carry their own badge. On milestones: M1 canvas skeleton and
WidgetRegistry (about a week), M2 widget runtime and five builtin widgets, M3 editing and
persistence (drag, resize, daemon RPC to disk), M4 AI generation and the template market, M5
pinned desktop windows — a platform for people and AI to build a desktop widget wall together,
moving along that route.
