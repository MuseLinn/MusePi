import { describe, expect, it } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { SttTransport, SttWorkerOutbound } from "./asr-protocol";
import { buildSherpaOfflineConfig, ensureSherpaModelFiles, qwen3Language } from "./asr-worker";
import { getSttModelSpec, sherpaSttRequiredFiles } from "./models";

function createTransport(sent: SttWorkerOutbound[] = []): SttTransport {
	return {
		send: message => sent.push(message),
		onMessage: () => () => {},
	};
}

describe("Qwen3-ASR registry manifests", () => {
	it("declares the 6 required files for qwen3-0.6b", () => {
		const spec = getSttModelSpec("qwen3-0.6b");
		if (spec?.engine !== "sherpa" || spec.modelType !== "qwen3_asr") {
			throw new Error("qwen3-0.6b must be a sherpa qwen3_asr tier");
		}
		expect(spec.repo).toBe("csukuangfj2/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25");
		expect(sherpaSttRequiredFiles(spec)).toEqual([
			"conv_frontend.onnx",
			"encoder.int8.onnx",
			"decoder.int8.onnx",
			"tokenizer/vocab.json",
			"tokenizer/merges.txt",
			"tokenizer/tokenizer_config.json",
		]);
	});

	it("declares the 7 required files (including external .data shard) for qwen3-1.7b", () => {
		const spec = getSttModelSpec("qwen3-1.7b");
		if (spec?.engine !== "sherpa" || spec.modelType !== "qwen3_asr") {
			throw new Error("qwen3-1.7b must be a sherpa qwen3_asr tier");
		}
		expect(spec.repo).toBe("chinayin/sherpa-onnx-qwen3-asr-1.7B-int8");
		expect(sherpaSttRequiredFiles(spec)).toEqual([
			"conv_frontend.onnx",
			"encoder.int8.onnx",
			"decoder.int8.onnx",
			"tokenizer/vocab.json",
			"tokenizer/merges.txt",
			"tokenizer/tokenizer_config.json",
			"decoder.int8.onnx.data",
		]);
	});
});

describe("qwen3Language", () => {
	it("maps BCP-47 hints to sherpa-onnx Qwen3-ASR language names and preserves auto-detect", () => {
		expect(qwen3Language(undefined)).toBeUndefined();
		expect(qwen3Language("")).toBeUndefined();
		expect(qwen3Language("auto")).toBeUndefined();
		expect(qwen3Language("zh")).toBe("Chinese");
		expect(qwen3Language("zh-CN")).toBe("Chinese");
		expect(qwen3Language("yue")).toBe("Cantonese");
		expect(qwen3Language("en-US")).toBe("English");
		expect(qwen3Language("ja")).toBe("Japanese");
		expect(qwen3Language("unknown-lang")).toBeUndefined();
	});
});

describe("buildSherpaOfflineConfig", () => {
	it("populates every required Qwen3-ASR field with empty tokens and modelType", () => {
		const spec = getSttModelSpec("qwen3-0.6b");
		if (spec?.engine !== "sherpa" || spec.modelType !== "qwen3_asr") {
			throw new Error("qwen3-0.6b must be a sherpa qwen3_asr tier");
		}
		const config = buildSherpaOfflineConfig(
			spec,
			{
				convFrontend: "/m/conv_frontend.onnx",
				encoder: "/m/encoder.int8.onnx",
				decoder: "/m/decoder.int8.onnx",
				tokenizer: "/m/tokenizer",
			},
			4,
		);
		expect(config).toEqual({
			featConfig: { sampleRate: 16_000, featureDim: 80 },
			modelConfig: {
				qwen3Asr: {
					convFrontend: "/m/conv_frontend.onnx",
					encoder: "/m/encoder.int8.onnx",
					decoder: "/m/decoder.int8.onnx",
					tokenizer: "/m/tokenizer",
					hotwords: "",
					maxTotalLen: 1024,
					maxNewTokens: 256,
					temperature: 1e-6,
					topP: 0.8,
					seed: 42,
				},
				tokens: "",
				modelType: "",
				numThreads: 4,
				provider: "cpu",
				debug: 0,
			},
			decodingMethod: "greedy_search",
		});
	});
});

describe("ensureSherpaModelFiles for Qwen3-ASR", () => {
	for (const modelKey of ["qwen3-0.6b", "qwen3-1.7b"] as const) {
		it(`downloads ${modelKey} files with tokenizer subdir, bounded parallelism, and per-file progress`, async () => {
			const spec = getSttModelSpec(modelKey);
			if (spec?.engine !== "sherpa" || spec.modelType !== "qwen3_asr") {
				throw new Error(`${modelKey} must be a sherpa qwen3_asr tier`);
			}
			const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), `musepi-stt-${modelKey}-`));
			const sent: SttWorkerOutbound[] = [];
			const downloaded: string[] = [];
			let active = 0;
			let maxActive = 0;
			try {
				const files = await ensureSherpaModelFiles(spec, modelKey, createTransport(sent), "req-1", {
					cacheDir,
					concurrency: 3,
					downloadFile: async (_repo, filename, dest, key, transport, reqId) => {
						active += 1;
						maxActive = Math.max(maxActive, active);
						downloaded.push(filename);
						await Bun.sleep(5);
						await Bun.write(dest, filename);
						transport.send({
							type: "progress",
							id: reqId,
							event: { modelKey: key, status: "progress", file: filename, loaded: 100, total: 100 },
						});
						active -= 1;
					},
				});
				const required = sherpaSttRequiredFiles(spec);
				expect([...downloaded].sort()).toEqual([...required].sort());
				expect(maxActive).toBeGreaterThan(1);
				expect(maxActive).toBeLessThanOrEqual(3);
				expect(files.tokenizer).toBe(path.join(cacheDir, ...spec.repo.split("/"), "tokenizer"));
				expect(files.convFrontend).toBe(path.join(cacheDir, ...spec.repo.split("/"), "conv_frontend.onnx"));
				const progressFiles = sent
					.filter(msg => msg.type === "progress")
					.map(msg => (msg.type === "progress" ? msg.event.file : undefined));
				expect(progressFiles.sort()).toEqual([...required].sort());
			} finally {
				await fs.rm(cacheDir, { recursive: true, force: true });
			}
		});
	}
});
