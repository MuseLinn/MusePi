/**
 * `sidebar.panel.scheduled` slot entry.
 *
 * The panel component lives in this package; its imports resolve to
 * `window.MusePiHostModules` for shared identity (`task-nav` holds the one
 * cron.list snapshot; `client-core` holds the one i18n/React context).
 * Geometry comes from `--gui-side-w` on `.gui-side-keeper`, so a slot mount
 * needs no host-specific props. No host fallback: disabling the plugin
 * removes the panel with its destination.
 */
import { ScheduledTasksPanel } from "./ScheduledTasksPanel";

export default ScheduledTasksPanel;
