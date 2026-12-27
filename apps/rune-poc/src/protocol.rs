#![forbid(unsafe_code)]

//! MusePi daemon discovery and JSON-RPC 2.0 / stream frame parsing.
//!
//! Keeps discovery strictly opt-in via `--ws-url`, `--daemon-dir`, or
//! `MUSEPI_DAEMON_DIR` so the POC never silently attaches to or mutates the
//! user's production `~/.musepi` store.

use std::path::{Path, PathBuf};

use serde_json::{Value, json};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DaemonEndpoint {
    pub ws_url: String,
    pub token: Option<String>,
    pub source: String,
}

impl DaemonEndpoint {
    pub fn connect_url(&self) -> String {
        match &self.token {
            Some(tok) if !tok.is_empty() => {
                // Ensure an explicit `/` path before `?token=...`: tungstenite
                // sends the raw URI target and HTTP/1.1 rejects `GET ?token=...`.
                let base = if let Some(scheme_end) = self.ws_url.find("://") {
                    let rest = &self.ws_url[scheme_end + 3..];
                    if !rest.contains('/') && !rest.contains('?') {
                        format!("{}/", self.ws_url)
                    } else if !rest.contains('/') {
                        let q = scheme_end + 3 + rest.find('?').unwrap_or(0);
                        format!("{}/{}", &self.ws_url[..q], &self.ws_url[q..])
                    } else {
                        self.ws_url.clone()
                    }
                } else {
                    self.ws_url.clone()
                };
                let sep = if base.contains('?') { '&' } else { '?' };
                format!("{base}{sep}token={}", encode_query_component(tok))
            }
            _ => self.ws_url.clone(),
        }
    }
}

/// Minimal RFC 3986 query-component encoder for `?token=...`.
fn encode_query_component(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for byte in raw.bytes() {
        let safe = byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~');
        if safe {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

/// Discover a daemon endpoint from an explicit directory containing `ws.port`
/// and optional `ws.token`.
pub fn discover_from_dir(dir: &Path, label: &str) -> Result<DaemonEndpoint, String> {
    let port_file = dir.join("ws.port");
    let raw_port = std::fs::read_to_string(&port_file)
        .map_err(|e| format!("无法读取 {}: {e}", port_file.display()))?;
    let port: u16 = raw_port
        .trim()
        .parse()
        .ok()
        .filter(|&p| p > 0)
        .ok_or_else(|| format!("{} 端口无效: {:?}", port_file.display(), raw_port.trim()))?;

    let token_file = dir.join("ws.token");
    let token = std::fs::read_to_string(&token_file)
        .ok()
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty());

    Ok(DaemonEndpoint {
        ws_url: format!("ws://127.0.0.1:{port}"),
        token,
        source: format!("{label} ({})", dir.display()),
    })
}

/// Resolve endpoint from CLI args (`--ws-url`, `--token`, `--daemon-dir`) or
/// `MUSEPI_DAEMON_DIR`. Returns `Ok(None)` when no explicit target was supplied.
pub fn resolve_endpoint(args: &[String]) -> Result<Option<DaemonEndpoint>, String> {
    let mut ws_url: Option<String> = None;
    let mut token: Option<String> = None;
    let mut daemon_dir: Option<PathBuf> = None;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--ws-url" => {
                ws_url = args.get(i + 1).cloned();
                i += 2;
            }
            "--token" => {
                token = args.get(i + 1).cloned();
                i += 2;
            }
            "--daemon-dir" => {
                daemon_dir = args.get(i + 1).map(PathBuf::from);
                i += 2;
            }
            _ => i += 1,
        }
    }

    if let Some(url) = ws_url {
        return Ok(Some(DaemonEndpoint {
            ws_url: url,
            token,
            source: "--ws-url".to_owned(),
        }));
    }
    if let Some(dir) = daemon_dir {
        return discover_from_dir(&dir, "--daemon-dir").map(Some);
    }
    if let Ok(env_dir) = std::env::var("MUSEPI_DAEMON_DIR")
        && !env_dir.trim().is_empty()
    {
        return discover_from_dir(Path::new(env_dir.trim()), "MUSEPI_DAEMON_DIR").map(Some);
    }
    Ok(None)
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SessionSummary {
    pub id: String,
    pub title: String,
    pub cwd: Option<String>,
    pub message_count: usize,
    pub working: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum MessageRole {
    User,
    Assistant,
    System,
    Tool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ChatMessage {
    pub id: String,
    pub role: MessageRole,
    pub text: String,
    pub rev: u64,
    pub launch_key: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ActiveTool {
    pub id: String,
    pub name: String,
    pub detail: String,
}

#[derive(Clone, Debug, PartialEq)]
pub enum IncomingFrame {
    RpcResponse {
        id: u64,
        result: Option<Value>,
        error: Option<String>,
    },
    Entry(ChatMessage),
    StreamAssistant {
        text: String,
        done: bool,
    },
    ToolStart(ActiveTool),
    ToolEnd {
        id: String,
    },
    AgentStart,
    AgentEnd,
    StateWorking(bool),
    StreamEnd(String),
    Notice(String),
    Ignored,
}

pub fn make_rpc_request(id: u64, method: &str, params: Value) -> String {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": method,
        "params": params,
    })
    .to_string()
}

pub fn parse_session_list(val: &Value) -> Vec<SessionSummary> {
    let Some(arr) = val.as_array() else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|row| {
            let id = row.get("id")?.as_str()?.to_owned();
            let title = row
                .get("title")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .unwrap_or("未命名会话")
                .to_owned();
            let cwd = row.get("cwd").and_then(Value::as_str).map(ToOwned::to_owned);
            let message_count = row
                .get("messageCount")
                .and_then(Value::as_u64)
                .unwrap_or(0) as usize;
            let working = row.get("working").and_then(Value::as_bool).unwrap_or(false);
            Some(SessionSummary {
                id,
                title,
                cwd,
                message_count,
                working,
            })
        })
        .collect()
}

