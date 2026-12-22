import { soundEnabled } from "@musepi/client-core/src/lib/sfx";
import type { MockHeroScene } from "./MockConversationPreview";

const HERO_AUDIO_SEEN_KEY = "musepi-gui-appearance-hero-audio-seen";

/**
 * Decide initial audio state for the Appearance Hero showcase:
 * - First-ever time the user views this page (persisted in localStorage across
 *   app restarts, gated by global soundEnabled()): starts unmuted once and
 *   marks seen.
 * - Every subsequent visit or app restart: starts muted by default (user can
 *   still click the unmute button to replay with sound).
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

/** Per-beat harmonic palettes and filter moods so the BGM tells the story. */
const SCENE_SCORE: Record<
	MockHeroScene,
	{
		chords: ReadonlyArray<readonly number[]>;
		cutoffHz: number;
		pulse?: readonly number[];
	}
> = {
	// Beat 1: Bright, expectant Cmaj9 opening
	prompt: {
		chords: [
			[261.63, 329.63, 392.0, 493.88, 587.33],
			[261.63, 329.63, 440.0, 493.88, 587.33],
		],
		cutoffHz: 760,
	},
	// Beat 2: Focused, kinetic Dm9 -> G13 with quiet rhythmic glass pulse
	working: {
		chords: [
			[293.66, 349.23, 440.0, 523.25, 659.25],
			[196.0, 293.66, 349.23, 440.0, 659.25],
		],
		cutoffHz: 940,
		pulse: [587.33, 659.25, 523.25, 659.25],
	},
	// Beat 3: Expansive, steady Fmaj9 -> Em9 milestone progression
	goal: {
		chords: [
			[174.61, 261.63, 329.63, 392.0, 440.0],
			[164.81, 246.94, 329.63, 392.0, 493.88],
		],
		cutoffHz: 840,
	},
	// Beat 4: Restrained suspended tension for risk review (darker filter)
	approval: {
		chords: [
			[220.0, 261.63, 311.13, 392.0, 440.0],
			[174.61, 207.65, 261.63, 329.63, 392.0],
		],
		cutoffHz: 510,
	},
	// Beat 5: Warm, luminous resolution (bright blooming filter)
	reply: {
		chords: [
			[261.63, 329.63, 392.0, 493.88, 659.25],
			[196.0, 293.66, 329.63, 493.88, 659.25],
		],
		cutoffHz: 1120,
	},
};

/**
 * Procedural Web Audio Foley + Story-Adaptive Ambient BGM engine for the
 * Appearance Hero showcase — synthesizes tactile pointer clicks, mechanical
 * keystrokes, send whoosh, glass morphs, staggered step ticks, subtle approval
 * tension, and soft streaming ticks synchronized directly to the Hero's visuals.
 */
class HeroAudioEngine {
	#ctx: AudioContext | null = null;
	#bgmMaster: GainNode | null = null;
	#bgmFilter: BiquadFilterNode | null = null;
	#foleyMaster: GainNode | null = null;
	#noiseBuf: AudioBuffer | null = null;
	#bgmTimer: number | null = null;
	#pulseTimer: number | null = null;
	#suspendTimer: number | null = null;
	#scene: MockHeroScene = "prompt";
	#chordIdx = 0;
	#pulseIdx = 0;
	#bgmActive = false;
	#unlockHandler: (() => void) | null = null;

