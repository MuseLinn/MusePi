import type { TinyModelDtype } from "../tiny/dtype";

/**
 * Voice exposed by a local TTS model. Kokoro ships a fixed catalog of named
 * voices; sherpa-onnx models expose fixed speaker ids (`sid`). A voice is a
 * stable id plus a display label (and optional `sid` when a curated catalog
 * picks a subset of `voices.bin`). Selection is purely on-device — generating
 * with a different voice needs no extra network fetch once the model weights
 * are cached.
 */
export interface TtsLocalVoiceSpec {
	id: string;
	label: string;
	/** Explicit sherpa-onnx speaker id when the curated catalog is a subset of voices.bin. */
	sid?: number;
	/** Optional presentation metadata for voice picker grouping & audition copy. */
	gender?: "female" | "male";
	lang?: "zh" | "en";
}

/** Engine that loads a given local TTS model's weights. */
export type TtsEngine = "kokoro" | "sherpa";

interface TtsLocalModelBase {
	key: string;
	repo: string;
	/** PCM sample rate the model emits; fallback only — the worker uses the value the runtime reports. */
	sampleRate: number;
	label: string;
	description: string;
	/** First entry is the model's default voice. */
	voices: readonly TtsLocalVoiceSpec[];
	/** BCP-47-ish languages the model speaks well (UI hint + auto-routing). */
	languages?: readonly string[];
}

/**
 * A Kokoro-82M repo loaded through `kokoro-js` (`KokoroTTS.from_pretrained`),
 * which runs on the same `@huggingface/transformers` + `onnxruntime` runtime
 * as the rest of the tiny-model stack and bundles the misaki/espeak phonemizer
 * Kokoro needs. `dtype` is the default ONNX precision (overridable via
 * `providers.tinyModelDtype`/`PI_TINY_DTYPE`). English-only in practice.
 */
export interface KokoroTtsLocalModelSpec extends TtsLocalModelBase {
	engine: "kokoro";
	dtype: TinyModelDtype;
}

interface SherpaTtsLocalModelBase extends TtsLocalModelBase {
	engine: "sherpa";
	/**
	 * Text-normalization rule FSTs (relative to the repo root), joined into
	 * OfflineTtsConfig's top-level `ruleFsts`. Handles number/date/phone
	 * verbalization and heteronym disambiguation for zh models.
	 */
	ruleFsts?: readonly string[];
	/**
	 * Default synthesis speed for this tier (sherpa `generate` `speed`, 1 =
	 * the model's natural rate). Per-model data, not code: models differ in
	 * their natural pacing, so a tier that reads slow/fast is tuned here
	 * without touching the worker.
	 */
	speed?: number;
}

/**
 * A sherpa-onnx offline VITS TTS model (e.g. MeloTTS-zh) loaded natively via
 * `sherpa-onnx-node`'s `OfflineTts`.
 */
export interface SherpaVitsTtsLocalModelSpec extends SherpaTtsLocalModelBase {
	modelType: "vits";
	/** Flat model files (relative to the repo root) fetched into the local cache. */
	files: { model: string; tokens: string; lexicon: string };
	/**
	 * Jieba dictionary directory for zh VITS models: the cache-relative dir
	 * plus the files within it (also relative to the repo root). Passed to
	 * OfflineTtsConfig as `vits.dictDir` — without it the zh frontend has no
	 * word-segmentation dictionary and synthesis degrades/fails.
	 */
	dict?: { dir: string; files: readonly string[] };
}

/**
 * A sherpa-onnx offline Kokoro TTS model (e.g. kokoro-int8-multi-lang-v1_1)
 * loaded natively via `sherpa-onnx-node`'s `OfflineTts` (`model.kokoro`).
 */