pub fn parse_subscribe_initial(val: &Value) -> (Vec<ChatMessage>, Vec<ActiveTool>, bool) {
    let initial = val.get("initial").unwrap_or(val);
    let mut messages = Vec::new();
    if let Some(entries) = initial.get("entries").and_then(Value::as_array) {
        for entry in entries {
            if let Some(msg) = parse_entry_message(entry) {
                messages.push(msg);
            }
        }
    }
    let mut tools = Vec::new();
    if let Some(active) = initial.get("activeTools").and_then(Value::as_array) {
        for t in active {
            if let (Some(id), Some(name)) = (
                t.get("toolCallId").and_then(Value::as_str),
                t.get("toolName").and_then(Value::as_str),
            ) {
                let detail = t
                    .get("intent")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned();
                tools.push(ActiveTool {
                    id: id.to_owned(),
                    name: name.to_owned(),
                    detail,
                });
            }
        }
    }
    let working = initial
        .get("state")
        .and_then(|s| s.get("isStreaming"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    (messages, tools, working)
}

pub fn extract_message_text(msg: &Value) -> String {
    if let Some(s) = msg.get("text").and_then(Value::as_str) {
        return s.to_owned();
    }
    match msg.get("content") {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(blocks)) => {
            let mut parts = Vec::new();
            for block in blocks {
                let kind = block.get("type").and_then(Value::as_str).unwrap_or("");
                match kind {
                    "text" => {
                        if let Some(t) = block.get("text").and_then(Value::as_str) {
                            parts.push(t.to_owned());
                        }
                    }
                    "thinking" => {
                        if let Some(t) = block.get("thinking").and_then(Value::as_str)
                            && !t.trim().is_empty()
                        {
                            let preview: String = t.chars().take(120).collect();
                            parts.push(format!("[思考] {preview}"));
                        }
                    }
                    "toolCall" | "tool_use" => {
                        let name = block
                            .get("name")
                            .and_then(Value::as_str)
                            .unwrap_or("tool");
                        parts.push(format!("[调用工具] {name}"));
                    }
                    "image" => parts.push("[图片附件]".to_owned()),
                    _ => {}
                }
            }
            parts.join("\n")
        }
        _ => String::new(),
    }
}

pub fn parse_entry_message(entry: &Value) -> Option<ChatMessage> {
    let id = entry.get("id").and_then(Value::as_str)?;
    let entry_type = entry.get("type").and_then(Value::as_str).unwrap_or("message");
    if entry_type != "message" {
        return None;
    }
    let msg = entry.get("message")?;
    let role_str = msg.get("role").and_then(Value::as_str).unwrap_or("assistant");
    let role = match role_str {
        "user" => MessageRole::User,
        "assistant" => MessageRole::Assistant,
        "toolResult" | "tool" | "bashExecution" => MessageRole::Tool,
        _ => MessageRole::System,
    };
    let text = match role_str {
        "bashExecution" => {
            let cmd = msg.get("command").and_then(Value::as_str).unwrap_or("");
            let out = extract_message_text(msg);
            if out.is_empty() {
                format!("$ {cmd}")
            } else {
                format!("$ {cmd}\n{out}")
            }
        }
        _ => extract_message_text(msg),
    };
    if text.trim().is_empty() {
        return None;
    }
    Some(ChatMessage {
        id: id.to_owned(),
        role,
        text,
        rev: 1,
        launch_key: None,
    })
}

pub fn parse_incoming_frame(raw: &str) -> IncomingFrame {
    let Ok(val) = serde_json::from_str::<Value>(raw) else {
        return IncomingFrame::Ignored;
    };
    if val.get("jsonrpc").is_some() && val.get("id").is_some() {
        let Some(id) = val.get("id").and_then(Value::as_u64) else {
            return IncomingFrame::Ignored;
        };
        let error = val.get("error").map(|err| {
            let code = err.get("code").and_then(Value::as_i64).unwrap_or(-1);
            let msg = err
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("unknown error");
            format!("RPC error {code}: {msg}")
        });
        return IncomingFrame::RpcResponse {
            id,
            result: val.get("result").cloned(),
            error,
        };
    }

    let Some(kind) = val.get("kind").and_then(Value::as_str) else {
        return IncomingFrame::Ignored;
    };
    let payload = val.get("payload").unwrap_or(&Value::Null);
    match kind {
        "entry" => parse_entry_message(payload)
            .map(IncomingFrame::Entry)
            .unwrap_or(IncomingFrame::Ignored),
        "event" => match payload.get("type").and_then(Value::as_str).unwrap_or("") {
            "message_start" | "message_update" | "message_end" => {
                let kind_ev = payload.get("type").and_then(Value::as_str).unwrap_or("");
                let msg = payload.get("message").unwrap_or(&Value::Null);
                if msg.get("role").and_then(Value::as_str) == Some("assistant") {
                    let text = extract_message_text(msg);
                    IncomingFrame::StreamAssistant {
                        text,
                        done: kind_ev == "message_end",
                    }
                } else {
                    IncomingFrame::Ignored
                }
            }
            "tool_execution_start" | "tool_execution_update" => {
                let Some(id) = payload.get("toolCallId").and_then(Value::as_str) else {
                    return IncomingFrame::Ignored;
                };
                let name = payload
                    .get("toolName")
                    .and_then(Value::as_str)
                    .unwrap_or("tool");
                let detail = payload
                    .get("intent")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned();
                IncomingFrame::ToolStart(ActiveTool {
                    id: id.to_owned(),
                    name: name.to_owned(),
                    detail,
                })
            }
            "tool_execution_end" => payload
                .get("toolCallId")
                .and_then(Value::as_str)
                .map(|id| IncomingFrame::ToolEnd { id: id.to_owned() })
                .unwrap_or(IncomingFrame::Ignored),
            "agent_start" => IncomingFrame::AgentStart,
            "agent_end" => IncomingFrame::AgentEnd,
            "notice" => payload
                .get("message")
                .and_then(Value::as_str)
                .map(|m| IncomingFrame::Notice(m.to_owned()))
                .unwrap_or(IncomingFrame::Ignored),
            _ => IncomingFrame::Ignored,
        },
        "state" => payload
            .get("isStreaming")
            .and_then(Value::as_bool)
            .map(IncomingFrame::StateWorking)
            .unwrap_or(IncomingFrame::Ignored),
        "stream-end" => {
            let reason = payload
                .get("reason")
                .and_then(Value::as_str)
                .unwrap_or("stream ended");
            IncomingFrame::StreamEnd(reason.to_owned())
        }
        _ => IncomingFrame::Ignored,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_token_and_parses_session_list_and_stream_events() {
        let ep = DaemonEndpoint {
            ws_url: "ws://127.0.0.1:43123".to_owned(),
            token: Some("a+b/c=".to_owned()),
            source: "test".to_owned(),
        };
        assert_eq!(ep.connect_url(), "ws://127.0.0.1:43123/?token=a%2Bb%2Fc%3D");

        let list = json!([
            { "id": "s1", "title": "性能分析", "cwd": "D:/Projects/MusePi", "messageCount": 12, "working": true },
            { "id": "s2", "title": "", "messageCount": 0 }
        ]);
        let parsed = parse_session_list(&list);
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].title, "性能分析");
        assert!(parsed[0].working);
        assert_eq!(parsed[1].title, "未命名会话");

        let stream_ev = r#"{"kind":"event","seq":7,"payload":{"type":"message_update","message":{"role":"assistant","content":[{"type":"text","text":"你好，Rune！"}]}}}"#;
        assert_eq!(
            parse_incoming_frame(stream_ev),
            IncomingFrame::StreamAssistant {
                text: "你好，Rune！".to_owned(),
                done: false
            }
        );

        let tool_ev = r#"{"kind":"event","seq":8,"payload":{"type":"tool_execution_start","toolCallId":"t1","toolName":"read","intent":"读取 Cargo.toml"}}"#;
        assert_eq!(
            parse_incoming_frame(tool_ev),
            IncomingFrame::ToolStart(ActiveTool {
                id: "t1".to_owned(),
                name: "read".to_owned(),
                detail: "读取 Cargo.toml".to_owned()
            })
        );
    }
}
