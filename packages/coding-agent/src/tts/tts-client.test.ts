import { afterEach, describe, expect, it, vi } from "bun:test";
import { logger } from "@musepi/pi-utils";
import type { RefCountedWorkerHandle } from "../subprocess/worker-client";
import { TtsClient } from "./tts-client";
import type { TtsProgressEvent, TtsWorkerInbound, TtsWorkerOutbound } from "./tts-protocol";

/**
 * Client-side failure-visibility contract: when the worker reports a synthesis
 * error, the client must (1) settle the request (`null` — callers treat it as
 * "no audio"), (2) push an `error` progress event so settings-page listeners
 * can surface it, and (3) log at warn level with the worker's error text. The
 * pre-fix code logged at debug only, which is why the melotts-zh synthesis
 * failure reached the GUI as unexplained silence.
 */
function createErrorWorker(
	errorText: string,
	channel: "message" | "worker" = "message",
): RefCountedWorkerHandle<TtsWorkerInbound, TtsWorkerOutbound> {
	let messageHandler: ((message: TtsWorkerOutbound) => void) | null = null;
	let errorHandler: ((error: Error) => void) | null = null;
	return {
		send(message: TtsWorkerInbound) {
			queueMicrotask(() => {
				if (message.type === "ping") return;
				if (channel === "worker") errorHandler?.(new Error(errorText));
				else messageHandler?.({ type: "error", id: message.id, error: errorText });
			});
		},
		onMessage(handler: (message: TtsWorkerOutbound) => void) {
			messageHandler = handler;
			return () => {
				messageHandler = null;
			};
		},
		onError(handler: (error: Error) => void) {
			errorHandler = handler;
			return () => {
				errorHandler = null;
			};
		},
		async terminate() {
			messageHandler = null;
			errorHandler = null;
		},
		ref() {},
		unref() {},
	};
}

describe("TtsClient worker-error visibility", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("settles null, emits an error progress event, and warns with the worker error text", async () => {
		const client = new TtsClient(() => createErrorWorker("The argument object should have a field sid"));
		const progress: TtsProgressEvent[] = [];
		client.onProgress(e => progress.push(e));
		const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});

		const audio = await client.synthesize("melotts-zh", "你好");

		expect(audio).toBeNull();
		expect(progress.some(e => e.modelKey === "melotts-zh" && e.status === "error")).toBe(true);
		expect(warn).toHaveBeenCalled();
		const warnArgs = warn.mock.calls[0];
		expect(JSON.stringify(warnArgs?.[1])).toContain("The argument object should have a field sid");
		await client.terminate();
	});

	it("delivers the worker's error text through the synthesize onError hook (RPC layers surface it)", async () => {
		// Contract: tts.synthesize daemon route forwards the text to the GUI so a
		// failure reads as "模型未下载/合成失败 + 原因" instead of silent nothing.
		const client = new TtsClient(() => createErrorWorker("Failed to download model.onnx: HTTP 404"));
		const errors: string[] = [];
		const audio = await client.synthesize("melotts-zh", "你好", { onError: message => errors.push(message) });
		expect(audio).toBeNull();
		expect(errors).toEqual(["Failed to download model.onnx: HTTP 404"]);
		await client.terminate();
	});

	it("delivers the worker's error text through the download onError hook", async () => {
		const client = new TtsClient(() => createErrorWorker("OfflineTts.createAsync rejected the model config"));
		const errors: string[] = [];
		const ok = await client.downloadModel("melotts-zh", { onError: message => errors.push(message) });
		expect(ok).toBe(false);
		expect(errors).toEqual(["OfflineTts.createAsync rejected the model config"]);
		await client.terminate();
	});

	it("forwards a worker-process failure to a pending download", async () => {
		const client = new TtsClient(() => createErrorWorker("tts subprocess exited", "worker"));
		const errors: string[] = [];
		const ok = await client.downloadModel("melotts-zh", { onError: message => errors.push(message) });
		expect(ok).toBe(false);
		expect(errors).toEqual(["tts subprocess exited"]);
		await client.terminate();
	});

	it("fails a streaming session's chunk iterator when the worker errors mid-stream", async () => {
		const client = new TtsClient(() => createErrorWorker("sherpa TTS synthesis returned no audio samples"));
		const stream = client.synthesizeStream("melotts-zh");
		stream.push("你好");
		stream.end();
		await expect(stream.chunks.next()).rejects.toThrow("no audio samples");
		await client.terminate();
	});

	it("keeps the worker alive after a recoverable request error and forwards speed", async () => {
		const received: TtsWorkerInbound[] = [];
		let terminated = 0;
		let call = 0;
		let messageHandler: ((message: TtsWorkerOutbound) => void) | null = null;
		const client = new TtsClient(() => ({
			send(message: TtsWorkerInbound) {
				received.push(message);
				queueMicrotask(() => {
					if (message.type !== "synthesize") return;
					call += 1;
					if (call === 1) {
						messageHandler?.({ type: "error", id: message.id, error: "empty segment" });
					} else {
						messageHandler?.({
							type: "audio",
							id: message.id,
							pcm: new Float32Array([0.1, 0.2]),
							sampleRate: 24_000,
						});
					}
				});
			},
			onMessage(handler) {
				messageHandler = handler;
				return () => {
					messageHandler = null;
				};
			},
			onError() {
				return () => {};
			},
			async terminate() {
				terminated += 1;
			},
			ref() {},
			unref() {},
		}));

		const first = await client.synthesize("kokoro-zh", "bad", { speed: 1.25 });
		expect(first).toBeNull();
		expect(terminated).toBe(0);

		const second = await client.synthesize("kokoro-zh", "你好", { voice: "zf_002", speed: 0.85 });
		expect(second?.sampleRate).toBe(24_000);
		expect(terminated).toBe(0);
		expect(received[0]).toMatchObject({ type: "synthesize", modelKey: "kokoro-zh", speed: 1.25 });
		expect(received[1]).toMatchObject({ type: "synthesize", modelKey: "kokoro-zh", voice: "zf_002", speed: 0.85 });

		const stream = client.synthesizeStream("kokoro-zh", { voice: "zm_009", speed: 1.1 });
		expect(received[2]).toMatchObject({
			type: "stream-start",
			modelKey: "kokoro-zh",
			voice: "zm_009",
			speed: 1.1,
		});
		stream.end();
		await client.terminate();
		expect(terminated).toBe(1);
	});

	it("terminates an idle worker after idleTimeoutMs", async () => {
		let terminated = 0;
		let messageHandler: ((message: TtsWorkerOutbound) => void) | null = null;
		const client = new TtsClient(
			() => ({
				send(message: TtsWorkerInbound) {
					queueMicrotask(() => {
						if (message.type === "synthesize") {
							messageHandler?.({
								type: "audio",
								id: message.id,
								pcm: new Float32Array([0.1]),
								sampleRate: 24_000,
							});
						}
					});
				},
				onMessage(handler) {
					messageHandler = handler;
					return () => {
						messageHandler = null;
					};
				},
				onError() {
					return () => {};
				},
				async terminate() {
					terminated += 1;
				},
				ref() {},
				unref() {},
			}),
			{ idleTimeoutMs: 25 },
		);

		const audio = await client.synthesize("kokoro-zh", "hi");
		expect(audio?.sampleRate).toBe(24_000);
		expect(terminated).toBe(0);
		await Bun.sleep(60);
		expect(terminated).toBe(1);
	});
});