export interface SherpaKokoroTtsLocalModelSpec extends SherpaTtsLocalModelBase {
	modelType: "kokoro";
	/** Flat model files (relative to the repo root) fetched into the local cache. */
	files: { model: string; voices: string; tokens: string; lexicons: readonly string[] };
	/** Optional espeak-ng data directory for models configured with `dataDir`. */
	dataDir?: { dir: string; files: readonly string[] };
}

/**
 * A sherpa-onnx offline Matcha-TTS model (e.g. matcha-icefall-zh-en + vocos)
 * loaded natively via `sherpa-onnx-node`'s `OfflineTts` (`model.matcha`).
 */
export interface SherpaMatchaTtsLocalModelSpec extends SherpaTtsLocalModelBase {
	modelType: "matcha";
	/** Flat model files (relative to the repo root) fetched into the local cache. */
	files: {
		acousticModel: string;
		vocoder: string;
		tokens: string;
		lexicon: string;
	};
	/** Direct fallback URLs for companion assets (e.g. Vocos vocoder) outside the HF repo. */
	externalFileUrls?: Readonly<Record<string, readonly string[]>>;
	/** Optional espeak-ng data directory for English G2P. */
	dataDir?: { dir: string; files: readonly string[] };
}

export type SherpaTtsLocalModelSpec =
	| SherpaVitsTtsLocalModelSpec
	| SherpaKokoroTtsLocalModelSpec
	| SherpaMatchaTtsLocalModelSpec;

export type TtsLocalModelSpec = KokoroTtsLocalModelSpec | SherpaTtsLocalModelSpec;

/**
 * Curated Kokoro-82M v1.1-zh speaker catalog (from k2-fsa's official
 * `kokoro-multi-lang-v1_1` `voices.bin` mapping: 103 total speakers, 0–2 EN,
 * 3–57 zh female, 58–102 zh male). Explicit `sid`s keep speaker lookup exact
 * even though only a curated subset is surfaced in the UI.
 */
export const KOKORO_ZH_VOICES: readonly TtsLocalVoiceSpec[] = [
	{ id: "zf_001", sid: 3, label: "清音 · 女声 01", gender: "female", lang: "zh" },
	{ id: "zf_002", sid: 4, label: "温润 · 女声 02", gender: "female", lang: "zh" },
	{ id: "zf_004", sid: 6, label: "知性 · 女声 04", gender: "female", lang: "zh" },
	{ id: "zf_008", sid: 10, label: "明快 · 女声 08", gender: "female", lang: "zh" },
	{ id: "zf_019", sid: 13, label: "轻柔 · 女声 19", gender: "female", lang: "zh" },
	{ id: "zm_009", sid: 58, label: "沉稳 · 男声 09", gender: "male", lang: "zh" },
	{ id: "zm_010", sid: 59, label: "温和 · 男声 10", gender: "male", lang: "zh" },
	{ id: "zm_014", sid: 63, label: "醇厚 · 男声 14", gender: "male", lang: "zh" },
	{ id: "af_maple", sid: 0, label: "Maple · 美式女声", gender: "female", lang: "en" },
	{ id: "bf_vale", sid: 2, label: "Vale · 英式女声", gender: "female", lang: "en" },
] as const;

/**
 * Curated Kokoro-82M voice catalog. Kokoro ships ~28 voices; we surface the
 * higher-graded ones across American/British × female/male so the picker stays
 * useful without listing every D/F-grade sample. `af_heart` (grade A) leads and
 * is the default voice. Grades are Kokoro's own `overallGrade` ratings.
 */
