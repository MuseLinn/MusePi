import * as fs from "node:fs/promises";
import { createRequire } from "node:module";
import * as path from "node:path";
import type { ProgressInfo, RawAudio } from "@huggingface/transformers";
import { ensureRuntimeInstalled, getTinyModelsCacheDir, resolveRuntimeModule } from "@musepi/pi-utils";
import {
	getSherpaVersionSpec,
	installSherpaRuntime,
	type SherpaOfflineTts,
	type SherpaRuntime,
} from "../stt/sherpa-runtime";
import {
	errorMessage,
	errorText,
	installSharpStubResolver,
	MemoizedRuntime,
	replayCachedReady,
	sendLog,
	sendProgress,
	TRANSFORMERS_PACKAGE,
} from "../subprocess/worker-runtime";
import { resolveTinyModelDevicePreference, type TinyModelDevice, tinyModelDeviceLoadOrder } from "../tiny/device";
import { resolveTinyModelDtypeOverride, type TinyModelDtype } from "../tiny/dtype";
import { fetchHubFile, preferredHubOrigin } from "../tiny/hub-mirrors";
import {
	detectSherpaCompiledProviders,
	resolveDmlDeviceIdFromEnv,
	resolveExternalSherpaRuntimeDir,
	resolveSherpaNumThreads,
	resolveSherpaProviderOrder,
} from "../voice/runtime-probe";
import {
	getTtsLocalModelSpec,
	hasCjkText,
	type KokoroTtsLocalModelSpec,
	resolveSherpaSpeakerId,
	resolveTtsModelForText,
	resolveTtsVoice,
	type SherpaTtsLocalModelSpec,
	sherpaTtsRequiredFiles,
	type TtsLocalModelKey,
	type TtsLocalModelSpec,
} from "./models";
import {
	getTtsRuntimeDir,
	KOKORO_PACKAGE,
	KOKORO_VERSION,
	ONNXRUNTIME_NODE_PACKAGE,
	ONNXRUNTIME_NODE_VERSION,
} from "./runtime";
import type { TtsTransport, TtsWorkerInbound } from "./tts-protocol";

const TTS_TASK = "text-to-speech";
// Coalesce sherpa-onnx raw-file download progress so streaming a multi-hundred-MB
// model file doesn't flood the IPC channel with one event per chunk.
const PROGRESS_EMIT_BYTES = 4_000_000;
const SHERPA_DOWNLOAD_CONCURRENCY = 4;
// kokoro-js is NEVER a dependency of the main tree: its transformers@3.8.1 +
// onnxruntime-node@1.21 graph must not pollute it (1.21 segfaults Bun on session
// creation). It is lazily `bun install`ed into a side runtime dir on first use,
// with onnxruntime-node force-pinned to the Bun-safe version the rest of the
// stack runs. Bump KOKORO_VERSION to roll the cached runtime + model wrapper.

const ttsDevicePreference = resolveTinyModelDevicePreference();
const ttsDtypeOverride = resolveTinyModelDtypeOverride();

/** Device values `kokoro-js` accepts; the tiny device order is mapped onto these. */
type KokoroDevice = "cpu" | "wasm" | "webgpu" | "dml";

/** A loaded Kokoro voice synthesizer (subset of `kokoro-js`'s `KokoroTTS`). */
interface KokoroTtsInstance {
	generate(text: string, options: { voice: string; speed?: number }): Promise<RawAudio>;
}

/** `KokoroTTS` static surface used to load a model from the Hugging Face Hub. */
interface KokoroRuntime {
	KokoroTTS: {
		from_pretrained(
			repo: string,
			options: {
				dtype: TinyModelDtype;
				device: KokoroDevice;
				session_options?: Record<string, unknown>;
				progress_callback: (info: ProgressInfo) => void;
			},
		): Promise<KokoroTtsInstance>;
	};
}

/**
 * The `@huggingface/transformers` instance `kokoro-js` runs on. We only touch its
 * `env` (cache dir + log level) and `LogLevel`; inference goes through Kokoro.
 */
interface TransformersEnv {
	env: {
		cacheDir?: string;
		allowLocalModels?: boolean;
		logLevel?: unknown;
		remoteHost?: string;
		backends?: {
			onnx?: {
				logLevel?: unknown;
			};
		};
	};
	LogLevel?: {
		ERROR: unknown;
	};
}

/** A loaded TTS engine instance plus its engine tag, cached per tier key. */
type TtsSynthesizer =
	| { engine: "kokoro"; instance: KokoroTtsInstance }
	| { engine: "sherpa"; instance: SherpaOfflineTts };

