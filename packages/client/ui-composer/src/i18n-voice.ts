/**
 * Voice strings the host dictionaries do not carry yet.
 *
 * The core translation map lives in client-core (a frozen dependency of this
 * package); keys the host dictionaries already define resolve there, so this
 * overlay registers ONLY the keys they lack — for zh-CN the translation, for
 * en-US the proper English copy where the bare key would read wrong.
 * Registration order cannot shadow host copy: lookup checks overlays before
 * the base map, so a key present in both would freeze the overlay's value
 * (that is how "voice plugin enable" once rendered its raw key in English
 * while the host dictionary already said "Enable voice plugin").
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
	"Chinese SoTA · 52 langs": "中文高精度 · 52 语种",
	"High-accuracy Chinese, dialects & mixed zh/en (~1.5–2.5 GB RAM)":
		"高精度中文、方言与中英混说，内存占用约 1.5–2.5 GB",
	"Flagship · High RAM": "旗舰精度 · 高内存",
	"Top local accuracy for complex zh/en (~3.5–4.5 GB RAM, slower on CPU)":
		"本地精度上限，适合高配电脑（内存约 3.5–4.5 GB，纯 CPU 较慢）",
	"SoTA English & code narration — no Chinese": "英文/代码朗读天花板，不支持中文",
	"Mandarin narration with mixed zh/en": "普通话朗读，中英混合",
	"Chinese SoTA · Multi-voice": "中文首选 · 多音色",
	"SoTA Mandarin & mixed zh/en — 10 curated Chinese & English voices": "普通话与中英混读首选，精选 10 个中英文音色",
	"Lightweight English & code narration — 12 voices, no Chinese": "轻量英文与代码朗读，12 个英文音色，不支持中文",
	"Legacy · Single voice": "兼容 · 单音色",
	"Classic VITS Mandarin & mixed zh/en — single female voice": "经典 VITS 普通话与中英混合，仅单一女声",
	"Click a voice to preview": "点击音色即可试听",
	"Previewing voice…": "正在试听…",
	"Download model to preview voices": "下载后可点击试听",
	"ZH female": "中文女",
	"ZH male": "中文男",
	EN: "英文",
	Lightweight: "轻量",
	"99 languages": "99 语言",
	"English-first": "英文优先",
	Chinese: "中文",
	"downloads automatically when selected": "选中后自动下载",
	voice: "音色",
	"Listening… speak now": "聆听中…请说话",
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
	"Playback rate": "朗读速率",
	"Content preparation": "朗读内容",
	"Auto read new replies": "自动朗读新回复",
	"Recognition language hint; empty = auto-detect (recommended for mixed zh/en).":
		"识别语言提示；留空 = 自动检测（中英混合推荐留空）。",
	"How long of a pause counts as the end of dictation (milliseconds).": "多长的停顿算说话结束（毫秒）。",
	"When dictation auto-submits: never / on release (2+ words) / release with complete sentence / say-submit.":
		"语音听写何时自动提交：手动 / 松开时（2 词以上）/ 完整句子后 / 说「submit」。",
	"On-device speech model: Whisper small (default, multilingual, Chinese-ready), SenseVoiceSmall (zh/yue-optimized, INT8), Parakeet v3 (English/European top tier, no Chinese).":
		"端侧语音识别模型：Whisper small（默认，多语言含中文）、SenseVoiceSmall（中文/粤优化，INT8）、Qwen3-ASR 0.6B/1.7B（中文高精度/旗舰，INT8）、Parakeet v3（英文/欧语顶级，不支持中文）。",
	"Playback rate for local TTS — 0.8x is common for reading aloud.": "本地 TTS 原生变速（0.5x–2.0x，保调不变音）。",
	"Pitch-preserving native speech rate for local TTS (0.5×–2.0×).": "本地 TTS 原生变速（0.5×–2.0×，保调不变音）。",
	"How the reply is prepared before synthesis: raw / sanitized (strip code & markdown) / summarized.":
		"朗读前如何处理回复：原文 / 净化（去代码与 Markdown）/ 摘要。",
	"Automatically read aloud new assistant replies.": "新的助手回复自动朗读。",
	"Local neural TTS model: Kokoro-82M (English-first, multi-voice) or MeloTTS-zh (Mandarin / mixed zh-en).":
		"本地神经 TTS 模型：Kokoro-82M 中文（中英双语、10 音色）、Kokoro-82M（英文优先）或 MeloTTS 中文（单音色）。",
	"Kokoro-82M v1.1 INT8 on sherpa-onnx — Mandarin + English, 10 curated voices.":
		"sherpa-onnx 上的 Kokoro-82M v1.1 INT8——中英双语，10 个精选音色。",
	"Ultra-fast Mandarin & mixed zh/en on CPU (~4–5× faster than Kokoro), single voice":
		"CPU 极速中英混读（约比 Kokoro 快 4–5 倍），自然顺滑，单女声。",
	"Fast · Chinese/EN": "极速 · 中英混读",
	"Voice id for the local TTS backend (per-model voice list).": "本地 TTS 后端音色（按模型列出可选音色）。",
	"Submit manually": "手动提交",
	"On release (2+ words)": "松开时（2 词以上）",
	"On complete sentence": "完整句子后",
	"Say “submit”": "说「submit」",
	"Whisper tiers (Fast / Balanced / Turbo) on the transformers.js engine.":
		"transformers.js 引擎上的 Whisper 档位（Fast / Balanced / Turbo）。",
	"SenseVoiceSmall (INT8) on sherpa-onnx — the Chinese-optimized tier.":
		"sherpa-onnx 上的 SenseVoiceSmall（INT8）——中文优化档。",
	"NVIDIA Parakeet TDT v3 on sherpa-onnx — English/European SoTA tier.":
		"sherpa-onnx 上的 NVIDIA Parakeet TDT v3——英文/欧语 SoTA 档。",
	"Qwen3-ASR 0.6B / 1.7B INT8 on sherpa-onnx — high-accuracy Chinese and multilingual speech.":
		"sherpa-onnx 上的 Qwen3-ASR 0.6B / 1.7B（INT8）——高精度中文与多语种语音识别。",
	"Kokoro-82M neural TTS on kokoro-js — English-first, multi-voice.":
		"kokoro-js 上的 Kokoro-82M 神经 TTS——英文优先、多音色。",
	"MeloTTS 中文 on sherpa-onnx — Mandarin + mixed zh/en, single speaker.":
		"sherpa-onnx 上的 MeloTTS 中文——普通话 + 中英混合，单发音人。",
	"voice stt plugin disabled": "语音识别由插件「语音输入」提供，当前已停用。",
	"voice tts plugin disabled": "朗读播报由插件「语音播报」提供，当前已停用。",
	"Voice enrollment": "声纹录入",
	"Voice ready": "声纹已就绪",
	"Voice profile ready": "声纹已录制，语种识别会用它与你的声音比对。",
	"Microphone unavailable": "麦克风不可用",
	"Try that phrase again": "请再读一遍这句话",
	"Try the verification again": "请重新验证",
	"Delete voiceprint": "删除声纹",
	Cancel: "取消",
	Finish: "完成",
	Start: "开始",
	Continue: "继续",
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
	Result: "结果",
	"Copy raw text": "复制原文",
	"Correction suggestion": "修改建议",
	"Add as replacement": "加入替换表",
	Dismiss: "忽略",
	"Confirm delete": "确认删除",
	"Hold the shortcut while speaking; release to transcribe and paste.": "按住快捷键说话，松开即转写并粘贴。",
	"Press the shortcut once to start, press it again to finish.": "按一次快捷键开始，再按一次结束。",
	Tap: "点按",
	Hold: "按住",
	"Double-tap": "双击",
	"Hold or double-tap": "按住或双击",
	"Double-tap the shortcut to start hands-free, tap again to finish.": "双击快捷键免持开始，再点一次结束。",
	"Hold to talk, or double-tap to talk hands-free; tap again to finish.": "按住说话，或双击免持说话；再点一次结束。",
	"Hold and double-tap triggers are only supported on Windows.": "按住与双击触发目前仅支持 Windows。",
	"Hold and double-tap triggers need Windows, macOS, or Linux (X11).":
		"按住与双击触发需要 Windows、macOS 或 Linux (X11)。",
	"macOS needs Input Monitoring permission for hold triggers (System Settings → Privacy & Security).":
		"按住触发需要 macOS 的输入监控权限（系统设置 → 隐私与安全性）。",
	"Hold triggers need an X11 session; on Wayland the shortcut falls back to tap.":
		"按住触发需要 X11 会话；在 Wayland 上快捷键会回退为点按。",
	"Global dictation capsule preview": "全局听写胶囊预览",
	"Global dictation capsule preview state": "全局听写胶囊预览状态",
	"Preview listening": "聆听",
	"Preview transcribing": "转写",
	"Preview done": "完成",
	"Preview error": "异常",
	"Summarize this meeting into three action items…": "帮我把这段会议纪要整理成三条待办事项…",
	"sensevoice · 180 ms · cleaned": "sensevoice · 180 ms · 已清理",
	"Copied to clipboard. Press Ctrl+V to paste manually.": "已复制到剪贴板，按 Ctrl+V 手动粘贴",
	"Checking read-aloud model…": "正在检查朗读模型…",
	"Read-aloud model required": "使用本地朗读前需要下载 {model}，之后可离线播报。",
	"Read-aloud model ready": "朗读模型已就绪：{model}。",
	"Downloading read-aloud model": "正在下载朗读模型：{model}",
	"Read-aloud model download failed": "朗读模型下载失败，请检查网络后重试。",
	"Download model": "下载模型",
	"dictation-start": "听写开始",
	"dictation-stop": "听写结束",
} as const;

registerTranslations("zh-CN", zhVoice);

// en-US overlay: only the proper English copy the host dictionary lacks.
// Identity entries are pointless here — t() falls back to the key itself —
// and harmful where the host has since gained real copy ("voice plugin
// enable" rendered its raw key while the host said "Enable voice plugin").
registerTranslations("en-US", {
	"Preview listening": "Listening",
	"Preview transcribing": "Transcribing",
	"Preview done": "Done",
	"Preview error": "Error",
	voice: "Voice",
	"Voice profile ready": "Voiceprint enrolled — language detection compares it against your voice.",
	"Microphone permission not checked": "Permission not checked yet; the check asks for microphone access once.",
	"Microphone permission granted": "Microphone permission granted.",
	"Microphone ready": "Microphone ready; permission confirmed.",
	"Microphone permission denied": "Microphone permission denied. Allow access in system settings, then retry.",
	"No microphone available": "No microphone available. Check the device connection.",
	"Recommended for Chinese interface":
		"Recommended for Chinese interfaces: optimized for Mandarin, Cantonese, and mixed Chinese-English speech.",
	"Recommended for multilingual input":
		"Recommended for multilingual input: balances accuracy, download size, and speed.",
	"Recognition model required": "First-time voice input needs {model}; recognition works offline afterwards.",
	"Speech model ready": "Speech model ready: {model}.",
	"Downloading recognition model": "Downloading recognition model: {model}",
	"Recognition model download failed": "Recognition model download failed. Check your network and retry.",
	"Recognition model status unavailable": "Recognition model status is unavailable right now.",
	"Voice setup can be finished later": "You can skip this step and finish later under Settings → Voice.",
	"Read this phrase aloud": "Read this phrase at your natural pace",
	"all speech engines disabled hint":
		"All engines for this unit are disabled in the plugin's component settings — no model to pick; re-enable the component in the capability center.",
	"ZH female": "ZH F",
	"ZH male": "ZH M",
	EN: "EN",
	"Click a voice to preview": "Click a voice to preview",
	"Previewing voice…": "Previewing…",
	"Download model to preview voices": "Download model to preview voices",
	"Read-aloud model required": "Download {model} once for offline read-aloud.",
	"Read-aloud model ready": "Read-aloud model ready: {model}.",
	"Downloading read-aloud model": "Downloading read-aloud model: {model}",
	"Read-aloud model download failed": "Read-aloud model download failed. Check your network and retry.",
	"dictation-start": "Dictation start",
	"dictation-stop": "Dictation stop",
});
