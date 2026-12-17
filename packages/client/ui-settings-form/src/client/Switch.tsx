/**
 * Compatibility re-export: the one settings Switch now lives in
 * `@musepi/client-ui-primitives` (#W457) so both `client-core` pages and the
 * schema-driven settings form share the same control without a package cycle.
 */
export { Switch } from "@musepi/client-ui-primitives/src/client/Switch";