export const KOKORO_VOICES: readonly TtsLocalVoiceSpec[] = [
	{ id: "af_heart", label: "Heart (American female)", gender: "female", lang: "en" },
	{ id: "af_bella", label: "Bella (American female)", gender: "female", lang: "en" },
	{ id: "af_nicole", label: "Nicole (American female)", gender: "female", lang: "en" },
	{ id: "af_aoede", label: "Aoede (American female)", gender: "female", lang: "en" },
	{ id: "af_kore", label: "Kore (American female)", gender: "female", lang: "en" },
	{ id: "af_sarah", label: "Sarah (American female)", gender: "female", lang: "en" },
	{ id: "am_michael", label: "Michael (American male)", gender: "male", lang: "en" },
	{ id: "am_fenrir", label: "Fenrir (American male)", gender: "male", lang: "en" },
	{ id: "am_puck", label: "Puck (American male)", gender: "male", lang: "en" },
	{ id: "bf_emma", label: "Emma (British female)", gender: "female", lang: "en" },
	{ id: "bm_george", label: "George (British male)", gender: "male", lang: "en" },
	{ id: "bm_fable", label: "Fable (British male)", gender: "male", lang: "en" },
] as const;

/** Default voice within the default model — Kokoro's flagship grade-A voice. */
export const DEFAULT_TTS_VOICE = "af_heart";

/** Default local TTS model used when `tts.localModel` is unset. */
export const DEFAULT_TTS_LOCAL_MODEL_KEY = "kokoro";

/**
 * Local TTS model registry. `kokoro-zh` (Kokoro-82M v1.1-zh INT8 via
 * sherpa-onnx) leads as the primary bilingual Chinese/English multi-voice SoTA
 * tier; `kokoro` (kokoro-js v1.0) serves lightweight English-first playback;
 * `melotts-zh` remains available as the legacy single-speaker VITS tier.
 */
export const TTS_LOCAL_MODELS = [
	{
		key: "kokoro-zh",
		engine: "sherpa",
		modelType: "kokoro",
		repo: "csukuangfj/kokoro-int8-multi-lang-v1_1",
		speed: 1,
		files: {
			model: "model.int8.onnx",
			voices: "voices.bin",
			tokens: "tokens.txt",
			lexicons: ["lexicon-us-en.txt", "lexicon-zh.txt"],
		},
		dataDir: {
			dir: "espeak-ng-data",
			files: ["phontab", "phonindex", "phondata", "intonations", "en_dict", "lang/gmw/en", "lang/gmw/en-US"],
		},
		ruleFsts: ["date-zh.fst", "number-zh.fst", "phone-zh.fst"],
		sampleRate: 24_000,
		label: "Kokoro-82M 中文",
		description:
			"Kokoro-82M v1.1 INT8 neural TTS (sherpa-onnx) — SoTA Mandarin + English, 10 curated voices, fully local",
		voices: KOKORO_ZH_VOICES,
		languages: ["zh", "en"],
	},
	{
		key: "matcha-zh",
		engine: "sherpa",
		modelType: "matcha",
		repo: "csukuangfj/matcha-icefall-zh-en",
		speed: 1,
		files: {
			acousticModel: "model-steps-3.onnx",
			vocoder: "vocos-16khz-univ.onnx",
			tokens: "tokens.txt",
			lexicon: "lexicon.txt",
		},
		externalFileUrls: {
			"vocos-16khz-univ.onnx": [
				"https://modelscope.cn/models/dengcunqin/matcha_tts_zh_en_20251010/resolve/master/vocos-16khz-univ.onnx",
				"https://github.com/k2-fsa/sherpa-onnx/releases/download/vocoder-models/vocos-16khz-univ.onnx",
			],
		},
		dataDir: {
			dir: "espeak-ng-data",
			files: ["phontab", "phonindex", "phondata", "intonations", "en_dict", "lang/gmw/en", "lang/gmw/en-US"],
		},
		ruleFsts: ["date-zh.fst", "number-zh.fst", "phone-zh.fst"],
		sampleRate: 16_000,
		label: "Matcha-TTS 中文",
		description:
			"Matcha-TTS Chinese/English flow-matching + Vocos (sherpa-onnx) — ultra-fast CPU inference (~4-5x Kokoro), natural cadence, single female voice",
		voices: [{ id: "matcha_zh", sid: 0, label: "Matcha · 中文女声", gender: "female", lang: "zh" }],
		languages: ["zh", "en"],
	},
	{
		key: "kokoro",
		engine: "kokoro",
		repo: "onnx-community/Kokoro-82M-v1.0-ONNX",
		dtype: "q8",
		sampleRate: 24_000,
		label: "Kokoro-82M",
		description: "Kokoro-82M neural TTS — SoTA on-device quality, multi-voice, fully local (English-first)",
		voices: KOKORO_VOICES,
		languages: ["en"],
	},
	{
		key: "melotts-zh",
		engine: "sherpa",
		// sherpa-onnx official MeloTTS-zh export (from myshell-ai/MeloTTS-Chinese).
		// File layout verified against the k2-fsa sherpa-onnx release manifest:
		// model.onnx (~170 MB), tokens.txt, lexicon.txt, the jieba `dict/`
		// directory (word segmentation for the zh frontend) and the
		// new_heteronym/number/phone/date FST rules (verbalization +
		// heteronym disambiguation). A registration missing any of these
		// synthesizes wrong or not at all — see tts.models.test.ts.
		repo: "csukuangfj/vits-melo-tts-zh_en",
		modelType: "vits",
		// The official k2-fsa manifest documents vits-melo-tts-zh_en as a
		// SINGLE-speaker export (zh female voice, sid 0) — verified against
		// k2-fsa.github.io/sherpa/onnx/tts/pretrained_models/vits.html. The
		// voices catalog below must stay in the model's real sid order and
		// length: the GUI renders it as the tier's voice picker and
		// resolveSherpaSpeakerId maps catalog index → sid directly.
		speed: 1,
		files: {
			model: "model.onnx",
			tokens: "tokens.txt",
			lexicon: "lexicon.txt",
		},
		dict: {
			dir: "dict",
			files: ["jieba.dict.utf8", "hmm_model.utf8", "user.dict.utf8", "idf.utf8", "stop_words.utf8"],
		},
		ruleFsts: ["new_heteronym.fst", "number.fst", "phone.fst", "date.fst"],
		sampleRate: 44_100,
		label: "MeloTTS 中文",
		description:
			"MeloTTS Chinese neural TTS (sherpa-onnx VITS) — Mandarin + mixed zh/en, single speaker, fully local",
		voices: [{ id: "default", sid: 0, label: "MeloTTS 中文女声", gender: "female", lang: "zh" }],
		languages: ["zh", "en"],
	},
] as const satisfies readonly TtsLocalModelSpec[];