const models = new Map<TtsLocalModelKey, Promise<TtsSynthesizer>>();
let synthesizeQueue = Promise.resolve();
const kokoroRuntime = new MemoizedRuntime<KokoroRuntime>();
const sherpaRuntime = new MemoizedRuntime<SherpaRuntime>();

/**
 * In-flight streaming sessions keyed by request id. A session is created on
 * `stream-start` and torn down when its run loop finishes. Each `stream-push`
 * carries one complete speakable segment (the parent's `SpeakableStream` does
 * all splitting and normalization); segments queue here and the run loop
 * synthesizes them in arrival order, waking via `wake` when idle.
 */
interface StreamSession {
	modelKey: TtsLocalModelKey;
	voice: string | undefined;
	speed: number | undefined;
	/** Speakable segments awaiting synthesis, in arrival order. */
	queue: string[];
	/** Resolves the run loop's idle wait when a push/end/cancel arrives. */
	wake: (() => void) | null;
	ended: boolean;
	cancelled: boolean;
}
const streamSessions = new Map<string, StreamSession>();

/**
 * Map a tiny-model device onto the narrow set `kokoro-js` accepts. On Windows,
 * `gpu` / `dml` route to DirectML (`dml`) with an explicit `deviceId` targeting
 * the discrete GPU; other platforms fall back to `cpu` unless `wasm`/`webgpu`
 * is explicitly requested.
 */
function toKokoroDevice(device: TinyModelDevice): KokoroDevice {
	if (device === "wasm") return "wasm";
	if (device === "dml" || (process.platform === "win32" && device === "gpu")) return "dml";
	if (device === "webgpu" || device === "gpu") return "webgpu";
	return "cpu";
}

async function configureTransformers(transformers: TransformersEnv): Promise<void> {
	transformers.env.cacheDir = getTinyModelsCacheDir();
	transformers.env.allowLocalModels = false;
	transformers.env.logLevel = transformers.LogLevel?.ERROR ?? "error";
	if (transformers.env.backends?.onnx) transformers.env.backends.onnx.logLevel = "error";
	// Hub mirror fallback (快赢包 A1): Kokoro fetches its ONNX weights through
	// transformers.js, which defaults to huggingface.co — unreachable from
	// mainland networks. Point remoteHost at the probe-winning origin before
	// the first from_pretrained call (cached models never touch the network).
	transformers.env.remoteHost = await preferredHubOrigin();
}

/**
 * Lazily `bun install` `kokoro-js` into a side runtime dir (idempotent, version-
 * keyed) and return its module, with the `@huggingface/transformers` instance it
 * loads configured (cache dir + quiet logging). `kokoro-js` is NEVER a dependency
 * of the main tree: its transformers@3.8.1 graph pulls onnxruntime-node@1.21,
 * which segfaults Bun on session creation, so the runtime manifest force-pins
 * onnxruntime-node to the Bun-safe version via `overrides`. `sharp` is stubbed —
 * the TTS pipeline is audio-only, so the native image codec transformers eagerly
 * requires is dead weight. Memoized so the runtime loads once per process.
 */
function loadKokoroRuntime(
	transport: TtsTransport,
	requestId: string,
	modelKey: TtsLocalModelKey,
): Promise<KokoroRuntime> {
	return kokoroRuntime.load(async () => {
		const runtimeDir = await ensureRuntimeInstalled({
			runtimeDir: getTtsRuntimeDir(),
			install: {
				dependencies: { [KOKORO_PACKAGE]: KOKORO_VERSION },
				overrides: { [ONNXRUNTIME_NODE_PACKAGE]: ONNXRUNTIME_NODE_VERSION },
				trustedDependencies: [ONNXRUNTIME_NODE_PACKAGE],
			},
			probePackage: KOKORO_PACKAGE,
			onPhase: phase =>
				transport.send({
					type: "progress",
					id: requestId,
					event: { modelKey, status: phase, name: `${KOKORO_PACKAGE}@${KOKORO_VERSION}` },
				}),
		});
		const nodeModules = await installSharpStubResolver(runtimeDir);
		const kokoroEntry = resolveRuntimeModule(nodeModules, KOKORO_PACKAGE);
		if (!kokoroEntry) throw new Error(`Unable to resolve ${KOKORO_PACKAGE} in runtime at ${nodeModules}`);
		const transformersEntry = resolveRuntimeModule(nodeModules, TRANSFORMERS_PACKAGE);
		if (!transformersEntry) throw new Error(`Unable to resolve ${TRANSFORMERS_PACKAGE} in runtime at ${nodeModules}`);
		const runtimeRequire = createRequire(kokoroEntry);
		await configureTransformers(runtimeRequire(transformersEntry) as TransformersEnv);
		return runtimeRequire(kokoroEntry) as KokoroRuntime;
	});
}

