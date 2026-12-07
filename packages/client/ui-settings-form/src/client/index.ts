/**
 * The settings form: schema-driven rendering shared by every settings page.
 *
 * Public surface is the form, its page wrapper, the controls a page may place
 * directly, and the small helpers the app still calls (the axis restrictors and the
 * change broadcast) — those are one-liners that would otherwise have to stay in the
 * app, keeping a second copy of the settings-event bus alive.
 */
export { SchemaTabSection } from "./schema";
export { type SchemaItem, SchemaSettings } from "./SchemaSettings";

// Controls a page can place on its own row.
export { LadderSlider as SettingsLadderSlider } from "./LadderSlider";
export { LadderSlider as ThinkingLadderSlider } from "./LadderSliderBase";
export { RollingNumber } from "./RollingNumber";
export { JsonListEditor, TextListEditor } from "./ValueLists";
export { TaskCardStylePreview } from "./task-card-style-preview";
export { CompactionThresholdRowEditor } from "./compaction-threshold-editor";

// Helpers the app shell calls: the drag-axis restrictors are one-liners, and the
// settings-change broadcast must stay ONE bus so a write from a plugin page reaches
// the shell's listeners.
export { restrictToXAxis, restrictToYAxis } from "./dnd-axis";
export { dispatchSettingsChanged, onSettingsChanged } from "./settings-events";
export { sortOrderedOptions } from "./ordered-options";
export { APPROVAL_RULE_SAMPLE } from "./approval-rule-sample";
export { THINKING_LEVELS, thinkingLabel, type ThinkingLevel } from "./thinking-selector-shared";
