/**
 * Settings → 语音 strings contributed by the desktop shell. The core
 * translation map lives in client-core (a frozen dependency of this
 * package), so new voice-settings copy registers here at module load via
 * `registerTranslations` — the same runtime seam plugins use. Keys are the
 * English source sentences; the zh-CN overlay maps them to Chinese and the
 * en-US overlay pins the source so both locales resolve identically to the
 * core map's contract (a missing en entry would still fall back to the key,
 * the registration just makes it explicit).
 *
 * Import this file for side effects from the voice settings section.
 */
import { registerTranslations } from "@musepi/client-core";

const zhVoice = {
	"speech recognition model": "语音识别模型",
	"speech synthesis model": "朗读模型",
	"Lightweight and fast — best for quick English notes": "极速轻量，英文速记首选",
	"Balanced default — multilingual, Chinese included": "均衡默认，多语言含中文",
	"Widest language coverage — larger download, slower": "99 种语言覆盖最广，体积更大、速度较慢",
	"Top accuracy for English & European speech — no Chinese": "英文/欧语准确率天花板，但不支持中文",
	"Chinese-optimized — Mandarin, Cantonese & mixed zh/en": "中文优化：普通话、粤语、中英混说都准",
	"SoTA English & code narration — no Chinese": "英文/代码朗读天花板，不支持中文",
	"Mandarin narration with mixed zh/en": "普通话朗读，中英混合",
	Lightweight: "轻量",
	"Multilingual · default": "多语言 · 默认",
	"99 languages": "99 语言",
	"SoTA · EN/EU only": "SoTA · 英文/欧语",
	"Chinese-optimized · zh/en": "中文优化 · 中英混合",
	"English-first": "英文优先",
	Chinese: "中文",
	"downloads automatically when selected": "选中后自动下载",
	voice: "音色",
	"voice settings": "语音",
	"Listening… speak now": "聆听中…请说话",
	"voice test preview": "语音测试",
	"Test dictation and read-aloud in the simulated conversation below: press the mic in the input and speak — the transcript lands as a user message; press the read-aloud button on the reply to hear voice output.":
		"在下方模拟会话中测试：点击输入框上的麦克风说话，转写结果会作为用户消息出现在预览里；点击回复旁的朗读按钮试听语音输出。",
	// ── 插件详情弹层（stt / tts 包）字段与组件文案：键即
	//    builtin-registry 声明的英文原文/label,ConfigFormRenderer 与组件
	//    段经 t() 解析,与设置页语音分区同一套译文。──
	"Recognition model": "识别模型",
	"Recognition language hint": "识别语言提示",
	"End-of-speech pause (ms)": "停顿判定（毫秒）",
	"Submit trigger": "提交触发",
	"Read-aloud model": "朗读模型",
	Voice: "音色",
	"Playback rate": "朗读速率",
	"Content preparation": "朗读内容",
	"Auto read new replies": "自动朗读新回复",
	"Recognition language hint; empty = auto-detect (recommended for mixed zh/en).":
		"识别语言提示；留空 = 自动检测（中英混合推荐留空）。",
	"How long of a pause counts as the end of dictation (milliseconds).": "多长的停顿算说话结束（毫秒）。",
	"When dictation auto-submits: never / on release (2+ words) / release with complete sentence / say-submit.":
		"语音听写何时自动提交：手动 / 松开时（2 词以上）/ 完整句子后 / 说「submit」。",
	"On-device speech model: Whisper small (default, multilingual, Chinese-ready), SenseVoiceSmall (zh/yue-optimized, INT8), Parakeet v3 (English/European top tier, no Chinese).":
		"端侧语音识别模型：Whisper small（默认，多语言含中文）、SenseVoiceSmall（中文/粤优化，INT8）、Parakeet v3（英文/欧语顶级，不支持中文）。",
	"Playback rate for local TTS — 0.8x is common for reading aloud.": "本地 TTS 播放速率——朗读常用 0.8x。",
	"How the reply is prepared before synthesis: raw / sanitized (strip code & markdown) / summarized.":
		"朗读前如何处理回复：原文 / 净化（去代码与 Markdown）/ 摘要。",
	"Automatically read aloud new assistant replies.": "新的助手回复自动朗读。",
	"Local neural TTS model: Kokoro-82M (English-first, multi-voice) or MeloTTS-zh (Mandarin / mixed zh-en).":
		"本地神经 TTS 模型：Kokoro-82M（英文优先、多音色）或 MeloTTS-zh（普通话 / 中英混合）。",
	"Voice id for the local TTS backend (per-model voice list).": "本地 TTS 后端音色（按模型列出可选音色）。",
	"Submit manually": "手动提交",
	"On release (2+ words)": "松开时（2 词以上）",
	"On complete sentence": "完整句子后",
	"Say “submit”": "说「submit」",
	"Raw text": "原文",
	"Sanitized (no code/markdown)": "净化（去代码/Markdown）",
	Summarized: "精简（前两句）",
	"ext builtin stt component whisper": "Whisper 引擎",
	"Whisper tiers (Fast / Balanced / Turbo) on the transformers.js engine.":
		"transformers.js 引擎上的 Whisper 档位（Fast / Balanced / Turbo）。",
	"ext builtin stt component sensevoice": "SenseVoice 引擎",
	"SenseVoiceSmall (INT8) on sherpa-onnx — the Chinese-optimized tier.":
		"sherpa-onnx 上的 SenseVoiceSmall（INT8）——中文优化档。",
	"ext builtin stt component parakeet": "Parakeet 引擎",
	"NVIDIA Parakeet TDT v3 on sherpa-onnx — English/European SoTA tier.":
		"sherpa-onnx 上的 NVIDIA Parakeet TDT v3——英文/欧语 SoTA 档。",
	"ext builtin tts component kokoro": "Kokoro 引擎",
	"Kokoro-82M neural TTS on kokoro-js — English-first, multi-voice.":
		"kokoro-js 上的 Kokoro-82M 神经 TTS——英文优先、多音色。",
	"ext builtin tts component melotts-zh": "MeloTTS 引擎",
	"MeloTTS 中文 on sherpa-onnx — Mandarin + mixed zh/en, single speaker.":
		"sherpa-onnx 上的 MeloTTS 中文——普通话 + 中英混合，单发音人。",
	"voice stt plugin disabled": "语音识别由插件「语音输入」提供，当前已停用。",
	"voice tts plugin disabled": "朗读播报由插件「语音播报」提供，当前已停用。",
	"voice plugin disabled hint": "启用后以下配置与测试即可使用；也可以在能力中心管理全部插件。",
	"voice plugin enable": "启用插件",
	"Voice enrollment": "声纹录入",
	"Voice ready": "声纹已就绪",
	"Voice profile ready": "声纹已录制，语种识别会用它与你的声音比对。",
	"Your voice": "我的声纹",
	"Only your voiceprint is stored on this device.": "仅在本机保存声纹向量，不保存原始录音。",
	"Microphone unavailable": "麦克风不可用",
	"Try that phrase again": "请再读一遍这句话",
	"Try the verification again": "请重新验证",
	"Delete voiceprint": "删除声纹",
	Cancel: "取消",
	Finish: "完成",
	Start: "开始",
	Continue: "继续",
	"Re-enroll": "重新录入",
	"Enroll voice": "录入声纹",
	"Delete model": "删除模型",
	"Delete this local model and free its disk space?": "删除这个本地模型并释放磁盘空间？",
	"Clear ideas sound better when I say them aloud.": "清晰的思路，在说出来时会更加明朗。",
	"The quiet morning light moves across my desk.": "宁静的晨光，缓缓洒在我的书桌上。",
	"Every small improvement makes the tool more useful.": "每一个小小的改进，都会让工具更加好用。",
	"I can speak naturally without rushing my words.": "我可以自然地说，不必匆忙赶时间。",
	"This last sentence confirms that my voice is ready.": "最后这句话，用来确认我的声音已经就绪。",
	Microphone: "麦克风",
	"Check microphone": "检查麦克风",
	"Checking microphone…": "正在检查麦克风…",
	"Microphone permission not checked": "尚未检查权限；点击后会请求一次麦克风访问。",
	"Microphone permission granted": "麦克风权限已授予。",
	"Microphone ready": "麦克风可用，权限已确认。",
	"Microphone permission denied": "麦克风权限被拒绝，请在系统设置中允许后重试。",
	"No microphone available": "未检测到可用麦克风，请检查设备连接。",
	"Microphone level": "麦克风实时电平",
	Recheck: "重新检查",
	Recommended: "推荐",
	"Recommended for Chinese interface": "中文界面推荐：优化普通话、粤语和中英混合语音。",
	"Recommended for multilingual input": "多语言输入推荐：兼顾识别准确率、体积和速度。",
	"Checking recognition model…": "正在检查识别模型…",
	"Recognition model required": "首次语音输入需要下载 {model}，之后可离线识别。",
	"Speech model ready": "语音模型已就绪：{model}。",
	"Download recognition model": "下载识别模型",
	"Downloading recognition model": "正在下载识别模型：{model}",
	"Recognition model download failed": "识别模型下载失败，请检查网络后重试。",
	"Recognition model status unavailable": "暂时无法检查识别模型状态。",
	"Voice setup can be finished later": "可以跳过此步，稍后到「设置 → 语音」继续。",
	"Preparing microphone…": "正在准备麦克风…",
	"Listening — read at your natural pace": "正在聆听，用自然语速朗读",
	"Processing this clip…": "正在检查这段录音…",
	"Clip accepted": "这一段已录入",
	"Voice enrolled": "声音已录入",
	"Read one new phrase to verify your voice": "再读一段新句子，验证你的声音",
	"Read this phrase aloud": "请用自然语速朗读这句话",
	"Ready when you are": "准备好了就开始",
	"Try again": "重试",
	"all speech engines disabled hint":
		"该单元的全部引擎已在插件组件设置中停用，暂无可选模型；可在能力中心重新启用对应组件。",
	"Trigger mode": "触发方式",
	"Press twice": "按两次",
	"Hold to talk": "按住说话",
	"Start and stop with separate presses, or hold the shortcut while speaking (Windows).":
		"按一次开始、再按一次结束，或按住快捷键说话并在松开时结束（Windows）。",
	"Hold-to-talk is only supported on Windows.": "按住说话目前仅支持 Windows。",
	"Streaming preview": "流式试听",
	"Stop streaming preview": "停止试听",
	"How the read-aloud settings fit together": "朗读设置如何配合",
	"read aloud dependency hint":
		"「自动朗读新回复」决定回复生成时是否出声；「语音朗读模式」只作用于自动朗读，手动点消息上的朗读按钮始终读那一条。「朗读内容」先决定保留、净化或精简文本；开启「增强语音速写」后会先用 @tiny 模型把文本改写成口语，模型不可用再回退到前一项的处理。「朗读模型」与「本地 TTS 声音」服务桌面朗读和本地 TTS 后端；「文字转语音提供商」只影响 tts 工具生成音频文件。",
	"Dictation processing steps": "听写处理步骤",
	"Runs in order on every finished dictation, top to bottom.": "每次听写定稿后自上而下执行。",
	"Clean up fillers": "清理口头语",
	"Remove fillers (嗯/呃/um), immediate repeats, and simple self-corrections (不对…).":
		"移除填充词（嗯/呃/um）、紧邻重复与简单自我纠正（不对……）。",
	"Word replacements": "替换词",
	"One per line: heard text => replacement text. Applied after cleanup.":
		"每行一条：听写文本 => 替换文本。在清理之后应用。",
	"Auto-enhance dictation": "自动增强听写",
	"Rewrite the result with the session model. Numbers, code, and very short text skip; failures keep the original.":
		"用会话模型改写结果。纯数字、代码与极短文本跳过，失败保留原文。",
	"Try it": "试一试",
	"Type a sample sentence to preview steps 1–2. Auto-enhance runs in the composer with the session model, so it is not previewed here.":
		"输入一句样例预览第 1–2 步。自动增强在输入框里用会话模型执行，这里不预览。",
	"Um, put it on Tuesday, no, Wednesday": "嗯，放到周二，不对，周三",
	Result: "结果",
} as const;