async function loadModelOnDevice(
	runtime: KokoroRuntime,
	spec: KokoroTtsLocalModelSpec,
	modelKey: TtsLocalModelKey,
	transport: TtsTransport,
	requestId: string,
	device: KokoroDevice,
): Promise<KokoroTtsInstance> {
	const dmlDeviceId = device === "dml" ? resolveDmlDeviceIdFromEnv() : undefined;
	return runtime.KokoroTTS.from_pretrained(spec.repo, {
		device,
		dtype: ttsDtypeOverride ?? spec.dtype,
		...(dmlDeviceId !== undefined
			? { session_options: { executionProviders: [{ name: "dml", deviceId: dmlDeviceId }] } }
			: {}),
		progress_callback: info => sendProgress(transport, requestId, modelKey, info),
	});
}

async function loadModelWithDeviceFallback(
	runtime: KokoroRuntime,
	spec: KokoroTtsLocalModelSpec,
	modelKey: TtsLocalModelKey,
	transport: TtsTransport,
	requestId: string,
): Promise<{ model: KokoroTtsInstance; device: KokoroDevice }> {
	const order = tinyModelDeviceLoadOrder(ttsDevicePreference);
	if (order[0] !== ttsDevicePreference.device) {
		sendLog(transport, "warn", "tts: requested device is unsafe in the worker; using CPU", {
			modelKey,
			repo: spec.repo,
			requestedDevice: ttsDevicePreference.device,
			device: order[0],
		});
	}
	const devices: KokoroDevice[] = [];
	for (const device of order) {
		const mapped = toKokoroDevice(device);
		if (!devices.includes(mapped)) devices.push(mapped);
	}
	for (let i = 0; i < devices.length; i += 1) {
		const device = devices[i]!;
		try {
			return { model: await loadModelOnDevice(runtime, spec, modelKey, transport, requestId, device), device };
		} catch (error) {
			if (i === devices.length - 1) throw error;
			const fallbackDevice = devices[i + 1]!;
			sendLog(transport, "warn", "tts: accelerated device failed; falling back", {
				modelKey,
				repo: spec.repo,
				device,
				fallbackDevice,
				error: errorMessage(error),
			});
		}
	}
	throw new Error("No TTS devices configured");
}

/**
 * Resolve the native `sherpa-onnx-node` module for the TTS worker. The shared
 * installer lives in `stt/sherpa-runtime.ts` — MeloTTS-zh adds no new runtime
 * dependency beyond what the STT worker already installs. Memoized so the
 * runtime loads once per process.
 */
function loadSherpaTtsRuntime(
	transport: TtsTransport,
	requestId: string,
	modelKey: TtsLocalModelKey,
): Promise<SherpaRuntime> {
	return sherpaRuntime.load(() =>
		installSherpaRuntime(phase =>
			transport.send({
				type: "progress",
				id: requestId,
				event: { modelKey, status: phase, name: `sherpa-onnx-node@${getSherpaVersionSpec()}` },
			}),
		),
	);
}

async function fetchDirectUrls(urls: readonly string[]): Promise<Response> {
	const errors: string[] = [];
	for (const url of urls) {
		try {
			const response = await fetch(url, { redirect: "follow" });
			if (response.ok && response.body) return response;
			errors.push(`${url} -> HTTP ${response.status}`);
		} catch (err) {
			errors.push(`${url} -> ${errorMessage(err)}`);
		}
	}
	throw new Error(`Failed to download companion asset from all mirrors: ${errors.join("; ")}`);
}

/**
 * Stream a single sherpa-onnx TTS model file from the Hub (or direct fallback
 * URLs for companion assets like Vocos) into the cache (`.part` sidecar +
 * rename, mirror fallback via fetchHubFile), coalescing per-chunk progress.
 */
