import outlines from "./companion-body-outlines.json" with { type: "json" };

export type CompanionBodyOutline = {
	name: string;
	silhouetteKind: "solid" | "union" | "balls" | "loft" | "extrusion";
	gazeShapeMul: number;
	concave: boolean;
	poly: Array<[number, number]>;
};

export const COMPANION_BODY_OUTLINES = outlines as CompanionBodyOutline[];