registerTranslations("zh-CN", zhVoice);

// en-US overlay: identity map — the t() fallback already returns the key, this
// just makes the registration symmetrical with the zh-CN overlay above.
// `satisfies` pins key parity: a zh key without an en entry (or vice versa)
// is a compile error, same contract the peer-client domain files enforce.
registerTranslations("en-US", {
	"speech recognition model": "speech recognition model",
	"speech synthesis model": "speech synthesis model",
	"Lightweight and fast — best for quick English notes": "Lightweight and fast — best for quick English notes",
	"Balanced default — multilingual, Chinese included": "Balanced default — multilingual, Chinese included",
	"Widest language coverage — larger download, slower": "Widest language coverage — larger download, slower",
	"Top accuracy for English & European speech — no Chinese": "Top accuracy for English & European speech — no Chinese",
	"Chinese-optimized — Mandarin, Cantonese & mixed zh/en": "Chinese-optimized — Mandarin, Cantonese & mixed zh/en",
	"SoTA English & code narration — no Chinese": "SoTA English & code narration — no Chinese",
	"Mandarin narration with mixed zh/en": "Mandarin narration with mixed zh/en",
	Lightweight: "Lightweight",
	"Multilingual · default": "Multilingual · default",
	"99 languages": "99 languages",
	"SoTA · EN/EU only": "SoTA · EN/EU only",
	"Chinese-optimized · zh/en": "Chinese-optimized · zh/en",
	"English-first": "English-first",
	Chinese: "Chinese",
	"downloads automatically when selected": "downloads automatically when selected",
	voice: "Voice",
	"voice settings": "Voice Settings",
	"Listening… speak now": "Listening… speak now",
	"voice test preview": "voice test preview",
	"Test dictation and read-aloud in the simulated conversation below: press the mic in the input and speak — the transcript lands as a user message; press the read-aloud button on the reply to hear voice output.":
		"Test dictation and read-aloud in the simulated conversation below: press the mic in the input and speak — the transcript lands as a user message; press the read-aloud button on the reply to hear voice output.",
	"Recognition model": "Recognition model",
	"Recognition language hint": "Recognition language hint",
	"End-of-speech pause (ms)": "End-of-speech pause (ms)",
	"Submit trigger": "Submit trigger",
	"Read-aloud model": "Read-aloud model",
	Voice: "Voice",
	"Playback rate": "Playback rate",
	"Content preparation": "Content preparation",
	"Auto read new replies": "Auto read new replies",
	"Recognition language hint; empty = auto-detect (recommended for mixed zh/en).":
		"Recognition language hint; empty = auto-detect (recommended for mixed zh/en).",
	"How long of a pause counts as the end of dictation (milliseconds).":
		"How long of a pause counts as the end of dictation (milliseconds).",
	"When dictation auto-submits: never / on release (2+ words) / release with complete sentence / say-submit.":
		"When dictation auto-submits: never / on release (2+ words) / release with complete sentence / say-submit.",
	"On-device speech model: Whisper small (default, multilingual, Chinese-ready), SenseVoiceSmall (zh/yue-optimized, INT8), Parakeet v3 (English/European top tier, no Chinese).":
		"On-device speech model: Whisper small (default, multilingual, Chinese-ready), SenseVoiceSmall (zh/yue-optimized, INT8), Parakeet v3 (English/European top tier, no Chinese).",
	"Playback rate for local TTS — 0.8x is common for reading aloud.":
		"Playback rate for local TTS — 0.8x is common for reading aloud.",
	"How the reply is prepared before synthesis: raw / sanitized (strip code & markdown) / summarized.":
		"How the reply is prepared before synthesis: raw / sanitized (strip code & markdown) / summarized.",
	"Automatically read aloud new assistant replies.": "Automatically read aloud new assistant replies.",
	"Local neural TTS model: Kokoro-82M (English-first, multi-voice) or MeloTTS-zh (Mandarin / mixed zh-en).":
		"Local neural TTS model: Kokoro-82M (English-first, multi-voice) or MeloTTS-zh (Mandarin / mixed zh-en).",
	"Voice id for the local TTS backend (per-model voice list).":
		"Voice id for the local TTS backend (per-model voice list).",
	"Submit manually": "Submit manually",
	"On release (2+ words)": "On release (2+ words)",
	"On complete sentence": "On complete sentence",
	"Say “submit”": "Say “submit”",
	"Raw text": "Raw text",
	"Sanitized (no code/markdown)": "Sanitized (no code/markdown)",
	Summarized: "Condensed (first two sentences)",
	"ext builtin stt component whisper": "ext builtin stt component whisper",
	"Whisper tiers (Fast / Balanced / Turbo) on the transformers.js engine.":
		"Whisper tiers (Fast / Balanced / Turbo) on the transformers.js engine.",
	"ext builtin stt component sensevoice": "ext builtin stt component sensevoice",
	"SenseVoiceSmall (INT8) on sherpa-onnx — the Chinese-optimized tier.":
		"SenseVoiceSmall (INT8) on sherpa-onnx — the Chinese-optimized tier.",
	"ext builtin stt component parakeet": "ext builtin stt component parakeet",
	"NVIDIA Parakeet TDT v3 on sherpa-onnx — English/European SoTA tier.":
		"NVIDIA Parakeet TDT v3 on sherpa-onnx — English/European SoTA tier.",
	"ext builtin tts component kokoro": "ext builtin tts component kokoro",
	"Kokoro-82M neural TTS on kokoro-js — English-first, multi-voice.":
		"Kokoro-82M neural TTS on kokoro-js — English-first, multi-voice.",
	"ext builtin tts component melotts-zh": "ext builtin tts component melotts-zh",
	"MeloTTS 中文 on sherpa-onnx — Mandarin + mixed zh/en, single speaker.":
		"MeloTTS 中文 on sherpa-onnx — Mandarin + mixed zh/en, single speaker.",
	"voice stt plugin disabled": "voice stt plugin disabled",
	"voice tts plugin disabled": "voice tts plugin disabled",
	"voice plugin disabled hint": "voice plugin disabled hint",
	"voice plugin enable": "voice plugin enable",
	"Voice enrollment": "Voice enrollment",
	"Voice ready": "Voice ready",
	"Voice profile ready": "Voiceprint enrolled — language detection compares it against your voice.",
	"Your voice": "Your voice",
	"Only your voiceprint is stored on this device.": "Only your voiceprint is stored on this device.",
	"Microphone unavailable": "Microphone unavailable",
	"Try that phrase again": "Try that phrase again",
	"Try the verification again": "Try the verification again",
	"Delete voiceprint": "Delete voiceprint",
	Cancel: "Cancel",
	Finish: "Finish",
	Start: "Start",
	Continue: "Continue",
	"Re-enroll": "Re-enroll",
	"Enroll voice": "Enroll voice",
	"Delete model": "Delete model",
	"Delete this local model and free its disk space?": "Delete this local model and free its disk space?",
	"Clear ideas sound better when I say them aloud.": "Clear ideas sound better when I say them aloud.",
	"The quiet morning light moves across my desk.": "The quiet morning light moves across my desk.",
	"Every small improvement makes the tool more useful.": "Every small improvement makes the tool more useful.",
	"I can speak naturally without rushing my words.": "I can speak naturally without rushing my words.",
	"This last sentence confirms that my voice is ready.": "This last sentence confirms that my voice is ready.",
	Microphone: "Microphone",
	"Check microphone": "Check microphone",
	"Checking microphone…": "Checking microphone…",
	"Microphone permission not checked": "Permission not checked yet; the check asks for microphone access once.",
	"Microphone permission granted": "Microphone permission granted.",
	"Microphone ready": "Microphone ready; permission confirmed.",
	"Microphone permission denied": "Microphone permission denied. Allow access in system settings, then retry.",
	"No microphone available": "No microphone available. Check the device connection.",
	"Microphone level": "Microphone level",
	Recheck: "Recheck",
	Recommended: "Recommended",
	"Recommended for Chinese interface":
		"Recommended for Chinese interfaces: optimized for Mandarin, Cantonese, and mixed Chinese-English speech.",
	"Recommended for multilingual input":
		"Recommended for multilingual input: balances accuracy, download size, and speed.",
	"Checking recognition model…": "Checking recognition model…",
	"Recognition model required": "First-time voice input needs {model}; recognition works offline afterwards.",
	"Speech model ready": "Speech model ready: {model}.",
	"Download recognition model": "Download recognition model",
	"Downloading recognition model": "Downloading recognition model: {model}",
	"Recognition model download failed": "Recognition model download failed. Check your network and retry.",
	"Recognition model status unavailable": "Recognition model status is unavailable right now.",
	"Voice setup can be finished later": "You can skip this step and finish later under Settings → Voice.",
	"Preparing microphone…": "Preparing microphone…",
	"Listening — read at your natural pace": "Listening — read at your natural pace",
	"Processing this clip…": "Processing this clip…",
	"Clip accepted": "Clip accepted",
	"Voice enrolled": "Voice enrolled",
	"Read one new phrase to verify your voice": "Read one new phrase to verify your voice",
	"Read this phrase aloud": "Read this phrase at your natural pace",
	"Ready when you are": "Ready when you are",
	"Try again": "Try again",
	"all speech engines disabled hint":
		"All engines for this unit are disabled in the plugin's component settings — no model to pick; re-enable the component in the capability center.",
	"Trigger mode": "Trigger mode",
	"Press twice": "Press twice",
	"Hold to talk": "Hold to talk",
	"Start and stop with separate presses, or hold the shortcut while speaking (Windows).":
		"Start and stop with separate presses, or hold the shortcut while speaking (Windows).",
	"Hold-to-talk is only supported on Windows.": "Hold-to-talk is only supported on Windows.",
	"Streaming preview": "Streaming preview",
	"Stop streaming preview": "Stop streaming preview",
	"How the read-aloud settings fit together": "How the read-aloud settings fit together",
	"read aloud dependency hint":
		"Auto-read decides whether replies are spoken as they are generated; read-aloud scope only applies to auto-read — clicking the read-aloud button on a message always speaks that message. Read content decides whether text is kept, cleaned or condensed; with Enhanced Speech Rewriting on, the @tiny model first rewrites the text into spoken prose and falls back to that cleaning when the model is unavailable. The local model and local TTS voice serve desktop read-aloud and the local TTS backend; Text-to-Speech Provider only affects audio files produced by the tts tool.",
	"Dictation processing steps": "Dictation processing steps",
	"Runs in order on every finished dictation, top to bottom.":
		"Runs in order on every finished dictation, top to bottom.",
	"Clean up fillers": "Clean up fillers",
	"Remove fillers (嗯/呃/um), immediate repeats, and simple self-corrections (不对…).":
		"Remove fillers (嗯/呃/um), immediate repeats, and simple self-corrections (不对…).",
	"Word replacements": "Word replacements",
	"One per line: heard text => replacement text. Applied after cleanup.":
		"One per line: heard text => replacement text. Applied after cleanup.",
	"Auto-enhance dictation": "Auto-enhance dictation",
	"Rewrite the result with the session model. Numbers, code, and very short text skip; failures keep the original.":
		"Rewrite the result with the session model. Numbers, code, and very short text skip; failures keep the original.",
	"Try it": "Try it",
	"Type a sample sentence to preview steps 1–2. Auto-enhance runs in the composer with the session model, so it is not previewed here.":
		"Type a sample sentence to preview steps 1–2. Auto-enhance runs in the composer with the session model, so it is not previewed here.",
	"Um, put it on Tuesday, no, Wednesday": "Um, put it on Tuesday, no, Wednesday",
	Result: "Result",
} as const satisfies Record<keyof typeof zhVoice, string>);
