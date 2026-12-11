/** Settings page sections — per-concern split of the former
 *  settings-sections.tsx monolith. Each section is a props-driven
 *  component; the host (SettingsView) renders by `section` id. The section
 *  components now live one-per-file in ./settings-sections/; this barrel
 *  keeps the original import surface — every public symbol is re-exported
 *  here unchanged. */

export { SchemaTabSection, TaskCardStylePreview } from "@musepi/client-ui-settings-form";
export { BrowserSection } from "../plugins/settings-browser/page";
export { GitPrefsRow, GitSection } from "../plugins/settings-git/page";
export { InteractionSection } from "../plugins/settings-interaction/page";
export { SessionMemorySection } from "../plugins/settings-session-memory/page";
export { VoiceSection } from "../plugins/settings-voice/page";
export { TypewriterPreview, useTypewriterSample } from "./MockConversationPreview";
export { ChatSection, PrefSegmented, PrefToggle } from "./settings-sections/chat";
export { hitText, NumberStepper } from "./settings-sections/shared";
