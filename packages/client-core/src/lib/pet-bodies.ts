/**
 * Concrete r22 companion body styles (the approved #48 landing set).
 *
 * Kept as a plain list so the bot-lane plugin can offer them without bundling
 * the outline JSON into the plugin artifact. The ids match `listBodies()` in
 * `companion-body.ts` (registration order: the analytic sphere/capsule first,
 * then the outlines JSON in this same order); a body this build no longer
 * lists falls back to the default sphere.
 *
 * The set is the default gold sphere, the analytic capsule, and the 23
 * approved C3 outlines in r22 order. It does not add a note series or
 * procedural custom shapes; `sphereWide` stays a design-table entry only and
 * is not shown.
 */
export const PET_BODY_IDS = [
	"sphere",
	"capsule",
	"pebble",
	"bean",
	"egg",
	"squircle",
	"tablet",
	"cylinder",
	"hex",
	"gem",
	"crystal",
	"wedge",
	"shield",
	"dome",
	"arch",
	"cloud",
	"teardrop",
	"leaf",
	"square",
	"sparkle",
	"clover",
	"flower",
	"heart",
	"house",
	"star",
] as const;

export type PetBodyId = (typeof PET_BODY_IDS)[number];
