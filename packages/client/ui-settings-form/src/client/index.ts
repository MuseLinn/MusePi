/**
 * The settings form: schema-driven rendering shared by every settings page.
 *
 * Public surface is the form, its page wrapper, the controls a page may place
 * directly, and the small helpers the app still calls (the axis restrictors and the
 * change broadcast) — those are one-liners that would otherwise have to stay in the
 * app, keeping a second copy of the settings-event bus alive.
 */

export { Switch } from "@musepi/client-ui-primitives/src/client/Switch";
export { APPROVAL_RULE_SAMPLE } from "./approval-rule-sample";
export { CompactionThresholdRowEditor } from "./compaction-threshold-editor";
// Helpers the app shell calls: the drag-axis restrictors are one-liners, and the
// settings-change broadcast must stay ONE bus so a write from a plugin page reaches
// the shell's listeners.
export { restrictToXAxis, restrictToYAxis } from "./dnd-axis";
// Controls a page can place on its own row.
export { LadderSlider as SettingsLadderSlider } from "./LadderSlider";
export { clampLadderValue, LadderSlider as ThinkingLadderSlider } from "./LadderSliderBase";
export { sortOrderedOptions } from "./ordered-options";
export { PathFieldInput, type PathFieldInputProps } from "./PathFieldInput";
export { RollingNumber } from "./RollingNumber";
export { type SchemaItem, SchemaSettings } from "./SchemaSettings";
export { SecretFieldInput, type SecretFieldInputProps } from "./SecretFieldInput";
export { SchemaTabSection } from "./schema";
export { dispatchSettingsChanged, onSettingsChanged } from "./settings-events";
export { TaskCardStylePreview } from "./task-card-style-preview";
export { THINKING_LEVELS, type ThinkingLevel, thinkingLabel } from "./thinking-selector-shared";
export { JsonListEditor, TextListEditor } from "./ValueLists";
