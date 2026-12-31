/**
 * Re-export shim: the canonical unified sliding-indicator engine lives in
 * `@musepi/client-motion/client` (`sliding-indicator.ts`). Existing callers
 * keep importing from here without churn.
 */
export type { SlidingIndicatorOptions, SlidingThumb } from "@musepi/client-motion/client";
export { useSlidingThumb } from "@musepi/client-motion/client";
