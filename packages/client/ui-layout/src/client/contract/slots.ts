import { defineSlot } from "@musepi/client-ui-slots";

/** Root keyed page slot (dsh `main`): dispatch by entryKey. */
export const MAIN_SLOT = defineSlot("main");
/** Welcome + session surface destination key. */
export const MAIN_CONVERSATION_KEY = "conversation";
/** Capability-center destination key. */
export const MAIN_CAPABILITY_KEY = "capability";
/** Notification inbox destination key. */
export const MAIN_NOTIFICATIONS_KEY = "notifications";
/** Artifact library destination key (panel-artifacts plugin page). */
export const MAIN_ARTIFACTS_KEY = "artifacts";
/** Board destination key (board-page plugin). */
export const MAIN_BOARD_KEY = "board";
/** Scheduled-tasks destination key (scheduled-tasks plugin). */
export const MAIN_SCHEDULED_KEY = "scheduled";
/** PR-board destination key (pr-board plugin). */
export const MAIN_PRBOARD_KEY = "prboard";
/** Window-level overlay layer (floating scroll rail); host keeps a fallback. */
export const SHELL_OVERLAY_SLOT = defineSlot("shell.overlay");
/** Full right-panel shell, independently replaceable from main.conversation. */
export const PANEL_SHELL_SLOT = defineSlot("panel.shell");
/** Settings shell (nav + section outlet), independently replaceable. */
export const SETTINGS_SHELL_SLOT = defineSlot("settings.shell");
/** Always-mounted managed browser peer host. */
export const BROWSER_HOST_SLOT = defineSlot("browser.host");
/** The header's trailing notification bell and its sheet. */
export const NOTIFICATIONS_BELL_SLOT = defineSlot("header.notifications");
/** Right-side workspace panel slot. */
export const RIGHT_PANEL_SLOT = defineSlot("panel.right");
/** Right-edge 44px icon rail slot. */
export const RIGHT_RAIL_SLOT = defineSlot("rail.right");
/** Open namespace: the prefix decides where the panel tab mounts. */
export const PANEL_TAB_SLOT_PREFIX = "panel.tab.";
export const RAIL_SLOT_PREFIX = "rail.";
