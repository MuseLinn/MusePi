# 语音输出 (TTS)

通过本地 Kokoro 与 MeloTTS 提供流式中文语音合成，模型在首次使用时按需下载。

## 核心能力

- **本地流式合成**：在本地通过 Kokoro 与 MeloTTS 引擎合成中文语音。
- **按需下载模型**：仅在首次使用时下载对应的语音模型。

## 配置

- `tts.localModel`：本地语音合成模型选择。
- `tts.localVoice`：当前模型的说话人音色选择。
- `tts.rate`：语音播放语速。
- `tts.inputMode`：朗读文本的输入处理模式。
- `tts.autoRead`：自动朗读回复内容。