async function downloadSherpaTtsFile(
	repo: string,
	filename: string,
	dest: string,
	modelKey: TtsLocalModelKey,
	transport: TtsTransport,
	requestId: string,
	onBytes?: (loaded: number, total: number) => void,
	directUrls?: readonly string[],
): Promise<void> {
	const response =
		directUrls && directUrls.length > 0
			? await fetchDirectUrls(directUrls)
			: await fetchHubFile(`${repo}/resolve/main/${filename}`, { redirect: "follow" });
	if (!response.ok || !response.body) {
		throw new Error(`Failed to download ${filename} (${repo}): HTTP ${response.status}`);
	}
	const total = Number(response.headers.get("content-length") ?? 0);
	transport.send({
		type: "progress",
		id: requestId,
		event: { modelKey, status: "download", name: `${repo}/${filename}`, file: filename },
	});
	const part = `${dest}.part`;
	const handle = await fs.open(part, "w");
	let loaded = 0;
	let lastEmitted = 0;
	const reader = response.body.getReader();
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			if (!value) continue;
			await handle.write(value);
			loaded += value.byteLength;
			if (loaded - lastEmitted >= PROGRESS_EMIT_BYTES || (total > 0 && loaded >= total)) {
				lastEmitted = loaded;
				if (onBytes) {
					onBytes(loaded, total || loaded);
				} else {
					transport.send({
						type: "progress",
						id: requestId,
						event: {
							modelKey,
							status: "progress",
							name: `${repo}/${filename}`,
							file: filename,
							loaded,
							total: total || loaded,
						},
					});
				}
			}
		}
	} finally {
		await handle.close();
	}
	if (onBytes) onBytes(loaded, total || loaded);
	await fs.rename(part, dest);
}

interface EnsureSherpaTtsFilesOptions {
	cacheDir?: string;
	downloadFile?: typeof downloadSherpaTtsFile;
	concurrency?: number;
}

export interface ResolvedSherpaTtsFiles {
	model: string;
	acousticModel?: string;
	vocoder?: string;
	tokens: string;
	lexicon: string;
	voices?: string;
	dictDir?: string;
	dataDir?: string;
	ruleFsts?: string;
}

/**
 * Ensure all sherpa-onnx TTS files for a tier (`vits`, `kokoro`, or `matcha`)
 * are present in the cache, downloading missing files with bounded parallelism
 * and aggregated byte progress, and return their absolute paths in
 * OfflineTtsConfig shape.
 */
export async function ensureSherpaTtsFiles(
	spec: SherpaTtsLocalModelSpec,
	modelKey: TtsLocalModelKey,
	transport: TtsTransport,
	requestId: string,
	options: EnsureSherpaTtsFilesOptions = {},
): Promise<ResolvedSherpaTtsFiles> {
	const dir = path.join(options.cacheDir ?? getTinyModelsCacheDir(), ...spec.repo.split("/"));
	const downloadFile = options.downloadFile ?? downloadSherpaTtsFile;
	const required = sherpaTtsRequiredFiles(spec);
	const missing: { filename: string; dest: string }[] = [];

	await fs.mkdir(dir, { recursive: true });
	for (const filename of required) {
		const dest = path.join(dir, ...filename.split("/"));
		const present = await fs
			.stat(dest)
			.then(stats => stats.size > 0)
			.catch(() => false);
		if (!present) missing.push({ filename, dest });
	}

	if (missing.length > 0) {
		const fileProgress = new Map<string, { loaded: number; total: number }>();
		const emitAggregate = (filename: string, loaded: number, total: number): void => {
			fileProgress.set(filename, { loaded, total });
			let sumLoaded = 0;
			let sumTotal = 0;
			for (const entry of fileProgress.values()) {
				sumLoaded += entry.loaded;
				sumTotal += entry.total;
			}
			transport.send({
				type: "progress",
				id: requestId,
				event: {
					modelKey,
					status: "progress",
					name: `${spec.repo}/${filename}`,
					file: filename,
					loaded: sumLoaded,
					total: sumTotal || sumLoaded,
				},
			});
		};
		const concurrency = Math.max(1, Math.min(options.concurrency ?? SHERPA_DOWNLOAD_CONCURRENCY, missing.length));
		let nextIndex = 0;
		const runWorker = async (): Promise<void> => {
			for (;;) {
				const idx = nextIndex++;
				if (idx >= missing.length) return;
				const item = missing[idx]!;
				await fs.mkdir(path.dirname(item.dest), { recursive: true });
				const directUrls = spec.modelType === "matcha" ? spec.externalFileUrls?.[item.filename] : undefined;
				await downloadFile(
					spec.repo,
					item.filename,
					item.dest,
					modelKey,
					transport,
					requestId,
					(loaded, total) => emitAggregate(item.filename, loaded, total),
					directUrls,
				);
			}
		};
		await Promise.all(Array.from({ length: concurrency }, () => runWorker()));
	}

	const ruleFstPaths = (spec.ruleFsts ?? []).map(filename => path.join(dir, ...filename.split("/")));
	const ruleFsts = ruleFstPaths.length > 0 ? ruleFstPaths.join(",") : undefined;
	if (spec.modelType === "kokoro") {
		return {
			model: path.join(dir, ...spec.files.model.split("/")),
			voices: path.join(dir, ...spec.files.voices.split("/")),
			tokens: path.join(dir, ...spec.files.tokens.split("/")),
			lexicon: spec.files.lexicons.map(filename => path.join(dir, ...filename.split("/"))).join(","),
			dataDir: spec.dataDir ? path.join(dir, ...spec.dataDir.dir.split("/")) : undefined,
			ruleFsts,
		};
	}
	if (spec.modelType === "matcha") {
		const acousticModel = path.join(dir, ...spec.files.acousticModel.split("/"));
		return {
			model: acousticModel,
			acousticModel,
			vocoder: path.join(dir, ...spec.files.vocoder.split("/")),
			tokens: path.join(dir, ...spec.files.tokens.split("/")),
			lexicon: path.join(dir, ...spec.files.lexicon.split("/")),
			dataDir: spec.dataDir ? path.join(dir, ...spec.dataDir.dir.split("/")) : undefined,
			ruleFsts,
		};
	}
	return {
		model: path.join(dir, ...spec.files.model.split("/")),
		tokens: path.join(dir, ...spec.files.tokens.split("/")),
		lexicon: path.join(dir, ...spec.files.lexicon.split("/")),
		dictDir: spec.dict ? path.join(dir, ...spec.dict.dir.split("/")) : undefined,
		ruleFsts,
	};
}

