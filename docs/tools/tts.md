# tts

> Generate a speech audio file from text and write it to `output_path`.

## Source
- Entry: `packages/coding-agent/src/tools/tts.ts`
- Local voice catalog: `packages/coding-agent/src/tts/models.ts`
- Local worker client: `packages/coding-agent/src/tts/tts-client.ts`
- Session injection: `packages/coding-agent/src/sdk.ts` (`speechgen.enabled`)

## Inputs

| Field | Type | Required | Description |
|---|---|---:|---|
| `text` | `string` | Conditional | Text to synthesize (`1..15000` chars). Optional on Gemini when `dialogue` is provided. |
| `voice_id` | `string` | No | Voice id. Defaults to `eve` on xAI and `Kore` on Gemini; local backend uses `tts.localVoice`. |
| `provider` | `"auto" \| "local" \| "gemini" \| "xai"` | No | Per-call backend override (defaults to `providers.tts` setting). |
| `model` | `string` | No | Optional Gemini TTS model (`gemini-3.8-flash-tts` default, or `gemini-3.8-flash-lite-tts`). |
| `style` | `string` | No | Delivery direction placed in Gemini `speech_metadata.style` (keeps `text` verbatim). |
| `dialogue` | `Array<{ speaker: string; text: string; style?: string }>` | No | Multi-speaker dialogue turns for Gemini 3.8 TTS. |
| `speakers` | `Record<string, string>` | No | Speaker-to-voice mapping for Gemini multi-speaker dialogue. |
| `language` | `string` | No | Language hint for xAI. Defaults to `en`. |
| `output_path` | `string` | Yes | Destination path resolved relative to session cwd. |
| `sample_rate` | `number.integer` | No | xAI sample rate override. |
| `bit_rate` | `number.integer` | No | xAI MP3 bit-rate override. |

## Outputs
- Success:
  - `content[0].type = "text"`
  - `content[0].text = "Saved <bytes> bytes to <path> (voice=<voice>, codec=<codec>, backend=<backend>...)."`
  - `details = { bytes, voiceId, codec, backend }`
- Recoverable backend failures return `isError: true` with one text block.

## Flow
1. The SDK injects `tts` only when `speechgen.enabled` is set.
2. `output_path` is resolved relative to the session cwd.
3. The requested codec is inferred from the destination suffix: `.wav` means WAV, anything else means MP3.
4. `provider` arg or `providers.tts` selects routing:
   - `local` always uses the local on-device backend.
   - `gemini` always uses Gemini 3.8 Flash TTS (`v1beta/interactions`, RIFF WAV output, Free tier available).
   - `xai` always uses xAI Grok Voice.
   - `auto` routes Gemini-specific features (`dialogue`, `style`, or `gemini-*` `model`) to Gemini when credentials exist, routes an MP3 request to xAI when xAI credentials exist, and otherwise uses local.
5. Local synthesis calls Kokoro-82M through the shared ONNX tiny-model worker, encodes PCM16 WAV, and writes the WAV file.
6. xAI synthesis resolves Grok Voice credentials, calls `<baseURL>/tts`, and writes the provider bytes directly.

## Modes / Variants
- Local backend: fully on-device Kokoro-82M, no network provider call after model weights are available; output is always WAV/PCM16.
- xAI backend: Grok Voice cloud synthesis; output can be MP3 or WAV.
- Auto backend: local unless an MP3 path plus xAI credentials requires cloud routing.

## Side Effects
- Filesystem: writes `output_path`, or a sibling `.wav` path when local synthesis receives a non-WAV destination.
- Network: xAI backend calls the configured xAI/Grok Voice HTTP endpoint; local backend may download/cache model weights through the tiny-model stack.
- Session state: reads cwd, model registry, and settings `providers.tts`, `tts.localModel`, and `tts.localVoice`.
- Background work / cancellation: xAI calls use a 60 s timeout; local synthesis receives the caller abort signal.

## Limits & Caps
- Text schema limit: `15_000` characters.
- xAI defaults: voice `eve`, sample rate `24000`, bit rate `128000`.
- Built-in xAI voices listed in the description: `ara`, `eve`, `leo`, `rex`, `sal`; custom xAI voice ids are accepted.
- Default local model: `kokoro` (`onnx-community/Kokoro-82M-v1.0-ONNX`, q8).
- Default local voice: `af_heart`; supported local voices include `af_heart`, `af_bella`, `af_nicole`, `af_aoede`, `af_kore`, `af_sarah`, `am_michael`, `am_fenrir`, `am_puck`, `bf_emma`, `bm_george`, and `bm_fable`.

## Errors
- xAI credentials missing returns an error result: `No xAI credentials. Run /login → xAI Grok OAuth (SuperGrok Subscription) or set XAI_API_KEY.`
- xAI HTTP failures return an error result containing `xAI TTS failed (<status>): <detail>`.
- Local synthesis failure returns an error result noting the model key and possible worker/model-download issue.

## Notes
- Local MP3 output is intentionally not bundled. A local request for `speech.mp3` writes `speech.wav` and says so in the tool result.
- `voice_id` and `language` are xAI payload fields; local voice selection comes from settings so model calls do not have to enumerate local voice ids per invocation.
