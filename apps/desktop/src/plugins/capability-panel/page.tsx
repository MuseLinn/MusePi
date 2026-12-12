/**
 * `sidebar.panel.capability` slot entry.
 *
 * The panel component lives in this package; its imports resolve to
 * `window.MusePiHostModules` for shared identity (`capability-nav` holds
 * the one tab/count snapshot the `main` (capability key) page publishes;
 * `client-core` holds the one i18n/React context). Geometry comes from
 * `--gui-side-w` on `.gui-side-keeper`, so a slot mount needs no host props.
 * No host fallback: disabling the plugin removes the panel (and with it the
 * capability destination, which gates on the page contribution).
 */
import { CapabilitySidePanel } from "./CapabilitySidePanel";

export default CapabilitySidePanel;