/** Top-level `OfflineTtsConfig` extras beyond the shared STT-side shape. */
type SherpaTtsCreateConfig = Parameters<SherpaRuntime["OfflineTts"]["createAsync"]>[0] & { ruleFsts?: string };

/** Build the native `OfflineTts` configuration for a sherpa TTS spec. Exported for tests. */
export function buildSherpaTtsConfig(
	spec: SherpaTtsLocalModelSpec,
	files: ResolvedSherpaTtsFiles,
	numThreads: number,
	provider = "cpu",
): SherpaTtsCreateConfig {
	const model =
		spec.modelType === "kokoro"
			? {
					kokoro: {
						model: files.model,
						voices: files.voices!,
						tokens: files.tokens,
						lexicon: files.lexicon,
						...(files.dataDir ? { dataDir: files.dataDir } : {}),
					},
					numThreads,
					provider,
					debug: 0,
				}
			: spec.modelType === "matcha"
				? {
						matcha: {
							acousticModel: files.acousticModel ?? files.model,
							vocoder: files.vocoder!,
							tokens: files.tokens,
							lexicon: files.lexicon,
							...(files.dataDir ? { dataDir: files.dataDir } : {}),
							noiseScale: 0.667,
							lengthScale: 1.0,
						},
						numThreads,
						provider,
						debug: 0,
					}
				: {
						vits: {
							model: files.model,
							tokens: files.tokens,
							lexicon: files.lexicon,
							...(files.dictDir ? { dictDir: files.dictDir } : {}),
						},
						numThreads,
						provider,
						debug: 0,
					};
	return {
		model,
		maxNumSentences: 1,
		...(files.ruleFsts ? { ruleFsts: files.ruleFsts } : {}),
	};
}