	#ensureCtx(): AudioContext | null {
		if (typeof window === "undefined") return null;
		if (!this.#ctx) {
			const AudioCtor =
				window.AudioContext ??
				(window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
			if (!AudioCtor) return null;
			try {
				const ctx = new AudioCtor();
				const bgmFilter = ctx.createBiquadFilter();
				bgmFilter.type = "lowpass";
				bgmFilter.frequency.value = 660;
				bgmFilter.Q.value = 0.6;

				const bgmMaster = ctx.createGain();
				bgmMaster.gain.value = 0.0001;
				bgmFilter.connect(bgmMaster);
				bgmMaster.connect(ctx.destination);

				const foleyMaster = ctx.createGain();
				foleyMaster.gain.value = 0.42;
				foleyMaster.connect(ctx.destination);

				// Pre-bake a short 120ms white-noise buffer for keystroke & whoosh foley.
				const sampleRate = ctx.sampleRate;
				const len = Math.floor(sampleRate * 0.12);
				const buf = ctx.createBuffer(1, len, sampleRate);
				const data = buf.getChannelData(0);
				for (let i = 0; i < len; i++) {
					data[i] = Math.random() * 2 - 1;
				}

				this.#ctx = ctx;
				this.#bgmFilter = bgmFilter;
				this.#bgmMaster = bgmMaster;
				this.#foleyMaster = foleyMaster;
				this.#noiseBuf = buf;
			} catch {
				return null;
			}
		}
		if (this.#suspendTimer !== null) {
			window.clearTimeout(this.#suspendTimer);
			this.#suspendTimer = null;
		}
		if (this.#ctx.state === "suspended") {
			void this.#ctx.resume().catch(() => {});
			this.#attachUnlock();
		}
		return this.#ctx;
	}

	#attachUnlock(): void {
		if (this.#unlockHandler || typeof window === "undefined") return;
		const unlock = (): void => {
			if (this.#ctx && this.#ctx.state === "suspended") {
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

	setScene(scene: MockHeroScene): void {
		if (this.#scene === scene) return;
		this.#scene = scene;
		this.#chordIdx = 0;
		this.#pulseIdx = 0;
		if (!this.#bgmActive || !this.#ctx || !this.#bgmFilter) return;
		const score = SCENE_SCORE[scene];
		const now = this.#ctx.currentTime;
		this.#bgmFilter.frequency.cancelScheduledValues(now);
		this.#bgmFilter.frequency.setTargetAtTime(score.cutoffHz, now, 0.35);
		// Immediately voice the new act's chord so the musical shift tracks the cut.
		this.#playChord();
		this.#syncPulse();
	}

	startBgm(): void {
		if (this.#bgmActive || !soundEnabled()) return;
		const ctx = this.#ensureCtx();
		if (!ctx || !this.#bgmMaster || !this.#bgmFilter) return;
		this.#bgmActive = true;
		const now = ctx.currentTime;
		this.#bgmFilter.frequency.setTargetAtTime(SCENE_SCORE[this.#scene].cutoffHz, now, 0.2);
		this.#bgmMaster.gain.cancelScheduledValues(now);
		this.#bgmMaster.gain.setTargetAtTime(0.036, now, 0.45);
		this.#playChord();
		this.#syncPulse();
		this.#bgmTimer = window.setInterval(() => this.#playChord(), 3600);
	}

	stopBgm(): void {
		if (!this.#bgmActive) return;
		this.#bgmActive = false;
		if (this.#bgmTimer !== null) {
			window.clearInterval(this.#bgmTimer);
			this.#bgmTimer = null;
		}
		if (this.#pulseTimer !== null) {
			window.clearInterval(this.#pulseTimer);
			this.#pulseTimer = null;
		}
		if (this.#ctx && this.#bgmMaster) {
			const now = this.#ctx.currentTime;
			this.#bgmMaster.gain.cancelScheduledValues(now);
			this.#bgmMaster.gain.setTargetAtTime(0.0001, now, 0.16);
			if (this.#suspendTimer !== null) window.clearTimeout(this.#suspendTimer);
			this.#suspendTimer = window.setTimeout(() => {
				this.#suspendTimer = null;
				if (!this.#bgmActive && this.#ctx && this.#ctx.state === "running") {
					void this.#ctx.suspend().catch(() => {});
				}
			}, 260);
		}
	}

	#syncPulse(): void {
		if (this.#pulseTimer !== null) {
			window.clearInterval(this.#pulseTimer);
			this.#pulseTimer = null;
		}
		const pulseNotes = SCENE_SCORE[this.#scene].pulse;
		if (!this.#bgmActive || !pulseNotes || pulseNotes.length === 0) return;
		this.#pulseTimer = window.setInterval(() => {
			if (!this.#bgmActive || !this.#ctx || !this.#bgmFilter || this.#ctx.state !== "running") return;
			const notes = SCENE_SCORE[this.#scene].pulse;
			if (!notes || notes.length === 0) return;
			const freq = notes[this.#pulseIdx % notes.length]!;
			this.#pulseIdx += 1;
			const now = this.#ctx.currentTime;
			const osc = this.#ctx.createOscillator();
			const gain = this.#ctx.createGain();
			osc.type = "sine";
			osc.frequency.setValueAtTime(freq, now);
			gain.gain.setValueAtTime(0.0001, now);
			gain.gain.linearRampToValueAtTime(0.11, now + 0.014);
			gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.24);
			osc.connect(gain);
			gain.connect(this.#bgmFilter);
			osc.start(now);
			osc.stop(now + 0.26);
		}, 640);
	}

	#playChord(): void {
		if (!this.#bgmActive || !this.#ctx || !this.#bgmFilter || this.#ctx.state !== "running") return;
		const ctx = this.#ctx;
		const score = SCENE_SCORE[this.#scene];
		const notes = score.chords[this.#chordIdx % score.chords.length]!;
		this.#chordIdx += 1;
		const now = ctx.currentTime;
		const duration = 3.9;

		for (let i = 0; i < notes.length; i++) {
			const osc = ctx.createOscillator();
			const gain = ctx.createGain();
			osc.type = i === 0 ? "triangle" : "sine";
			osc.frequency.setValueAtTime(notes[i]!, now);
			const peak = i === 0 ? 0.21 : 0.12;
			gain.gain.setValueAtTime(0.0001, now);
			gain.gain.linearRampToValueAtTime(peak, now + 0.72 + i * 0.07);
			gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
			osc.connect(gain);
			gain.connect(this.#bgmFilter);
			osc.start(now + i * 0.055);
			osc.stop(now + duration + 0.05);
		}
	}

	/** Crisp mechanical keystroke foley ("哒哒哒") with natural pitch/velocity jitter. */
	playKeystroke(): void {
		if (!soundEnabled()) return;
		const ctx = this.#ensureCtx();
		if (!ctx || !this.#foleyMaster || !this.#noiseBuf || ctx.state !== "running") return;
		const now = ctx.currentTime;
		const jitter = 0.92 + Math.random() * 0.16;
		const vel = 0.78 + Math.random() * 0.28;

		// 1) Tactile click transient (bandpass noise burst, ~14ms)
		const noise = ctx.createBufferSource();
		noise.buffer = this.#noiseBuf;
		const bp = ctx.createBiquadFilter();
		bp.type = "bandpass";
		bp.frequency.setValueAtTime(2400 * jitter, now);
		bp.Q.value = 1.9;
		const nGain = ctx.createGain();
		nGain.gain.setValueAtTime(0.0001, now);
		nGain.gain.linearRampToValueAtTime(0.26 * vel, now + 0.002);
		nGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.018);
		noise.connect(bp);
		bp.connect(nGain);
		nGain.connect(this.#foleyMaster);
		noise.start(now);
		noise.stop(now + 0.022);

		// 2) Woody keycap body thock (~240Hz → 110Hz drop)
		const thock = ctx.createOscillator();
		const tGain = ctx.createGain();
		thock.type = "triangle";
		thock.frequency.setValueAtTime(250 * jitter, now);
		thock.frequency.exponentialRampToValueAtTime(105 * jitter, now + 0.026);
		tGain.gain.setValueAtTime(0.0001, now);
		tGain.gain.linearRampToValueAtTime(0.16 * vel, now + 0.003);
		tGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.03);
		thock.connect(tGain);
		tGain.connect(this.#foleyMaster);
		thock.start(now);
		thock.stop(now + 0.034);
	}

	/** Crisp, whisper-soft mouse/trackpad click for the virtual pointer. */
	playPointerClick(): void {
		if (!soundEnabled()) return;
		const ctx = this.#ensureCtx();
		if (!ctx || !this.#foleyMaster || !this.#noiseBuf || ctx.state !== "running") return;
		const now = ctx.currentTime;

		const noise = ctx.createBufferSource();
		noise.buffer = this.#noiseBuf;
		const hp = ctx.createBiquadFilter();
		hp.type = "highpass";
		hp.frequency.setValueAtTime(2400, now);
		const nGain = ctx.createGain();
		nGain.gain.setValueAtTime(0.0001, now);
		nGain.gain.linearRampToValueAtTime(0.16, now + 0.0015);
		nGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.014);
		noise.connect(hp);
		hp.connect(nGain);
		nGain.connect(this.#foleyMaster);
		noise.start(now);
		noise.stop(now + 0.018);

		const snap = ctx.createOscillator();
		const sGain = ctx.createGain();
		snap.type = "sine";
		snap.frequency.setValueAtTime(1650, now);
		snap.frequency.exponentialRampToValueAtTime(520, now + 0.016);
		sGain.gain.setValueAtTime(0.0001, now);
		sGain.gain.linearRampToValueAtTime(0.11, now + 0.002);
		sGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.018);
		snap.connect(sGain);
		sGain.connect(this.#foleyMaster);
		snap.start(now);
		snap.stop(now + 0.022);
	}

	/** Enter thump + airy glide whoosh when the welcome composer docks & sends. */
	playSendWhoosh(): void {
		if (!soundEnabled()) return;
		const ctx = this.#ensureCtx();
		if (!ctx || !this.#foleyMaster || !this.#noiseBuf || ctx.state !== "running") return;
		const now = ctx.currentTime;

		// Soft enter-key thump
		const thump = ctx.createOscillator();
		const tGain = ctx.createGain();
		thump.type = "sine";
		thump.frequency.setValueAtTime(190, now);
		thump.frequency.exponentialRampToValueAtTime(86, now + 0.055);
		tGain.gain.setValueAtTime(0.0001, now);
		tGain.gain.linearRampToValueAtTime(0.22, now + 0.005);
		tGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.07);
		thump.connect(tGain);
		tGain.connect(this.#foleyMaster);
		thump.start(now);
		thump.stop(now + 0.08);

		// Gentle airy whoosh sweeping downwards as the composer glides to the dock
		const noise = ctx.createBufferSource();
		noise.buffer = this.#noiseBuf;
		const filt = ctx.createBiquadFilter();
		filt.type = "bandpass";
		filt.frequency.setValueAtTime(980, now + 0.02);
		filt.frequency.exponentialRampToValueAtTime(340, now + 0.28);
		filt.Q.value = 1.4;
		const wGain = ctx.createGain();
		wGain.gain.setValueAtTime(0.0001, now + 0.02);
		wGain.gain.linearRampToValueAtTime(0.12, now + 0.08);
		wGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.28);
		noise.connect(filt);
		filt.connect(wGain);
		wGain.connect(this.#foleyMaster);
		noise.start(now + 0.02);
		noise.stop(now + 0.3);
	}

	/** Delicate ascending glass-tick as each staggered activity row appears. */
	playStepTick(stepIndex: number): void {
		if (!soundEnabled()) return;
		const ctx = this.#ensureCtx();
		if (!ctx || !this.#foleyMaster || ctx.state !== "running") return;
		const now = ctx.currentTime;
		const pitches = [523.25, 587.33, 659.25, 783.99];
		const freq = pitches[stepIndex % pitches.length]!;
		const osc = ctx.createOscillator();
		const gain = ctx.createGain();
		osc.type = "sine";
		osc.frequency.setValueAtTime(freq, now);
		gain.gain.setValueAtTime(0.0001, now);
		gain.gain.linearRampToValueAtTime(0.08, now + 0.008);
		gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.085);
		osc.connect(gain);
		gain.connect(this.#foleyMaster);
		osc.start(now);
		osc.stop(now + 0.095);
	}

	/** Soft liquid-glass morph cue when the avatar island expands or switches pod. */
	playGlassMorph(scene: MockHeroScene): void {
		if (!soundEnabled()) return;
		const ctx = this.#ensureCtx();
		if (!ctx || !this.#foleyMaster || ctx.state !== "running") return;
		const now = ctx.currentTime;

		if (scene === "approval") {
			// Restrained warm double-pulse for risk review
			for (let i = 0; i < 2; i++) {
				const t0 = now + i * 0.14;
				const osc = ctx.createOscillator();
				const gain = ctx.createGain();
				osc.type = "triangle";
				osc.frequency.setValueAtTime(i === 0 ? 392 : 349.23, t0);
				gain.gain.setValueAtTime(0.0001, t0);
				gain.gain.linearRampToValueAtTime(0.11, t0 + 0.015);
				gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.12);
				osc.connect(gain);
				gain.connect(this.#foleyMaster);
				osc.start(t0);
				osc.stop(t0 + 0.13);
			}
			return;
		}

		// Soft harmonic slide for expand / morph / collapse
		const osc = ctx.createOscillator();
		const gain = ctx.createGain();
		osc.type = "sine";
		const startFreq = scene === "reply" ? 520 : scene === "goal" ? 440 : 360;
		const endFreq = scene === "reply" ? 330 : scene === "goal" ? 587 : 523;
		osc.frequency.setValueAtTime(startFreq, now);
		osc.frequency.exponentialRampToValueAtTime(endFreq, now + 0.14);
		gain.gain.setValueAtTime(0.0001, now);
		gain.gain.linearRampToValueAtTime(0.085, now + 0.02);
		gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.18);
		osc.connect(gain);
		gain.connect(this.#foleyMaster);
		osc.start(now);
		osc.stop(now + 0.2);
	}

	/** Whisper-soft tick paced gently during assistant streaming output. */
	playStreamTick(): void {
		if (!soundEnabled()) return;
		const ctx = this.#ensureCtx();
		if (!ctx || !this.#foleyMaster || ctx.state !== "running") return;
		const now = ctx.currentTime;
		const osc = ctx.createOscillator();
		const gain = ctx.createGain();
		osc.type = "sine";
		osc.frequency.setValueAtTime(880 + Math.random() * 240, now);
		gain.gain.setValueAtTime(0.0001, now);
		gain.gain.linearRampToValueAtTime(0.026, now + 0.004);
		gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.024);
		osc.connect(gain);
		gain.connect(this.#foleyMaster);
		osc.start(now);
		osc.stop(now + 0.028);
	}

	/** Luminous 4-note resolving shimmer synced with the closing visual flourish. */
	playReplySettle(): void {
		if (!soundEnabled()) return;
		const ctx = this.#ensureCtx();
		if (!ctx || !this.#foleyMaster || ctx.state !== "running") return;
		const now = ctx.currentTime;
		const notes = [523.25, 659.25, 783.99, 1046.5];
		notes.forEach((freq, i) => {
			const t0 = now + i * 0.085;
			const osc = ctx.createOscillator();
			const gain = ctx.createGain();
			osc.type = "sine";
			osc.frequency.setValueAtTime(freq, t0);
			gain.gain.setValueAtTime(0.0001, t0);
			gain.gain.linearRampToValueAtTime(i === 3 ? 0.075 : 0.09, t0 + 0.018);
			gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.42);
			osc.connect(gain);
			gain.connect(this.#foleyMaster!);
			osc.start(t0);
			osc.stop(t0 + 0.45);
		});
	}
}

export const heroAudio = new HeroAudioEngine();
