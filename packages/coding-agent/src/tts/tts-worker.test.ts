import { describe, expect, it } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { getTtsLocalModelSpec, sherpaTtsRequiredFiles } from "./models";
import type { TtsTransport, TtsWorkerInbound, TtsWorkerOutbound } from "./tts-protocol";
import { buildSherpaTtsConfig, ensureSherpaTtsFiles, normalizeSherpaTtsText, startTtsWorker } from "./tts-worker";
import { encodePcm16Base64, resampleLinearPcm } from "./wav";

function createTransport(sent: TtsWorkerOutbound[] = []): TtsTransport {
	return {
		send: message => sent.push(message),
		sendAndFlush: async message => {
			sent.push(message);
		},
		onMessage: () => () => {},
	};
}

/**
 * Worker error-channel contract: a failed request must produce an outbound
 * `error` message carrying the failure text — never drop the request silently
 * or die with an unhandled rejection. Unknown model keys are the cheap,
 * native-free failure path (`loadModel` throws before any engine loads), so
 * they pin the contract without dragging a 170 MB ONNX into the test.
 */
function createHarness() {
	const sent: TtsWorkerOutbound[] = [];
	let handler: ((message: TtsWorkerInbound) => void) | null = null;
	const transport = createTransport(sent);
	transport.onMessage = h => {
		handler = h;
		return () => {
			handler = null;
		};
	};
	startTtsWorker(transport);
	return {
		sent,
		send: (message: TtsWorkerInbound) => handler?.(message),
	};
}

async function until(condition: () => boolean, timeoutMs = 2_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!condition()) {
		if (Date.now() > deadline) throw new Error("timed out waiting for worker output");
		await Bun.sleep(5);
	}
}

describe("sherpa TTS file downloads", () => {
	it("downloads every manifest file, including the Chinese rule FSTs", async () => {
		const spec = getTtsLocalModelSpec("melotts-zh");
		if (spec?.engine !== "sherpa") throw new Error("expected the MeloTTS sherpa manifest");
		const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-tts-files-"));
		const downloaded: string[] = [];
		try {
			const files = await ensureSherpaTtsFiles(spec, "melotts-zh", createTransport(), "files", {
				cacheDir,
				downloadFile: async (_repo, filename, dest) => {
					downloaded.push(filename);
					await Bun.write(dest, filename);
				},
			});
			const required = sherpaTtsRequiredFiles(spec);
			expect([...downloaded].sort()).toEqual([...required].sort());
			for (const filename of required) {
				const dest = path.join(cacheDir, ...spec.repo.split("/"), ...filename.split("/"));
				expect((await fs.stat(dest)).size).toBeGreaterThan(0);
			}
			expect(files.ruleFsts?.split(",")).toEqual(
				spec.ruleFsts?.map(filename => path.join(cacheDir, ...spec.repo.split("/"), filename)),
			);
		} finally {
			await fs.rm(cacheDir, { recursive: true, force: true });
		}
	});

	it("downloads kokoro-zh files with bounded parallelism, comma-joined lexicons, and aggregated progress", async () => {
		const spec = getTtsLocalModelSpec("kokoro-zh");
		if (spec?.engine !== "sherpa" || spec.modelType !== "kokoro") {
			throw new Error("expected the Kokoro-zh sherpa manifest");
		}
		const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-tts-kokoro-zh-"));
		const sent: TtsWorkerOutbound[] = [];
		const downloaded: string[] = [];
		let active = 0;
		let maxActive = 0;
		try {
			const files = await ensureSherpaTtsFiles(spec, "kokoro-zh", createTransport(sent), "kz1", {
				cacheDir,
				concurrency: 3,
				downloadFile: async (_repo, filename, dest, _key, _transport, _reqId, onBytes) => {
					active += 1;
					maxActive = Math.max(maxActive, active);
					downloaded.push(filename);
					await Bun.sleep(5);
					await Bun.write(dest, filename);
					onBytes?.(100, 100);
					active -= 1;
				},
			});
			const required = sherpaTtsRequiredFiles(spec);
			expect([...downloaded].sort()).toEqual([...required].sort());
			expect(maxActive).toBeGreaterThan(1);
			expect(maxActive).toBeLessThanOrEqual(3);
			expect(files.voices).toBe(path.join(cacheDir, ...spec.repo.split("/"), "voices.bin"));
			expect(files.dataDir).toBe(path.join(cacheDir, ...spec.repo.split("/"), "espeak-ng-data"));
			expect(files.lexicon.split(",")).toEqual([
				path.join(cacheDir, ...spec.repo.split("/"), "lexicon-us-en.txt"),
				path.join(cacheDir, ...spec.repo.split("/"), "lexicon-zh.txt"),
			]);
			const progressEvents = sent.filter(m => m.type === "progress");
			expect(progressEvents.length).toBe(required.length);
			const last = progressEvents.at(-1);
			if (last?.type === "progress") {
				expect(last.event.loaded).toBe(required.length * 100);
				expect(last.event.total).toBe(required.length * 100);
			}
		} finally {
			await fs.rm(cacheDir, { recursive: true, force: true });
		}
	});

	it("passes external direct URLs for matcha-zh vocoder and builds matcha OfflineTts config", async () => {
		const spec = getTtsLocalModelSpec("matcha-zh");
		if (spec?.engine !== "sherpa" || spec.modelType !== "matcha") {
			throw new Error("expected the Matcha-zh sherpa manifest");
		}
		const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-tts-matcha-zh-"));
		const directUrlsSeen = new Map<string, readonly string[] | undefined>();
		try {
			const files = await ensureSherpaTtsFiles(spec, "matcha-zh", createTransport(), "mz1", {
				cacheDir,
				downloadFile: async (_repo, filename, dest, _k, _t, _id, _onBytes, directUrls) => {
					directUrlsSeen.set(filename, directUrls);
					await Bun.write(dest, filename);
				},
			});
			expect(directUrlsSeen.get("vocos-16khz-univ.onnx")?.length).toBeGreaterThanOrEqual(2);
			expect(directUrlsSeen.get("model-steps-3.onnx")).toBeUndefined();
			const cfg = buildSherpaTtsConfig(spec, files, 4, "cpu");
			expect(cfg.model.matcha?.acousticModel).toBe(files.acousticModel);
			expect(cfg.model.matcha?.vocoder).toBe(files.vocoder);
			expect(cfg.model.numThreads).toBe(4);
			expect(cfg.model.provider).toBe("cpu");
		} finally {
			await fs.rm(cacheDir, { recursive: true, force: true });
		}
	});
});

