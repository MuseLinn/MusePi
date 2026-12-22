import { sfx, sfxFor, soundEnabled } from "@musepi/client-core/src/lib/sfx";
import type { MockHeroScene } from "@musepi/client-ui-conversation/src/client/MockConversationPreview";

const HERO_AUDIO_SEEN_KEY = "musepi-gui-appearance-hero-audio-seen";

/**
 * Decide initial mute state for the Appearance Hero showcase:
 * - First-ever visit (when global sound is enabled): unmuted once, and mark seen.
 * - All subsequent visits: muted by default (user can still unmute manually).
 */
export function claimFirstVisitHeroAudio(): boolean {
	if (!soundEnabled()) return false;
	try {
		if (localStorage.getItem(HERO_AUDIO_SEEN_KEY) === "1") return false;
		localStorage.setItem(HERO_AUDIO_SEEN_KEY, "1");
		return true;
	} catch {
		return false;
	}
}

/** Play a subtle scene-matched SFX cue when the Hero showcase advances. */
export function playHeroSceneCue(scene: MockHeroScene): void {
	if (!soundEnabled()) return;
	switch (scene) {
		case "prompt":
			sfx("toggle");
			break;
		case "working":
			sfxFor("send");
			break;
		case "goal":
			sfx("droplet");
			break;
		case "approval":
			sfxFor("approval");
			break;
		case "reply":
			sfxFor("complete");
			break;
	}
}

/** Warm, glassy ambient chord progression (Hz): Cmaj9 → Am9 → Fmaj9 → G6. */
const AMBIENT_CHORDS: ReadonlyArray<readonly number[]> = [
	[261.63, 329.63, 392.0, 493.88, 587.33],
	[220.0, 261.63, 329.63, 392.0, 493.88],
	[174.61, 261.63, 329.63, 392.0, 440.0],
	[196.0, 293.66, 329.63, 392.0, 440.0],
];

/**
 * Lightweight, zero-asset Web Audio ambient BGM controller for the Appearance
 * Hero showcase. Smoothly fades in/out and cleans up all oscillators on stop.
 */
export class HeroAmbientBgm {
	#ctx: AudioContext | null = null;
	#master: GainNode | null = null;
	#timer: number | null = null;
	#chordIdx = 0;
	#active = false;
	#unlockHandler: (() => void) | null = null;

	start(): void {
		if (this.#active || typeof window === "undefined") return;
		const AudioCtor =
			window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
		if (!AudioCtor) return;
		this.#active = true;
		try {
			if (!this.#ctx) {
				this.#ctx = new AudioCtor();
				const filter = this.#ctx.createBiquadFilter();
				filter.type = "lowpass";
				filter.frequency.value = 680;
				filter.Q.value = 0.6;

				const master = this.#ctx.createGain();
				master.gain.value = 0.0001;
				filter.connect(master);
				master.connect(this.#ctx.destination);
				this.#master = master;
				this.#filter = filter;
			}
			const ctx = this.#ctx;
			if (ctx.state === "suspended") {
				void ctx.resume().catch(() => {});
				this.#attachUnlock();
			}
			const now = ctx.currentTime;
			this.#master?.gain.cancelScheduledValues(now);
			this.#master?.gain.setTargetAtTime(0.036, now, 0.45);
			this.#playChord();
			this.#timer = window.setInterval(() => this.#playChord(), 3800);
		} catch {
			this.#active = false;
		}
	}

	#filter: BiquadFilterNode | null = null;

	#attachUnlock(): void {
		if (this.#unlockHandler || typeof window === "undefined") return;
		const unlock = (): void => {
			if (this.#ctx && this.#ctx.state === "suspended" && this.#active) {
				void this.#ctx.resume().catch(() => {});
			}
			this.#detachUnlock();
		};
		this.#unlockHandler = unlock;
		window.addEventListener("pointerdown", unlock, { once: true, passive: true });
		window.addEventListener("keydown", unlock, { once: true, passive: true });
	}

	#detachUnlock(): void {
		if (!this.#unlockHandler || typeof window === "undefined") return;
		window.removeEventListener("pointerdown", this.#unlockHandler);
		window.removeEventListener("keydown", this.#unlockHandler);
		this.#unlockHandler = null;
	}

	#playChord(): void {
		if (!this.#active || !this.#ctx || !this.#filter) return;
		if (this.#ctx.state === "suspended") return;
		const ctx = this.#ctx;
		const notes = AMBIENT_CHORDS[this.#chordIdx % AMBIENT_CHORDS.length]!;
		this.#chordIdx += 1;
		const now = ctx.currentTime;
		const duration = 4.2;

		for (let i = 0; i < notes.length; i++) {
			const osc = ctx.createOscillator();
			const gain = ctx.createGain();
			osc.type = i === 0 ? "triangle" : "sine";
			osc.frequency.setValueAtTime(notes[i]!, now);
			const peak = i === 0 ? 0.22 : 0.14;
			gain.gain.setValueAtTime(0.0001, now);
			gain.gain.linearRampToValueAtTime(peak, now + 0.9 + i * 0.08);
			gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
			osc.connect(gain);
			gain.connect(this.#filter);
			osc.start(now + i * 0.06);
			osc.stop(now + duration + 0.05);
		}
	}

	stop(): void {
		if (!this.#active) return;
		this.#active = false;
		this.#detachUnlock();
		if (this.#timer !== null) {
			window.clearInterval(this.#timer);
			this.#timer = null;
		}
		if (this.#ctx && this.#master) {
			const now = this.#ctx.currentTime;
			this.#master.gain.cancelScheduledValues(now);
			this.#master.gain.setTargetAtTime(0.0001, now, 0.18);
		}
	}

	dispose(): void {
		this.stop();
		if (this.#ctx) {
			const ctx = this.#ctx;
			this.#ctx = null;
			this.#master = null;
			this.#filter = null;
			window.setTimeout(() => {
				void ctx.close().catch(() => {});
			}, 300);
		}
	}
}