export type TtsLocalModelKey = (typeof TTS_LOCAL_MODELS)[number]["key"];

export const TTS_LOCAL_MODEL_VALUES = ["kokoro-zh", "matcha-zh", "kokoro", "melotts-zh"] as const;

type MissingTtsModelValue = Exclude<TtsLocalModelKey, (typeof TTS_LOCAL_MODEL_VALUES)[number]>;
type ExtraTtsModelValue = Exclude<(typeof TTS_LOCAL_MODEL_VALUES)[number], TtsLocalModelKey>;
const TTS_LOCAL_MODEL_VALUES_MATCH_REGISTRY: MissingTtsModelValue extends never
	? ExtraTtsModelValue extends never
		? true
		: never
	: never = true;
void TTS_LOCAL_MODEL_VALUES_MATCH_REGISTRY;

export const TTS_LOCAL_MODEL_OPTIONS = [
	{
		value: "kokoro-zh",
		label: "Kokoro-82M 中文",
		description:
			"Kokoro-82M v1.1 INT8 neural TTS (sherpa-onnx) — SoTA Mandarin + English, 10 curated voices, fully local",
	},
	{
		value: "matcha-zh",
		label: "Matcha-TTS 中文",
		description:
			"Matcha-TTS Chinese/English flow-matching + Vocos (sherpa-onnx) — ultra-fast CPU inference (~4-5x Kokoro), natural cadence, single female voice",
	},
	{
		value: "kokoro",
		label: "Kokoro-82M",
		description: "Kokoro-82M neural TTS — SoTA on-device quality, multi-voice, fully local (English-first)",
	},
	{
		value: "melotts-zh",
		label: "MeloTTS 中文",
		description:
			"MeloTTS Chinese neural TTS (sherpa-onnx VITS) — Mandarin + mixed zh/en, single speaker, fully local",
	},
] as const satisfies ReadonlyArray<{ value: TtsLocalModelKey; label: string; description: string }>;

