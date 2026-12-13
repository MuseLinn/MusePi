/**
 * Declarations for the subset of anime.js v3 this app uses.
 *
 * anime.js 3.2.2 ships no types (`files: ["lib"]`, no `types` field), and its
 * v4 rewrite dropped `anime({...})` entirely, so `@types/animejs` cannot be
 * dropped in for whichever version a resolver happens to pick. Declaring only
 * what we call keeps the surface honest: if a call site starts using an option
 * added to v4, it fails to compile here instead of silently doing nothing on
 * the v3 engine we ship.
 *
 * Scope: `anime({...})` with a target list, tweened properties, layered
 * keyframes, per-target functions for value/delay, and the lifecycle hooks the
 * damage effect drives (update / complete).
 */
declare module "animejs" {
	export type AnimeTarget = Element | Record<string, number> | readonly AnimeTarget[];

	/** A property's value may be a literal, a `[from, to]` pair, a per-target
	 *  function, or a list of layered steps. */
	export type AnimeValue =
		| number
		| string
		| ((target: AnimeTarget, index: number, length: number) => number | string)
		| ReadonlyArray<number | string | { value: number | string; duration?: number }>;

	export interface AnimeKeyframe {
		value: number | string;
		duration?: number;
		easing?: string;
	}

	export interface AnimeParams {
		targets: AnimeTarget | string;
		duration?: number;
		delay?: number | ((target: AnimeTarget, index: number, length: number) => number);
		easing?: string;
		loop?: number | boolean;
		direction?: "normal" | "reverse" | "alternate";
		autoplay?: boolean;
		update?: (instance: AnimeInstance) => void;
		begin?: (instance: AnimeInstance) => void;
		complete?: (instance: AnimeInstance) => void;
		/** Tweened properties (`opacity`, `translateY`, `scale`, arbitrary CSS). */
		[key: string]: unknown;
	}

	export interface AnimeInstance {
		play(): void;
		pause(): void;
		restart(): void;
		seek(time: number): void;
		readonly duration: number;
		readonly progress: number;
		readonly completed: boolean;
		readonly paused: boolean;
		readonly began: boolean;
	}

	export interface AnimeStatic {
		(params: AnimeParams): AnimeInstance;
		timeline(params?: Partial<AnimeParams>): unknown;
		remove(targets: AnimeTarget): void;
	}

	const anime: AnimeStatic;
	export default anime;
}
