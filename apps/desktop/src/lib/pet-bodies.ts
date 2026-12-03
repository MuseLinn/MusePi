/**
 * Concrete r22 companion body styles (the approved #48 landing set).
 *
 * Kept as a plain list so the bot-lane plugin can offer them without bundling
 * the outline JSON into the plugin artifact. The ids match `listBodies()` in
 * `companion-body.ts`; a body this build no longer lists falls back to the
 * default sphere.
 *
 * The set is the default gold sphere, the analytic capsule, and the five
 * approved C3 outlines. It does not add a note series, custom shapes, or
 * the square / hex / house silhouettes.
 */
export const PET_BODY_IDS = ["sphere", "capsule", "bean", "tablet", "cloud", "clover", "heart"] as const;

export type PetBodyId = (typeof PET_BODY_IDS)[number];
