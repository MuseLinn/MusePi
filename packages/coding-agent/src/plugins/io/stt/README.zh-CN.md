# 语音输入 (STT)

提供基于本地 Whisper、SenseVoice 与 Parakeet 模型的语音转文字能力，模型在首次使用时按需下载。

## 核心能力

- **本地转写**：支持 Whisper、SenseVoice 与 Parakeet 引擎，无需依赖外部云端语音识别服务。
- **按需下载模型**：仅在首次使用时下载对应的语音模型。

## 配置

- `stt.modelName`：本地语音识别模型选择。
- `stt.language`：目标识别语言提示。
- `stt.vadEndMs`：语音活动检测（VAD）判定停顿结束的毫秒数。
- `stt.submitTrigger`：转写完成后的提交触发方式。