describe("wav helpers", () => {
	it("encodes Float32 PCM as clamped little-endian PCM16 base64", () => {
		const b64 = encodePcm16Base64(new Float32Array([0, 1, -1, 2, -2]));
		const buf = Buffer.from(b64, "base64");
		expect(buf.byteLength).toBe(10);
		expect(buf.readInt16LE(0)).toBe(0);
		expect(buf.readInt16LE(2)).toBe(32_767);
		expect(buf.readInt16LE(4)).toBe(-32_768);
		expect(buf.readInt16LE(6)).toBe(32_767);
		expect(buf.readInt16LE(8)).toBe(-32_768);
	});

	it("resamples mono PCM between 24 kHz and 44.1 kHz", () => {
		const src = new Float32Array(240).fill(0.5);
		expect(resampleLinearPcm(src, 24_000, 24_000)).toBe(src);
		const up = resampleLinearPcm(src, 24_000, 44_100);
		expect(up.length).toBe(441);
		expect(Math.abs(up[100]! - 0.5)).toBeLessThan(1e-5);
	});
});

describe("tts worker error channel", () => {
	it("answers a streaming session for an unknown model with an error message, not silence", async () => {
		const { sent, send } = createHarness();
		send({ type: "stream-start", id: "s1", modelKey: "bogus" as never });
		await until(() => sent.some(m => m.type === "error" && m.id === "s1"));
		const error = sent.find(m => m.type === "error" && m.id === "s1");
		if (error?.type !== "error") throw new Error("expected error message");
		expect(error.error).toContain("Unknown local TTS model");
		// No audio may accompany the failure.
		expect(sent.some(m => m.type === "audio-chunk" && m.id === "s1")).toBe(false);
		expect(sent.some(m => m.type === "stream-done" && m.id === "s1")).toBe(false);
	});

	it("answers an unknown-model download with an error message", async () => {
		const { sent, send } = createHarness();
		send({ type: "download", id: "r2", modelKey: "bogus" as never });
		await until(() => sent.some(m => m.type === "error" && m.id === "r2"));
		const error = sent.find(m => m.type === "error" && m.id === "r2");
		if (error?.type !== "error") throw new Error("expected error message");
		expect(error.error).toContain("Unknown local TTS model");
		expect(sent.some(m => m.type === "downloaded" && m.id === "r2")).toBe(false);
	});

	it("normalizes semicolons and prose dashes to commas while preserving math and ranges", () => {
		expect(normalizeSherpaTtsText("不会被朗读；下一句")).toBe("不会被朗读，下一句");
		expect(normalizeSherpaTtsText("first clause; second clause")).toBe("first clause， second clause");
		expect(normalizeSherpaTtsText("做一个可拖动的杠杆交互演示 — 先按规范确认设计要点")).toBe(
			"做一个可拖动的杠杆交互演示，先按规范确认设计要点",
		);
		expect(normalizeSherpaTtsText("核心概念——实时交互。")).toBe("核心概念，实时交互。");
		expect(normalizeSherpaTtsText("结论 - 先验证再发布。")).toBe("结论，先验证再发布。");
		expect(normalizeSherpaTtsText("3 - 2 = 1, 10–20 ms, foo-bar")).toBe("3 - 2 = 1, 10–20 ms, foo-bar");
	});

	it("pongs pings (worker liveness contract)", async () => {
		const { sent, send } = createHarness();
		send({ type: "ping", id: "p1" });
		await until(() => sent.some(m => m.type === "pong" && m.id === "p1"));
	});
});
