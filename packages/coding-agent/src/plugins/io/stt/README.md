# Voice Input (STT)

Provides local speech-to-text transcription powered by Whisper, SenseVoice, and Parakeet models, downloaded on first use.

## Key Capabilities

- **Local Transcription**: supports Whisper, SenseVoice, and Parakeet engines without requiring an external cloud STT service.
- **On-Demand Model Download**: speech models are fetched only when first used.

## Configuration

- `stt.modelName`: local speech recognition model selection.
- `stt.language`: target recognition language hint.
- `stt.vadEndMs`: voice activity detection end-of-speech silence duration in milliseconds.
- `stt.submitTrigger`: behavior after transcription completes.