async function loadSherpaTtsModel(
	spec: SherpaTtsLocalModelSpec,
	modelKey: TtsLocalModelKey,
	transport: TtsTransport,
	requestId: string,
): Promise<TtsSynthesizer> {
	const runtime = await loadSherpaTtsRuntime(transport, requestId, modelKey);
	const files = await ensureSherpaTtsFiles(spec, modelKey, transport, requestId);
	const startedAt = performance.now();
	const numThreads = resolveSherpaNumThreads();
	const externalDir = resolveExternalSherpaRuntimeDir();
	const compiledProviders = detectSherpaCompiledProviders(externalDir ? { runtimeDir: externalDir } : undefined);
	const providerOrder = resolveSherpaProviderOrder(ttsDevicePreference.device, compiledProviders);
	let instance: SherpaOfflineTts | null = null;
	let activeProvider = "cpu";
	for (let i = 0; i < providerOrder.length; i += 1) {
		const candidate = providerOrder[i]!;
		const config = buildSherpaTtsConfig(spec, files, numThreads, candidate);
		try {
			instance = await runtime.OfflineTts.createAsync(config);
			activeProvider = candidate;
			break;
		} catch (error) {
			if (i === providerOrder.length - 1) throw error;
			sendLog(transport, "warn", "tts: accelerated sherpa provider failed; falling back to CPU", {
				modelKey,
				repo: spec.repo,
				provider: candidate,
				fallbackProvider: providerOrder[i + 1],
				error: errorMessage(error),
			});
		}
	}
	if (!instance) throw new Error(`Failed to initialize sherpa TTS model: ${modelKey}`);
	sendLog(transport, "debug", "tts: local model loaded", {
		modelKey,
		repo: spec.repo,
		engine: "sherpa",
		modelType: spec.modelType,
		provider: activeProvider,
		requestedDevice: ttsDevicePreference.device,
		numThreads,
		dictDir: files.dictDir !== undefined,
		dataDir: files.dataDir !== undefined,
		ruleFsts: files.ruleFsts !== undefined,
		elapsedMs: Math.round(performance.now() - startedAt),
	});
	return { engine: "sherpa", instance };
}

async function loadModel(
	modelKey: TtsLocalModelKey,
	transport: TtsTransport,
	requestId: string,
): Promise<TtsSynthesizer> {
	const spec = getTtsLocalModelSpec(modelKey);
	if (!spec) throw new Error(`Unknown local TTS model: ${modelKey}`);
	const cached = replayCachedReady(models, modelKey, transport, requestId, TTS_TASK, spec.repo);
	if (cached) return cached;

	const startedAt = performance.now();
	const loading =
		spec.engine === "sherpa"
			? loadSherpaTtsModel(spec, modelKey, transport, requestId)
			: loadKokoroRuntime(transport, requestId, modelKey).then(runtime =>
					loadModelWithDeviceFallback(runtime, spec, modelKey, transport, requestId).then(
						async ({ model, device }) => {
							sendLog(transport, "debug", "tts: local model loaded", {
								modelKey,
								repo: spec.repo,
								device,
								requestedDevice: ttsDevicePreference.device,
								dtype: ttsDtypeOverride ?? spec.dtype,
								elapsedMs: Math.round(performance.now() - startedAt),
							});
							return { engine: "kokoro" as const, instance: model };
						},
					),
				);
	const loaded = loading.then(
		synthesizer => {
			transport.send({
				type: "progress",
				id: requestId,
				event: { modelKey, status: "ready", task: TTS_TASK, model: spec.repo },
			});
			return synthesizer;
		},
		error => {
			models.delete(modelKey);
			throw error;
		},
	);
	models.set(modelKey, loaded);
	return loaded;
}

function clampSpeed(speed: number | undefined): number {
	return typeof speed === "number" && Number.isFinite(speed) ? Math.min(2, Math.max(0.5, speed)) : 1;
}

/**
 * Normalize punctuation that sherpa-onnx TTS lexicons (e.g. Matcha-TTS /
 * Kokoro-zh / espeak-ng) misread or fail to pause on:
 * - `;` / `；`: Matcha's lexicon emits a non-splitting token so clauses run
 *   straight across it → map to `，`.
 * - Prose em-dashes / en-dashes (`—`, `——`, `―`, non-numeric `–`, and spaced
 *   non-numeric ` - ` / ` -- `): lexicons map them to `-` and speak `"减"`
 *   (minus) → map to `，` while keeping math subtraction (`3 - 2`) and ranges
 *   (`10–20`) intact.
 * Exported for tests.
 */
export function normalizeSherpaTtsText(text: string): string {
	return text
		.replace(/[；;]/g, "，")
		.replace(/\s*[—―]+\s*/g, "，")
		.replace(/(?<!\d)\s*–+\s*(?!\d)/g, "，")
		.replace(/(?<!\d)\s+-{1,2}\s+(?!\d)/g, "，")
		.replace(/，\s*，+/g, "，")
		.replace(/([。！？、：])\s*，/g, "$1")
		.replace(/，\s*([。！？、：])/g, "$1");
}

async function isSherpaModelCachedOnDisk(modelKey: TtsLocalModelKey): Promise<boolean> {
	const spec = getTtsLocalModelSpec(modelKey);
	if (spec?.engine !== "sherpa") return false;
	const repoDir = path.join(getTinyModelsCacheDir(), ...spec.repo.split("/"));
	try {
		const entries = await fs.readdir(repoDir, { recursive: true });
		const normalized = entries.map(entry => (typeof entry === "string" ? entry.replaceAll("\\", "/") : ""));
		return sherpaTtsRequiredFiles(spec).every(file => normalized.includes(file));
	} catch {
		return false;
	}
}

