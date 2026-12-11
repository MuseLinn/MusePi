/**
 * `sidebar.panel.gettingStarted` slot entry.
 *
 * The component lives in the app tree (`components/GettingStartedPanel.tsx`)
 * so contract tests and the visual probe can mount the exact implementation
 * the slot serves. Its imports resolve to `window.MusePiHostModules` for
 * shared identity (`client-core` holds the one i18n/React context). Geometry
 * comes from `--gui-side-w` on `.gui-side-keeper`, and navigation goes out
 * through the `musepi-getting-started-open` window event the host shell
 * listens for, so a slot mount needs no host-specific props.
 */
export { GettingStartedPanel as default } from "../../components/GettingStartedPanel";
