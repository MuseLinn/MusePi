# generate_video

Generates, edits, or extends videos using the active or requested video generation provider (`agnes`, `agnes-global`, `gemini`, or a registered custom provider).

## Provider Selection

- `provider`: optional override (`agnes`, `agnes-global`, `gemini`, or a custom provider id). When omitted, auto-resolution prioritizes the active session model's provider (`google/*` maps to `gemini`), then `providers.videoOrder`, then built-in fallback order (`agnes` → `agnes-global` → `gemini`).
- `model`: optional provider-specific model override (defaults: `agnes-video-v2.0` for Agnes, `gemini-omni-1.2-flash` for Gemini).

## Gemini Omni 1.2 Flash (`provider: "gemini"`)

- **Text-to-video**: `duration_seconds` `3`–`15` (default `10`), `aspect_ratio` (`"16:9"` or `"9:16"`), `resolution` (`"360p"`, `"720p"`, `"1080p"`, or `"4k"`).
- **First frame / keyframe transition**: `first_frame` (or legacy `image`) starts the clip (`3`–`15s`). Combining `first_frame` + `last_frame` (or 2 `keyframes`) interpolates between two images (`3`–`10s` max). Pass the same image for both to create a seamless loop.
- **Reference images (`reference_images`)**: up to `6` images (local paths, HTTP(S) URLs, or Gemini File URIs) for generation, video editing, and prompt-based video extension.
- **Reference videos (`reference_videos`)**: new video generation only (not supported with `source_video`, `extend_video`, `previous_interaction_id`, or `task: "edit" | "extend"`). Up to `3` clips for `3–10s` output; at most `1` clip for `11–15s` output.
- **Video editing & extension**: pass `source_video` to edit or `extend_video` to extend (`3`–`10s` per turn, up to `30s` cumulative). Omit `task` when combining `extend_video` with `reference_images`.
- **Multi-turn editing/extension**: pass `previous_interaction_id` from a prior tool result to edit or extend the previous generation without re-uploading assets.
- **Natural-language role binding**: describe image and video roles in `prompt` by order or content (never use deprecated `<FIRST_FRAME>` / `<IMAGE_REF_*>` tags).
- **Output file**: downloads the MP4 locally into the session artifacts directory (or `output_path` relative to cwd, subject to workspace write boundaries) and returns a `file://` URL alongside the `interactionId`.

## Agnes (`provider: "agnes"` / `"agnes-global"`)

- Supports `prompt`, `image` (public URL), `keyframes` (public URLs), `mode` (`"ti2vid"` / `"keyframes"`), `width`/`height`, `num_frames` (`<= 441`, `8n+1`), `frame_rate` (`1`–`60`), `negative_prompt`, `seed`, and `num_inference_steps`.

## Execution Mode

- `wait`: defaults to `false` (submits and runs in the background; result is delivered automatically when ready). Pass `wait: true` to block until completion.