async function resolvePreferredZhModelKey(): Promise<TtsLocalModelKey> {
	if (await isSherpaModelCachedOnDisk("matcha-zh")) return "matcha-zh";
	if (await isSherpaModelCachedOnDisk("kokoro-zh")) return "kokoro-zh";
	if (await isSherpaModelCachedOnDisk("melotts-zh")) return "melotts-zh";
	return "kokoro-zh";
}

/**
 * Synthesize one text segment with the loaded engine. Kokoro returns a
 * transformers.js `RawAudio` (`audio`/`sampling_rate`); sherpa-onnx returns
 * `{samples, sampleRate}` natively.
 */
async function synthesizeSegment(
	synthesizer: TtsSynthesizer,
	spec: TtsLocalModelSpec,
	text: string,
	voice: string | undefined,
	speed: number | undefined,
): Promise<{ pcm: Float32Array; sampleRate: number }> {
	const requestedSpeed = clampSpeed(speed);
	if (synthesizer.engine === "sherpa") {
		if (spec.engine !== "sherpa") throw new Error(`Model ${spec.key} is not a sherpa TTS tier`);
		// sherpa-onnx's node addon validates the request object strictly: a
		// missing `sid`/`speed` field throws "The argument object should have a
		// field sid/speed" instead of defaulting (the pre-fix silent-TTS bug).
		const sid = resolveSherpaSpeakerId(spec, voice);
		const effectiveSpeed = clampSpeed((spec.speed ?? 1) * requestedSpeed);
		const normalizedText = normalizeSherpaTtsText(text);
		const output = await synthesizer.instance.generateAsync({ text: normalizedText, sid, speed: effectiveSpeed });
		if (!output.samples || output.samples.length === 0)
			throw new Error("sherpa TTS synthesis returned no audio samples");
		return { pcm: output.samples, sampleRate: output.sampleRate || spec.sampleRate };
	}
	const output = await synthesizer.instance.generate(text, {
		voice: resolveTtsVoice(spec.key, voice),
		...(requestedSpeed !== 1 ? { speed: requestedSpeed } : {}),
	});
	const audio = Array.isArray(output.audio) ? output.audio[0] : output.audio;
	if (!audio) throw new Error("Kokoro synthesis returned no audio samples");
	return { pcm: audio, sampleRate: output.sampling_rate || spec.sampleRate };
}

async function synthesize(
	transport: TtsTransport,
	requestId: string,
	modelKey: TtsLocalModelKey,
	text: string,
	voice: string | undefined,
	speed: number | undefined,
): Promise<{ pcm: Float32Array; sampleRate: number }> {
	// Route any text containing CJK at an English-only model to the cached
	// Chinese tier (preferring kokoro-zh, or melotts-zh if only it is cached).
	const preferredZhKey = modelKey === "kokoro" && hasCjkText(text) ? await resolvePreferredZhModelKey() : undefined;
	const routedKey = resolveTtsModelForText(modelKey, text, preferredZhKey ? { preferredZhKey } : undefined);
	const spec = getTtsLocalModelSpec(routedKey);
	if (!spec) throw new Error(`Unknown local TTS model: ${routedKey}`);
	const synthesizer = await loadModel(routedKey, transport, requestId);
	return synthesizeSegment(synthesizer, spec, text, voice, speed);
}

function enqueueRequest(
	transport: TtsTransport,
	request: Extract<TtsWorkerInbound, { type: "synthesize" | "download" }>,
): void {
	synthesizeQueue = synthesizeQueue.then(
		async () => {
			await handleQueuedRequest(transport, request);
		},
		async () => {
			await handleQueuedRequest(transport, request);
		},
	);
}

async function handleQueuedRequest(
	transport: TtsTransport,
	request: Extract<TtsWorkerInbound, { type: "synthesize" | "download" }>,
): Promise<void> {
	try {
		if (request.type === "download") {
			await loadModel(request.modelKey, transport, request.id);
			transport.send({ type: "downloaded", id: request.id });
			return;
		}
		const { pcm, sampleRate } = await synthesize(
			transport,
			request.id,
			request.modelKey,
			request.text,
			request.voice,
			request.speed,
		);
		transport.send({ type: "audio", id: request.id, pcm, sampleRate });
	} catch (error) {
		transport.send({ type: "error", id: request.id, error: errorText(error) });
	}
}

