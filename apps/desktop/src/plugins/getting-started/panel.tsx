/**
 * `sidebar.panel.gettingStarted` slot entry — the floating panel's content.
 *
 * The component lives in the app tree (`components/GettingStartedPanel.tsx`)
 * so contract tests and the visual probe can mount the exact implementation
 * the slot serves. Its imports resolve to `window.MusePiHostModules` for
 * shared identity (`client-core` holds the one i18n/React context). The host
 * capsule (`components/GettingStartedCapsule.tsx`) anchors the popover and
 * mounts this through `SlotComponentMount` with the shared rpc bridge, so a
 * slot mount needs no geometry props — the popover sizes and flips itself.
 * Navigation goes out through the `musepi-getting-started-open` window event
 * the host shell listens for.
 */
export { GettingStartedPanel as default } from "@musepi/client-ui-conversation/src/client/GettingStartedPanel";
