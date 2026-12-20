/**
 * Leading/trailing silence trim before ASR decode: frames below a
 * level-relative RMS threshold are cut (with a small padding kept), so
 * the model never spends decode time on room tone and Whisper-style
 * silence hallucinations have less to latch onto. Conservative by
 * design — too-short clips and clips with no frame above threshold are
 * returned untouched, and the threshold scales with the loudest frame
 * so quiet speech is not eaten.
 */

const FRAME_SAMPLES = 160; // 10 ms at 16 kHz
const PAD_FRAMES = 12; // 120 ms kept on each side of the speech span
const MIN_FRAMES = 5;
const ABS_FLOOR = 0.006;
const REL_CEIL = 0.07;

export function trimSilence(audio: Float32Array, sampleRate = 16_000): Float32Array {
	const frame = Math.max(1, Math.round(sampleRate / 100));
	const frameCount = Math.floor(audio.length / frame);
	if (frameCount < MIN_FRAMES) return audio;

	let peak = 0;
	const rms = new Float32Array(frameCount);
	for (let f = 0; f < frameCount; f++) {
		let sum = 0;
		const start = f * frame;
		for (let i = start; i < start + frame; i++) {
			const sample = audio[i] ?? 0;
			sum += sample * sample;
		}
		rms[f] = Math.sqrt(sum / frame);
		if (rms[f] > peak) peak = rms[f];
	}
	const threshold = Math.max(ABS_FLOOR, peak * REL_CEIL);

	let first = -1;
	let last = -1;
	for (let f = 0; f < frameCount; f++) {
		if ((rms[f] ?? 0) > threshold) {
			if (first < 0) first = f;
			last = f;
		}
	}
	if (first < 0) return audio;

	const startFrame = Math.max(0, first - PAD_FRAMES);
	const endFrame = Math.min(frameCount - 1, last + PAD_FRAMES);
	const startSample = startFrame * frame;
	const endSample = Math.min(audio.length, (endFrame + 1) * frame);
	if (startSample <= 0 && endSample >= audio.length) return audio;
	return audio.subarray(startSample, endSample);
}

const TARGET_SPEECH_RMS = 0.11;
const MIN_NORM_RMS = 0.004;
const MAX_NORM_GAIN = 6.0;
const PEAK_LIMIT = 0.95;

/**
 * Gentle soft-AGC for quiet microphones: lifts low-volume speech toward a
 * consistent RMS floor before ASR decoding while leaving normal/loud audio
 * untouched and never amplifying pure room-tone silence.
 */
export function normalizeSpeechLevel(audio: Float32Array): Float32Array {
	if (audio.length === 0) return audio;
	let sumSq = 0;
	let peak = 0;
	for (let i = 0; i < audio.length; i += 1) {
		const v = audio[i] ?? 0;
		sumSq += v * v;
		const abs = Math.abs(v);
		if (abs > peak) peak = abs;
	}
	const currentRms = Math.sqrt(sumSq / audio.length);
	if (currentRms < MIN_NORM_RMS || currentRms >= TARGET_SPEECH_RMS || peak <= 0) {
		return audio;
	}
	const gain = Math.min(MAX_NORM_GAIN, TARGET_SPEECH_RMS / currentRms, PEAK_LIMIT / peak);
	if (gain <= 1.12) return audio;
	const out = new Float32Array(audio.length);
	for (let i = 0; i < audio.length; i += 1) {
		out[i] = Math.max(-1, Math.min(1, (audio[i] ?? 0) * gain));
	}
	return out;
}
