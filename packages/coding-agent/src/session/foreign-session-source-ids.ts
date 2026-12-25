/**
 * External coding-agent session source supported by MusePi imports.
 *
 * Canonical list lives in `@musepi/pi-wire` so client packages share the
 * contract without depending on `@musepi/pi-coding-agent`; re-exported here
 * for host callers and contract tests.
 */
export { FOREIGN_SESSION_SOURCE_IDS, type ForeignSessionSource } from "@musepi/pi-wire";
