# Voice Output (TTS)

Provides local streaming Chinese text-to-speech synthesis via Kokoro and MeloTTS, with models downloaded on first use.

## Key Capabilities

- **Local Streaming Speech**: synthesizes Chinese speech locally through Kokoro and MeloTTS engines.
- **On-Demand Model Download**: voice models are fetched only when first used.

## Configuration

- `tts.localModel`: local synthesis model selection.
- `tts.localVoice`: speaker voice selection for the active model.
- `tts.rate`: speech playback rate.
- `tts.inputMode`: text preprocessing or input handling mode.
- `tts.autoRead`: automatically read responses aloud.
