Generates/edits images.

<instructions>
- One detailed `subject` prompt: generation or editing.
- Multiple `input`: describe each image's role in `subject` (e.g. `Image 1` for composition, `Image 2` for lighting).
- Text: add "sharp, legible, correctly spelled"; keep short.
- Gemini Nano Banana 3 (`provider: "gemini"`, `gemini-nano-banana-3`): supports `background: "transparent"` (RGBA PNG), `mime_type: "image/png" | "image/jpeg"`, `image_size` up to `8K`, `task: "upscale"` (image-only input, `2K`/`4K`/`8K`) or `"svg_layering"` (single-turn layered SVG + PNG preview), hard mask editing via `input[].reference_type: "base_image" | "mask"` (lossless PNG mask), `thinking_level: "minimal" | "medium" | "high"`, and multi-turn edits via `previous_interaction_id`.</instructions>

Generated files land in the session's own directory and outlive the turn; the result text names each path, so quote it instead of describing the image as delivered somewhere else. When the result says the files are in the OS temp directory, the session had no durable directory yet — copy the file into the workspace before relying on it.
