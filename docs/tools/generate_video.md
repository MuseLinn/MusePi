# generate_video

> Generate, edit, or extend videos using built-in (`agnes`, `agnes-global`, `gemini`) or custom video generation providers.

## Source
- Entry: `packages/coding-agent/src/tools/generate-video.ts`
- Provider registry & order: `packages/coding-agent/src/tools/video-providers.ts`
- Backends:
  - Gemini Omni 1.2 Flash: `packages/coding-agent/src/tools/gemini-video-gen.ts`
  - Agnes Video V2.0: `packages/coding-agent/src/tools/agnes-video-gen.ts`
- Model-facing prompt: `packages/coding-agent/src/prompts/tools/generate-video.md`
- Session injection: `packages/coding-agent/src/sdk.ts` (`agnes_video_gen.enabled`)

## Inputs

| Field | Type | Required | Description |
|---|---|---:|---|
| `prompt` | `string` | Yes | Video description, edit instruction, or continuation prompt. |
| `provider` | `string` | No | Provider override (`agnes`, `agnes-global`, `gemini`, or custom id). Defaults to auto-resolution. |
| `model` | `string` | No | Provider-specific model override (`agnes-video-v2.0` on Agnes, `gemini-omni-1.2-flash` on Gemini). |
| `aspect_ratio` | `"16:9" \| "9:16"` | No | Gemini output aspect ratio (default `"16:9"`; omitted when `task: "extend"`). |
| `resolution` | `"360p" \| "720p" \| "1080p" \| "4k"` | No | Gemini output resolution tier. |
| `duration_seconds` | `number.integer` | No | Gemini duration (`3`–`15`; `3`–`10` max for two-frame interpolation or video extension). |
| `first_frame` | `string` | No | Gemini starting frame image path, HTTP(S) URL, or Gemini File URI. |
| `last_frame` | `string` | No | Gemini ending frame (requires `first_frame`; `3`–`10s` max). Reuse same image for seamless loops. |
| `reference_images` | `string[]` | No | Up to `6` Gemini reference images (generation, editing, or prompt-based extension). |
| `source_video` | `string` | No | Gemini source video to edit (path, URL, or Gemini File URI). |
| `extend_video` | `string` | No | Gemini video to extend by `3`–`10s` per turn (up to `30s` total). |
| `reference_videos` | `string[]` | No | Gemini reference videos for new generation only (max `3` for `3`–`10s`, max `1` for `11`–`15s`). |
| `previous_interaction_id` | `string` | No | Prior Gemini `interactionId` for multi-turn editing or extension without re-uploading assets. |
| `task` | `"text_to_video" \| "image_to_video" \| "reference_to_video" \| "edit" \| "extend"` | No | Optional explicit Gemini task fallback (omit when combining `extend_video` with `reference_images`). |
| `output_path` | `string` | No | Optional Gemini output MP4 path resolved relative to cwd (enforces workspace write boundary). |
| `image` | `string` | No | Legacy image-to-video input (maps to `first_frame` on Gemini). |
| `keyframes` | `string[]` | No | Keyframe images (Agnes supports arrays; Gemini maps 1–2 frames to `first_frame`/`last_frame`). |
| `mode` | `"ti2vid" \| "keyframes"` | No | Agnes generation mode. |
| `width` / `height` | `number` | No | Agnes pixel dimensions (mapped to Gemini aspect ratio / resolution tier when explicit fields are omitted). |
| `num_frames` | `number.integer <= 441` | No | Agnes frame count (`8n+1`); converted to rounded seconds on Gemini. |
| `frame_rate` | `1..60` | No | Frame rate hint (default `24` when deriving Gemini duration from `num_frames`). |
| `negative_prompt` | `string` | No | Content to exclude. |
| `seed` / `num_inference_steps` | `number` | No | Agnes reproducibility and sampling step controls. |
| `wait` | `boolean` | No | `false` (default): submit as a background job; `true`: block until completion. |

## Outputs
- Background mode (default when `AsyncJobManager` is available):
  - Returns immediately with `details.status = "queued"` and `details.async = { state: "running", jobId, type: "agnes-video" }`.
  - When completed, the background job delivers the summary text and updates `videoUrl`, `interactionId` (Gemini), `videoPath` (Gemini), `durationSeconds`, and `size`.
- Synchronous mode (`wait: true` or no `AsyncJobManager`):
  - Returns final summary text and `details = { taskId, videoId, status, provider, model, videoUrl?, videoPath?, interactionId?, durationSeconds?, size?, progress? }`.

## Provider Routing & Auth
1. Explicit `provider` argument wins.
2. Otherwise `candidateVideoProviders(...)` prioritizes the active session model's provider (`google` maps to `gemini`), then `providers.videoOrder`, then built-in fallback order (`agnes` → `agnes-global` → `gemini`), then registered custom providers.
3. Unconfigured built-in providers are skipped during auto-resolution.
4. Gemini credential order: registry `gemini` → registry `google` → `GEMINI_API_KEY` → `GOOGLE_API_KEY` (all sent strictly in `x-goog-api-key` headers, never query params).

## Gemini Omni 1.2 Flash Notes
- Uses the Gemini Interactions API (`/v1beta/interactions`) and resumable Files API (`/upload/v1beta/files`, polling `PROCESSING` → `ACTIVE`).
- Bind media roles with natural language in `prompt` (never use deprecated `<FIRST_FRAME>` / `<IMAGE_REF_*>` tags).
- Output MP4 is downloaded with header auth into the session artifacts directory (or `output_path` / OS temp fallback) and surfaced as a `file://` URL.
- **Tier note**: `gemini-omni-1.2-flash` requires a Google AI Studio **Paid Tier** API key (Free Tier quota is `0`).
- **Regional note**: uploading videos for editing, extension, or reference is unavailable in the EEA, Switzerland, UK, and some US states.

## Limits & Caps
- Gemini duration: `3`–`15s` (`3`–`10s` for two-frame interpolation and extensions).
- Gemini reference media: up to `6` images; up to `3` reference videos (`3`–`10s`) or `1` (`11`–`15s`), new generation only.
- Polling timeout: `10` minutes (`5` minutes for Gemini Files API `PROCESSING` state).
- Errors sanitize API keys, Bearer tokens, and sensitive query parameters before returning.

## Errors
- Missing credentials / provider: `No video generation provider is available...`
- Invalid Gemini constraints: returns `isError: true` with `details.status = "invalid_parameters"` before any upload or network call.
- Empty video output on a completed Gemini video-input request appends the regional restriction hint.
