/**
 * Connectors management has converged into the unified Plugins surface
 * (`apps/desktop/src/plugins/capability-center/page.tsx`). This module remains
 * as a retired plugin entry so existing profiles referencing
 * `musepi-connectors-settings` load cleanly without re-adding a duplicate
 * Settings → Connectors tab.
 */
export const name = "musepi-connectors-settings";
export const inject = [] as const;
export const provide = [] as const;

export function apply(): void {}