/**
 * Drive one streaming session to completion: load the model, then synthesize
 * each queued segment in arrival order — one `audio-chunk` per segment,
 * followed by a single `stream-done`. Chunk sends are drained before the next
 * segment's inference (see the comment at the send site). Serialized through
 * {@link synthesizeQueue} so it never interleaves model access with a batch
 * synthesize/download.
 */
async function runStreamSession(transport: TtsTransport, id: string, session: StreamSession): Promise<void> {
	try {
		if (session.cancelled) return;
		// Prime the session's requested tier up front so the first chunk doesn't
		// pay the load cost; per-segment routing below may still load the other
		// engine when the stream mixes scripts (zh/en).
		await loadModel(session.modelKey, transport, id);
		if (session.cancelled) return;
		let index = 0;
		while (!session.cancelled) {
			const segment = session.queue.shift();
			if (segment === undefined) {
				if (session.ended) break;
				const { promise, resolve } = Promise.withResolvers<void>();
				session.wake = resolve;
				// Re-check after arming: a push/end/cancel racing the empty shift.
				if (session.queue.length > 0 || session.ended || session.cancelled) {
					session.wake = null;
					resolve();
				}
				await promise;
				continue;
			}
			const preferredZhKey =
				session.modelKey === "kokoro" && hasCjkText(segment) ? await resolvePreferredZhModelKey() : undefined;
			const routedKey = resolveTtsModelForText(
				session.modelKey,
				segment,
				preferredZhKey ? { preferredZhKey } : undefined,
			);
			const spec = getTtsLocalModelSpec(routedKey);
			if (!spec) continue;
			const synthesizer = await loadModel(routedKey, transport, id);
			if (session.cancelled) break;
			const { pcm, sampleRate } = await synthesizeSegment(synthesizer, spec, segment, session.voice, session.speed);
			if (session.cancelled) break;
			// Drain the IPC write before the next segment's inference: ONNX
			// blocks this event loop for seconds at a time, so a fire-and-forget
			// send would sit in the pipe queue until the session ends and every
			// chunk would arrive in one burst (long silence, then all segments
			// at once) instead of streaming per-segment.
			await transport.sendAndFlush({
				type: "audio-chunk",
				id,
				index: index++,
				text: segment,
				pcm,
				sampleRate,
			});
		}
		if (!session.cancelled) transport.send({ type: "stream-done", id });
	} catch (error) {
		if (!session.cancelled) transport.send({ type: "error", id, error: errorText(error) });
	} finally {
		streamSessions.delete(id);
	}
}

function startStreamSession(
	transport: TtsTransport,
	message: Extract<TtsWorkerInbound, { type: "stream-start" }>,
): void {
	const session: StreamSession = {
		modelKey: message.modelKey,
		voice: message.voice,
		speed: message.speed,
		queue: [],
		wake: null,
		ended: false,
		cancelled: false,
	};
	streamSessions.set(message.id, session);
	synthesizeQueue = synthesizeQueue.then(
		() => runStreamSession(transport, message.id, session),
		() => runStreamSession(transport, message.id, session),
	);
}

/** Wake the session's run loop if it is parked on an empty queue. */
function wakeStreamSession(session: StreamSession): void {
	const wake = session.wake;
	session.wake = null;
	wake?.();
}

function pushToStreamSession(id: string, text: string): void {
	const session = streamSessions.get(id);
	if (!session || session.cancelled) return;
	session.queue.push(text);
	wakeStreamSession(session);
}

function endStreamSession(id: string): void {
	const session = streamSessions.get(id);
	if (!session || session.cancelled) return;
	session.ended = true;
	wakeStreamSession(session);
}

function cancelStreamSession(id: string): void {
	const session = streamSessions.get(id);
	if (!session) return;
	session.cancelled = true;
	session.queue.length = 0;
	wakeStreamSession(session);
	streamSessions.delete(id);
}

export function startTtsWorker(transport: TtsTransport): void {
	transport.onMessage(message => {
		switch (message.type) {
			case "ping":
				transport.send({ type: "pong", id: message.id });
				return;
			case "stream-start":
				startStreamSession(transport, message);
				return;
			case "stream-push":
				pushToStreamSession(message.id, message.text);
				return;
			case "stream-end":
				endStreamSession(message.id);
				return;
			case "stream-cancel":
				cancelStreamSession(message.id);
				return;
			default:
				enqueueRequest(transport, message);
				return;
		}
	});
}
