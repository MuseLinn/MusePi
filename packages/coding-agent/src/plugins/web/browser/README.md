# Browser

Provides scripted Chromium automation and the in-app browser bridge for web inspection and interactive workflows.

## Key Capabilities

- **Scripted Browser & In-App Bridge**: automates Chromium sessions and connects to the in-app browser bridge.
- **Session Prompt Contributions**: registers browser guidance prompts on `session_start` when `ctx.systemPrompt.host` is present.

## Configuration

- `browser.headless`: run Chromium in headless mode.
- `browser.cdpUrl`: optional Chrome DevTools Protocol endpoint to attach to an existing browser instance.