/** Voice options for the `tts.localVoice` setting picker: the union of every registered model's catalog. */
export const TTS_LOCAL_VOICE_OPTIONS = TTS_LOCAL_MODELS.flatMap(model =>
	model.voices.map(voice => ({ value: voice.id, label: voice.label })),
) as ReadonlyArray<{ value: string; label: string }>;

/** Accepted `tts.localVoice` values (union of all model catalogs) for schema validation. */
export const TTS_LOCAL_VOICE_VALUES = TTS_LOCAL_MODELS.flatMap(model => model.voices.map(voice => voice.id));

export function getTtsLocalModelSpec(key: string): TtsLocalModelSpec | undefined {
	return TTS_LOCAL_MODELS.find(model => model.key === key);
}

/**
 * Every cache-relative file path a sherpa TTS tier needs on disk: the flat
 * model files, any lexicon/dict/dataDir files, and the rule FSTs. The cache
 * check and the worker's fetcher both derive from this single list so they can
 * never disagree about what "downloaded" means.
 */
export function sherpaTtsRequiredFiles(spec: SherpaTtsLocalModelSpec): string[] {
	const required: string[] = [];
	if (spec.modelType === "kokoro") {
		required.push(spec.files.model, spec.files.voices, spec.files.tokens, ...spec.files.lexicons);
		if (spec.dataDir) for (const file of spec.dataDir.files) required.push(`${spec.dataDir.dir}/${file}`);
	} else if (spec.modelType === "matcha") {
		required.push(spec.files.acousticModel, spec.files.vocoder, spec.files.tokens, spec.files.lexicon);
		if (spec.dataDir) for (const file of spec.dataDir.files) required.push(`${spec.dataDir.dir}/${file}`);
	} else {
		required.push(...Object.values(spec.files));
		if (spec.dict) for (const file of spec.dict.files) required.push(`${spec.dict.dir}/${file}`);
	}
	if (spec.ruleFsts) required.push(...spec.ruleFsts);
	return required;
}

export function isTtsLocalModelKey(value: string): value is TtsLocalModelKey {
	return getTtsLocalModelSpec(value) !== undefined;
}

/** Resolve a model key (or the default) to its registry spec. */
export function resolveTtsModelSpec(modelKey: string | undefined): TtsLocalModelSpec {
	const spec = (modelKey && getTtsLocalModelSpec(modelKey)) || getTtsLocalModelSpec(DEFAULT_TTS_LOCAL_MODEL_KEY);
	if (!spec) throw new Error(`No local TTS model registered for key: ${modelKey ?? DEFAULT_TTS_LOCAL_MODEL_KEY}`);
	return spec;
}

/** Resolve a model key (or the default) to its Hugging Face repo id. */
export function resolveTtsRepo(modelKey: string | undefined): string {
	const spec = (modelKey && getTtsLocalModelSpec(modelKey)) || getTtsLocalModelSpec(DEFAULT_TTS_LOCAL_MODEL_KEY);
	if (!spec) throw new Error(`No local TTS model registered for key: ${modelKey ?? DEFAULT_TTS_LOCAL_MODEL_KEY}`);
	return spec.repo;
}

