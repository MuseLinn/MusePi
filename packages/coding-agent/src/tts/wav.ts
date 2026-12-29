const WAV_HEADER_BYTES = 44;
const PCM16_FORMAT = 1;
const BITS_PER_SAMPLE = 16;
const INT16_MAX = 32_767;
const INT16_MIN = -32_768;

/**
 * Assemble a mono PCM16 WAV byte buffer from Float32 PCM samples (the shape
 * transformers.js `RawAudio` emits: normalized [-1, 1] amplitudes plus a sample
 * rate). No external encoder is involved — we write a canonical 44-byte RIFF/
 * WAVE header followed by little-endian signed 16-bit samples. Samples are
 * clamped before quantization so out-of-range float values do not wrap.
 */
export function encodeWav(samples: Float32Array, sampleRate: number): Uint8Array {
	const channels = 1;
	const byteRate = sampleRate * channels * (BITS_PER_SAMPLE / 8);
	const blockAlign = channels * (BITS_PER_SAMPLE / 8);
	const dataBytes = samples.length * (BITS_PER_SAMPLE / 8);
	const buffer = new ArrayBuffer(WAV_HEADER_BYTES + dataBytes);
	const view = new DataView(buffer);

	// RIFF chunk descriptor
	writeAscii(view, 0, "RIFF");
	view.setUint32(4, WAV_HEADER_BYTES - 8 + dataBytes, true); // file size minus the first 8 bytes
	writeAscii(view, 8, "WAVE");

	// fmt sub-chunk
	writeAscii(view, 12, "fmt ");
	view.setUint32(16, 16, true); // PCM fmt chunk size
	view.setUint16(20, PCM16_FORMAT, true);
	view.setUint16(22, channels, true);
	view.setUint32(24, sampleRate, true);
	view.setUint32(28, byteRate, true);
	view.setUint16(32, blockAlign, true);
	view.setUint16(34, BITS_PER_SAMPLE, true);

	// data sub-chunk
	writeAscii(view, 36, "data");
	view.setUint32(40, dataBytes, true);

	let offset = WAV_HEADER_BYTES;
	for (let i = 0; i < samples.length; i += 1) {
		const sample = samples[i]!;
		const clamped = sample > 1 ? 1 : sample < -1 ? -1 : sample;
		const quantized =
			clamped < 0
				? Math.max(INT16_MIN, Math.round(clamped * -INT16_MIN))
				: Math.min(INT16_MAX, Math.round(clamped * INT16_MAX));
		view.setInt16(offset, quantized, true);
		offset += 2;
	}

	return new Uint8Array(buffer);
}

/**
 * Decode a RIFF/WAVE PCM16 buffer into normalized mono Float32 PCM samples
 * (`[-1, 1]`) and its sample rate. Scans subchunks cleanly so WAV files with
 * extra metadata chunks (e.g. `LIST`, `JUNK`, `bext`) are accepted. Returns
 * `null` for non-WAV, compressed, or non-16-bit payloads.
 */
export function decodeWav(bytes: Uint8Array): { pcm: Float32Array; sampleRate: number } | null {
	if (bytes.byteLength < WAV_HEADER_BYTES) return null;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const readTag = (offset: number): string =>
		String.fromCharCode(bytes[offset]!, bytes[offset + 1]!, bytes[offset + 2]!, bytes[offset + 3]!);
	if (readTag(0) !== "RIFF" || readTag(8) !== "WAVE") return null;

	let audioFormat = 0;
	let numChannels = 0;
	let sampleRate = 0;
	let bitsPerSample = 0;
	let dataOffset = -1;
	let dataSize = 0;

	let offset = 12;
	while (offset + 8 <= bytes.byteLength) {
		const id = readTag(offset);
		const size = view.getUint32(offset + 4, true);
		const payloadStart = offset + 8;
		if (id === "fmt " && size >= 16 && payloadStart + 16 <= bytes.byteLength) {
			audioFormat = view.getUint16(payloadStart, true);
			numChannels = view.getUint16(payloadStart + 2, true);
			sampleRate = view.getUint32(payloadStart + 4, true);
			bitsPerSample = view.getUint16(payloadStart + 14, true);
		} else if (id === "data") {
			dataOffset = payloadStart;
			dataSize = Math.min(size, bytes.byteLength - payloadStart);
			break;
		}
		offset = payloadStart + size + (size % 2);
	}

	if (
		audioFormat !== PCM16_FORMAT ||
		bitsPerSample !== BITS_PER_SAMPLE ||
		numChannels < 1 ||
		sampleRate <= 0 ||
		dataOffset < 0
	) {
		return null;
	}

	const frameBytes = numChannels * 2;
	const numFrames = Math.floor(dataSize / frameBytes);
	const pcm = new Float32Array(numFrames);
	for (let i = 0; i < numFrames; i += 1) {
		const frameBase = dataOffset + i * frameBytes;
		let sum = 0;
		for (let ch = 0; ch < numChannels; ch += 1) {
			sum += view.getInt16(frameBase + ch * 2, true) / 32_768;
		}
		pcm[i] = sum / numChannels;
	}
	return { pcm, sampleRate };
}

/**
 * Quantize mono Float32 PCM (`[-1, 1]`) to little-endian signed 16-bit PCM
 * and return base64 (~8–9× smaller than a JSON float array over RPC).
 */
export function encodePcm16Base64(samples: Float32Array): string {
	const bytes = new Uint8Array(samples.length * 2);
	const view = new DataView(bytes.buffer);
	for (let i = 0; i < samples.length; i += 1) {
		const sample = samples[i]!;
		const clamped = sample > 1 ? 1 : sample < -1 ? -1 : sample;
		const quantized =
			clamped < 0
				? Math.max(INT16_MIN, Math.round(clamped * -INT16_MIN))
				: Math.min(INT16_MAX, Math.round(clamped * INT16_MAX));
		view.setInt16(i * 2, quantized, true);
	}
	return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
}

/**
 * Linear-interpolation resampler for mono Float32 PCM streams (e.g. when a
 * streaming session switches between 24 kHz Kokoro and 44.1 kHz MeloTTS).
 */
export function resampleLinearPcm(input: Float32Array, fromRate: number, toRate: number): Float32Array {
	if (input.length === 0 || fromRate <= 0 || toRate <= 0 || fromRate === toRate) return input;
	const ratio = fromRate / toRate;
	const outLen = Math.max(1, Math.round(input.length / ratio));
	const out = new Float32Array(outLen);
	const last = input.length - 1;
	for (let i = 0; i < outLen; i += 1) {
		const pos = i * ratio;
		const left = Math.min(last, Math.floor(pos));
		const right = Math.min(last, left + 1);
		const frac = pos - left;
		out[i] = input[left]! * (1 - frac) + input[right]! * frac;
	}
	return out;
}

function writeAscii(view: DataView, offset: number, text: string): void {
	for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
}
