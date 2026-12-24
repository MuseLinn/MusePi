# IM Channels

English | [中文](channels.zh-CN.md)

MusePi connects local daemon sessions and bots to messaging platforms through a normalized adapter contract (`packages/coding-agent/src/channels/`).

## Normalized Capability Matrix

Every adapter declares a `ChannelCapabilities` descriptor returned by `channels.list`:

| Channel | Mode | Streaming | Interactive Actions | Edit / Recall | Threads | Inbound Media | Outbound Media |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Feishu / Lark | `chat` | `native-card` | `buttons` | yes / yes | yes | images, files, voice, reactions, comments | markdown, images, files |
| Telegram | `chat` | `draft` (DM) / `edit` (group) | `buttons` | yes / yes | yes | images, files, voice | markdown (HTML), images, files |
| Discord | `chat` | `edit` | `buttons` | yes / yes | yes | images, files, voice | markdown, images, files |
| Slack | `chat` | `native-card` (with edit fallback) | `buttons` | yes / yes | yes | images, files, voice | markdown, images, files |
| WeCom | `chat` | `native-card` (passive `req_id`) | `text-fallback` | no / no | no | voice | markdown |
| DingTalk | `chat` | `none` | `text-fallback` | no / no | no | voice (ASR) | markdown |
| QQ | `chat` | `none` | `text-fallback` | no / no | no | images, files, voice | text |
| WeChat | `chat` | `none` | `text-fallback` | no / no | no | images, files (AES-128-ECB), voice | images, files |
| Huawei Today | `push-only` | `none` | `none` | no / no | no | none | markdown |

Legacy or third-party channel plugins that omit `capabilities` automatically receive conservative defaults from `defaultChannelCapabilities()`.

## Adapter Contract Extensions

All extensions on `ChannelAdapter` and `ChannelHost` are optional for backward compatibility:

- **Live Streaming (`openStream`)**: `ChannelStreamBridge` forwards `SessionHost` `message_update` `text_delta` events per bound peer over a serialized promise queue. When `finish()` returns `true`, the daemon skips a duplicate `send()`; ephemeral transports (such as Telegram DM drafts) or failed streams return `false` and fall back to `send()`.
- **Interactive Actions (`sendActionPrompt` / `updateActionPrompt` / `handleActionCallback`)**: Tool approvals send clickable button cards on supported platforms and synchronize settlement both ways between desktop and IM (removing stale buttons). Channels without buttons fall back to numbered `1` / `2` text replies.
- **Message Mutation (`editMessage` / `recallMessage`)**: Supported on Feishu/Lark, Telegram, Discord, and Slack.
- **Inbound Files & Voice (`materializeIncomingFiles`)**: Non-image files and audio notes are capped at 20 MiB, sanitized against path traversal, saved under `<socketDir>/im-inbox/<sessionKey>` with mode `0o600`, and referenced in the prompt.
- **Platform Events (`handlePlatformEvent`)**: Feishu/Lark forwards `reaction`, `bot_added`, and `comment` events (doc comments mentioning the bot also route into `handleIncoming` with `eventType: "comment"`).

## Cross-Device Experience

- The desktop IM Channel Detail view renders compact capability chips derived directly from `capabilities`.
- QR-scan channels (Feishu/Lark via `open_id` and WeChat via `ilink_user_id`) automatically pair the scanning owner with zero extra pairing step; token-based channels keep 6-digit owner pairing for protection, and all state/pairing changes push live via `channels.changed`.
- Messages delivered from IM channels display a subtle origin badge (`.tr-im-origin`) above the user message body in the desktop transcript while leaving the underlying prose clean.
- Multiple accounts per platform are supported via instance ids (`feishu`, `feishu#2`, …) with optional custom labels, isolated credentials/pairing pools, one-click rebind inside each Bot's Channels pane, and unified orchestration under **Settings → Bot management → IM Channels** and **Remote Access → Chat Channels**.