/**
 * Map a requested voice id onto a sherpa-onnx speaker id for a sherpa TTS
 * tier: explicit `sid` wins (curated subsets of multi-speaker `voices.bin`),
 * otherwise catalog order is the model's `sid` order, and any unknown or unset
 * voice falls back to the model's default voice. The sherpa node addon rejects
 * requests without an explicit `sid`, so synthesis must always go through this.
 */
export function resolveSherpaSpeakerId(spec: SherpaTtsLocalModelSpec, voice: string | undefined): number {
	const fallback = spec.voices[0];
	const entry = (voice ? spec.voices.find(v => v.id === voice) : undefined) ?? fallback;
	if (!entry) return 0;
	if (typeof entry.sid === "number") return entry.sid;
	return Math.max(0, spec.voices.indexOf(entry));
}

/**
 * Resolve a requested voice id to a concrete voice the model supports, falling
 * back to the model's default voice (first entry) when the id is unknown or the
 * legacy `"default"` sentinel. The returned id is always valid for the model.
 */
export function resolveTtsVoice(modelKey: string | undefined, voice: string | undefined): string {
	const spec = (modelKey && getTtsLocalModelSpec(modelKey)) || getTtsLocalModelSpec(DEFAULT_TTS_LOCAL_MODEL_KEY);
	const fallback = spec?.voices[0]?.id ?? DEFAULT_TTS_VOICE;
	if (!spec || !voice) return fallback;
	const match = spec.voices.find(v => v.id === voice);
	return match ? match.id : fallback;
}

const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/;
const LATIN_RE = /[A-Za-z]/;

/** Whether the text contains any CJK characters (Chinese/Japanese/Korean). */
export function hasCjkText(text: string): boolean {
	return CJK_RE.test(text);
}

/**
 * Whether the text is predominantly CJK script (Chinese/Japanese/Korean).
 * Mixed-script text counts as CJK when CJK characters outnumber Latin letters.
 */
export function isPredominantlyCjkText(text: string): boolean {
	let cjk = 0;
	let latin = 0;
	for (const ch of text) {
		if (CJK_RE.test(ch)) cjk += 1;
		else if (LATIN_RE.test(ch)) latin += 1;
	}
	return cjk > 0 && cjk >= latin;
}

/**
 * Whether a model's declared language list includes `lang`. Declared as a
 * plain `readonly string[]` parameter because the registry's `as const`
 * narrows each entry to its literal tuple, whose `includes` rejects other
 * string literals at the type level.
 */
function speaksLanguage(languages: readonly string[] | undefined, lang: string): boolean {
	return languages?.includes(lang) ?? false;
}

/**
 * Pick the concrete model that should synthesize `text` for a requested tier.
 * Explicit picks win unless the model cannot speak the text's script: any text
 * containing CJK routed at an English-only model (Kokoro v1.0) falls back to
 * `opts.preferredZhKey` (when it speaks zh) or the first registered Chinese
 * tier (`kokoro-zh`), so mixed technical prose like `"修改 OfflineTtsConfig 配置"`
 * never gets fed to an English-only phonemizer.
 */
export function resolveTtsModelForText(
	modelKey: string | undefined,
	text: string,
	opts?: { preferredZhKey?: TtsLocalModelKey },
): TtsLocalModelKey {
	const requestedKey = modelKey && isTtsLocalModelKey(modelKey) ? modelKey : DEFAULT_TTS_LOCAL_MODEL_KEY;
	const requested = getTtsLocalModelSpec(requestedKey)!;
	if (!hasCjkText(text)) return requestedKey;
	if (speaksLanguage(requested.languages, "zh")) return requestedKey;
	if (opts?.preferredZhKey) {
		const preferred = getTtsLocalModelSpec(opts.preferredZhKey);
		if (preferred && speaksLanguage(preferred.languages, "zh")) return opts.preferredZhKey;
	}
	const chineseTier = TTS_LOCAL_MODELS.find(model => speaksLanguage(model.languages, "zh"));
	return chineseTier ? chineseTier.key : requestedKey;
}
